import { z } from 'zod';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const enquirySchema = z.object({
  firstName: z.string().trim().min(1, 'Enter your first name.').max(100),
  lastName: z.string().trim().min(1, 'Enter your last name.').max(100),
  email: z.string().trim().email('Enter a valid email address.').max(254),
  phone: z.string().trim().max(50).default(''),
  services: z.array(z.string().trim().min(1).max(160)).min(1).max(20),
  website: z.string().trim().max(500).default(''),
  budgetRange: z.string().trim().max(120).default(''),
  timeline: z.string().trim().max(120).default(''),
  projectDetails: z.string().trim().max(4000).default(''),
  company: z.string().max(200).default(''),
});

const noStore = { 'Cache-Control': 'no-store' };
const crmEndpointHost = 'itbscrm.vercel.app';
const crmEndpointPath = '/api/public/lead-intake';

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

  // Quietly ignore bots that fill the hidden field, without forwarding their data to the CRM.
  if (parsed.data.company.trim()) {
    return Response.json({ ok: true }, { headers: noStore });
  }

  const crmUrl = process.env.CRM_LEAD_INTAKE_URL;
  const crmSecret = process.env.CRM_LEAD_INTAKE_SECRET;
  if (!crmUrl || !crmSecret || crmSecret.length < 32) {
    return errorResponse('The enquiry service is temporarily unavailable. Please try again later.', 503);
  }

  let parsedCrmUrl: URL;
  try {
    parsedCrmUrl = new URL(crmUrl);
  } catch {
    return errorResponse('The enquiry service is temporarily unavailable. Please try again later.', 503);
  }
  if (parsedCrmUrl.protocol !== 'https:' || parsedCrmUrl.hostname !== crmEndpointHost || parsedCrmUrl.pathname !== crmEndpointPath) {
    return errorResponse('The enquiry service is temporarily unavailable. Please try again later.', 503);
  }

  const enquiry = parsed.data;
  const projectDetails = [
    enquiry.projectDetails && `Project goals: ${enquiry.projectDetails}`,
    enquiry.website && `Business website: ${enquiry.website}`,
    enquiry.budgetRange && `Indicative budget: ${enquiry.budgetRange}`,
    enquiry.timeline && `Preferred start: ${enquiry.timeline}`,
  ].filter(Boolean).join('\n\n');
  const crmPayload = {
    firstName: enquiry.firstName,
    lastName: enquiry.lastName,
    email: enquiry.email.toLowerCase(),
    phone: enquiry.phone,
    services: enquiry.services,
    projectDetails,
  };

  try {
    const crmResponse = await fetch(parsedCrmUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${crmSecret}`,
      },
      body: JSON.stringify(crmPayload),
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    const crmResult = await crmResponse.json().catch(() => null) as { ok?: boolean } | null;

    if (!crmResponse.ok || crmResult?.ok !== true) {
      return errorResponse('We could not send your enquiry just now. Please try again.', 502);
    }

    return Response.json({ ok: true }, { status: 201, headers: noStore });
  } catch {
    return errorResponse('We could not send your enquiry just now. Please try again.', 502);
  }
}