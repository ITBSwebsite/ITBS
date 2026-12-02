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
  company: optionalText(200),
});

const noStore = { 'Cache-Control': 'no-store' };
const defaultCrmApiUrl = 'https://itbscrm.vercel.app/api/website-lead';
const crmApiPath = '/api/website-lead';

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

  // Quietly ignore bots that fill the hidden field without forwarding their data.
  if (parsed.data.company.trim()) {
    return Response.json({ ok: true }, { headers: noStore });
  }

  // The API key is stored only on the website server and matches a key in CRM's WEBSITE_FORM_KEYS map.
  const crmApiUrl = process.env.CRM_API_URL || defaultCrmApiUrl;
  const crmApiKey = process.env.CRM_API_KEY?.trim() || '';
  if (!crmApiKey) {
    console.error('[contact] CRM_API_KEY is not available to this website deployment.');
    return errorResponse('The website CRM_API_KEY is not available to this deployment. Link it to the website Production environment and redeploy.', 503);
  }
  let crmEndpoint: URL;
  try {
    crmEndpoint = new URL(crmApiUrl);
  } catch {
    return errorResponse('The enquiry service is temporarily unavailable. Please try again later.', 503);
  }
  if (crmEndpoint.protocol !== 'https:' || crmEndpoint.pathname !== crmApiPath || !crmApiKey || crmApiKey.length < 20) {
    console.error('[contact] CRM_API_URL or server-side CRM_API_KEY is missing or invalid in the website Production environment.');
    return errorResponse('The enquiry service is temporarily unavailable. Please try again later.', 503);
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
      headers: {
        'Content-Type': 'application/json',
        'x-form-key': crmApiKey,
      },
      body: JSON.stringify(crmPayload),
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    const crmResult = await crmResponse.json().catch(() => null) as { ok?: boolean; error?: string } | null;

    if (!crmResponse.ok || crmResult?.ok !== true) {
      const crmError = crmResult?.error ?? 'unexpected or non-JSON response';
      console.error('[contact] CRM lead endpoint rejected the enquiry:', { status: crmResponse.status, error: crmError });
      if (crmResponse.status === 401 || crmError === 'Unauthorized.') {
        return errorResponse('CRM rejected the website key. Make CRM_API_KEY exactly match a key inside CRM WEBSITE_FORM_KEYS.', 502);
      }
      if (crmError === 'Not configured.') {
        return errorResponse('CRM website lead intake is not configured in the live CRM deployment. Check WEBSITE_FORM_KEYS in CRM Vercel and redeploy CRM.', 502);
      }
      if (crmResponse.status === 429) {
        return errorResponse('Too many enquiries were submitted at once. Please wait a minute and try again.', 429);
      }
      if (crmError === 'Could not save your message.') {
        return errorResponse('CRM accepted the request but could not save the lead. Check the CRM deployment logs.', 502);
      }
      return errorResponse('CRM returned an unexpected response. Confirm the live /api/website-lead endpoint is deployed and public.', 502);
    }

    return Response.json({ ok: true }, { status: 201, headers: noStore });
  } catch {
    console.error('[contact] Could not reach CRM lead endpoint.');
    return errorResponse('We could not send your enquiry just now. Please try again.', 502);
  }
}