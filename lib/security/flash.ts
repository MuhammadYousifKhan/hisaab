// Confirmation messages that travel in an address after a redirect are signed, so that a link someone sends to
// staff can't put its own words into a trusted-looking banner.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sessionSecret } from '@/lib/auth/session';

const mac = (message: string, secret: string) => createHmac('sha256', secret).update('flash|' + message).digest('base64url').slice(0, 24);

export function sealFlash(message: string, secret = sessionSecret()): string {
  return Buffer.from(message, 'utf8').toString('base64url') + '.' + mac(message, secret);
}

/** The message, or an empty string if it wasn't written by this app. */
export function openFlash(value: unknown, secret = sessionSecret()): string {
  if (typeof value !== 'string' || value.length > 2000) return '';
  const [body, sig, extra] = value.split('.');
  if (!body || !sig || extra !== undefined) return '';
  const message = Buffer.from(body, 'base64url').toString('utf8');
  const got = Buffer.from(sig), want = Buffer.from(mac(message, secret));
  return got.length === want.length && timingSafeEqual(got, want) ? message : '';
}
