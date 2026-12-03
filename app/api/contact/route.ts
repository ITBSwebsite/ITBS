import { z } from 'zod';

const optionalText = (maxLength: number) =>
  z.string().trim().max(maxLength).nullish().transform((value) => value ?? '');

const enquirySchema = z.object({
  firstName: z.string().trim().min(1, 'Enter your first name.').max(100),
  lastName: z.string().trim().min(1, 'Enter your last name.').max(100),
  email: z.string().trim().email('Enter a valid email address.').max(254),
  phone: optionalText(50),
  services: z.array(z.string().trim().min(1).max(160)).min(1).max(20),
  website: optionalText(500),
  budgetRange: optionalText(120),
  timeline: optionalText(120),
  projectDetails: optionalText(4000),
});

const noStore = { 'Cache-Control': 'no-store' };
const crmEndpoint = new URL('https://app.infotechbusinesssolutions.com/api/public/lead-intake');

function errorResponse(error: string, status: number) {
  return Response.json({ ok: false, error }, { status, headers: noStore });
}

export async function POST(request: Request) {
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      if (new URL(origin).origin !== new URL(request.url).origin) {
        return errorResponse('This request could not be accepted.', 403);
      }
    } catch {
      return errorResponse('This request could not be accepted.', 403);
    }
  }

  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > 20_000) return errorResponse('Your enquiry is too large. Please shorten it and try again.', 413);

  const body = await request.json().catch(() => null);
  const parsed = enquirySchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(parsed.error.issues[0]?.message ?? 'Please check the enquiry details and try again.', 400);
  }


  // The key is server-only and must match an entry in CRM's WEBSITE_FORM_KEYS map.
  const crmApiKey = process.env.CRM_API_KEY?.trim() || '';
  if (crmApiKey.length < 20) {
    console.error('[contact] CRM_API_KEY is not available to this website deployment.');
    return errorResponse('The website CRM_API_KEY is not available to this deployment. Link it to the website Production environment and redeploy.', 503);
  }
  const enquiry = parsed.data;
  const message = [
    enquiry.projectDetails && `Project goals: ${enquiry.projectDetails}`,
    enquiry.website && `Business website: ${enquiry.website}`,
    enquiry.budgetRange && `Indicative budget: ${enquiry.budgetRange}`,
    enquiry.timeline && `Preferred start: ${enquiry.timeline}`,
  ].filter(Boolean).join('\n\n');
  const crmPayload = {
    name: `${enquiry.firstName} ${enquiry.lastName}`.trim(),
    email: enquiry.email.toLowerCase(),
    phone: enquiry.phone,
    service: enquiry.services.join(', '),
    message,
    page: 'contact',
  };

  try {
    const crmResponse = await fetch(crmEndpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        'x-form-key': crmApiKey,
      },
      body: JSON.stringify(crmPayload),
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
    const contentType = crmResponse.headers.get('content-type') ?? '';
    const crmResult = contentType.includes('application/json')
      ? await crmResponse.json().catch(() => null) as { ok?: boolean; error?: string } | null
      : null;

    if (crmResponse.status >= 300 && crmResponse.status < 400) {
      console.error('[contact] CRM redirected the website lead request:', { status: crmResponse.status });
      return errorResponse('CRM redirected the lead request instead of accepting it. Check that /api/public/lead-intake is reachable on the CRM VPS.', 502);
    }
    if (!contentType.includes('application/json')) {
      console.error('[contact] CRM returned a non-JSON response:', { status: crmResponse.status, contentType });
      return errorResponse(`CRM returned a non-JSON response (HTTP ${crmResponse.status}). Check the CRM deployment and API access.`, 502);
    }
    if (!crmResponse.ok || crmResult?.ok !== true) {
      const crmError = crmResult?.error ?? 'missing ok confirmation';
      console.error('[contact] CRM lead endpoint rejected the enquiry:', { status: crmResponse.status, error: crmError });
      if (crmResponse.status === 401 || crmError === 'Unauthorized.') {
        return errorResponse('CRM rejected the website key. Make CRM_API_KEY match a key in WEBSITE_FORM_KEYS in the CRM VPS portal.env.', 502);
      }
      if (crmError === 'Not configured.') {
        return errorResponse('CRM website lead intake is not configured in the live CRM deployment. Check WEBSITE_FORM_KEYS in the CRM VPS portal.env, then restart the CRM container.', 502);
      }
      if (crmResponse.status === 429) {
        return errorResponse('Too many enquiries were submitted at once. Please wait a minute and try again.', 429);
      }
      if (crmError === 'Could not save your message.') {
        return errorResponse('The CRM VPS could not save the lead. Check the CRM container logs.', 502);
      }
      return errorResponse(`CRM did not confirm this enquiry (HTTP ${crmResponse.status}): ${crmError}.`, 502);
    }

    return Response.json({ ok: true }, { status: 201, headers: noStore });
  } catch {
    console.error('[contact] Could not reach CRM lead endpoint.');
    return errorResponse('We could not send your enquiry just now. Please try again.', 502);
  }
}