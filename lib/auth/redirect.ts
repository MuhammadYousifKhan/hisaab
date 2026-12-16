export const safeNext = (next?: string) => (next && /^\/(?!\/)/.test(next) && !/[\\\x00-\x20]/.test(next) ? next : '/');
