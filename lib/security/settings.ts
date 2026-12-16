// Deployment switches that decide what a running copy of the app is allowed to do.

/**
 * The simulator and sandbox write made-up payments and bank lines into the live book, which is append-only, and
 * open sandbox borrower accounts with a published PIN. Off in production unless SIMULATOR_ENABLED=true.
 */
export const simulatorEnabled = () => process.env.NODE_ENV !== 'production' || process.env.SIMULATOR_ENABLED === 'true';

/** The address people reach this app at. Set PUBLIC_BASE_URL so links don't depend on request headers. */
export function publicOrigin(headers: { get(name: string): string | null }): string {
  const fixed = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
  if (fixed && /^https?:\/\/[^\s/]+/.test(fixed)) return fixed;
  const proto = headers.get('x-forwarded-proto') === 'https' ? 'https' : 'http';
  const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? '';
  return proto + '://' + (/^[a-z0-9.\-:[\]]{1,253}$/i.test(host) ? host : 'localhost:3000');
}

/** The caller's address, only when a proxy that sets it is trusted. */
export function clientIp(headers: { get(name: string): string | null }): string | null {
  if (process.env.TRUST_PROXY_HEADERS !== 'true') return null;
  return (headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || null;
}
