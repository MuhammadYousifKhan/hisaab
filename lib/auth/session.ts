// Signed session tokens: base64url(JSON) + "." + HMAC-SHA256. Tampered or expired tokens are rejected.
import { createHmac, timingSafeEqual } from 'node:crypto';

/** v is the password or PIN version the session was signed in with; weak marks the published starting password. */
export type Session =
  | { role: 'ops'; staffId: number; username: string; name: string; exp: number; v?: number; weak?: boolean }
  | { role: 'borrower'; bookId: number; bid: string; name: string; exp: number; v?: number };

export const SESSION_COOKIE = 'hisaab_session';
export const SESSION_HOURS = 12;

export function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === 'production' && (!secret || secret.length < 32)) throw new Error('SESSION_SECRET must contain at least 32 characters in production.');
  return secret || 'hisaab-dev-only-session-secret';
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const mac = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest();

export function signSession(s: Session, secret = sessionSecret()): string {
  const body = b64(JSON.stringify(s));
  return body + '.' + b64(mac(body, secret));
}

export function verifySession(token: string | undefined | null, secret = sessionSecret(), now = Date.now()): Session | null {
  if (!token || typeof token !== 'string' || token.length > 4096) return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = Buffer.from(token.slice(dot + 1), 'base64url');
  const want = mac(body, secret);
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Session;
    if (!s || typeof s.exp !== 'number' || !Number.isFinite(s.exp) || s.exp <= now) return null;
    if (s.v !== undefined && !Number.isSafeInteger(s.v)) return null;
    if (s.role === 'ops' && Number.isSafeInteger(s.staffId) && s.staffId > 0 && typeof s.name === 'string' && typeof s.username === 'string') return s;
    if (s.role === 'borrower' && Number.isSafeInteger(s.bookId) && s.bookId > 0 && typeof s.bid === 'string' && /^B\d+$/.test(s.bid) && typeof s.name === 'string') return s;
    return null;
  } catch {
    return null;
  }
}

export const expiresIn = (hours = SESSION_HOURS, now = Date.now()) => now + hours * 3600 * 1000;
