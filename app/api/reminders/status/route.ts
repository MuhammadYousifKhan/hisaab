// Delivery receipts from Twilio. Accepted only with a valid X-Twilio-Signature for the configured public address.
import { getConn } from '@/lib/db/client';
import { recordDeliveryStatus, twilioSignatureOk } from '@/lib/payments/reminders';

export const dynamic = 'force-dynamic';
const MAX = 16_384;

export async function POST(req: Request) {
  const base = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
  if (!base) return new Response('Not configured', { status: 404 });
  if (Number(req.headers.get('content-length')) > MAX) return new Response('Too large', { status: 413 });
  const raw = await req.text();
  if (raw.length > MAX) return new Response('Too large', { status: 413 });
  const params = new URLSearchParams(raw);
  if (!twilioSignatureOk(base + '/api/reminders/status', params, req.headers.get('x-twilio-signature'))) return new Response('Forbidden', { status: 403 });
  await recordDeliveryStatus(await getConn(), params.get('MessageSid') ?? '', params.get('MessageStatus') ?? '');
  return new Response(null, { status: 204 });
}
