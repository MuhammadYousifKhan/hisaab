import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Conn } from '@/lib/db/client';

/** Atomic shared window, including unknown accounts and applications awaiting approval. */
export async function allowAttempt(conn: Conn, identity: string, limit = 5, seconds = 300): Promise<boolean> {
  const key = createHash('sha256').update(identity).digest('hex');
  const result = await conn.db.execute(sql`INSERT INTO auth_limits (key, attempts, until) VALUES (${key}, 1, now() + ${seconds} * interval '1 second')
    ON CONFLICT (key) DO UPDATE SET attempts = CASE WHEN auth_limits.until <= now() THEN 1 ELSE auth_limits.attempts + 1 END,
    until = CASE WHEN auth_limits.until <= now() THEN now() + ${seconds} * interval '1 second' ELSE auth_limits.until END RETURNING attempts`);
  const attempts = Number(result.rows[0]?.attempts);
  // A new window is a good moment to clear out windows that ended long ago, so the table stays small.
  if (attempts === 1) await conn.db.execute(sql`DELETE FROM auth_limits WHERE until < now() - interval '1 day'`);
  return attempts <= limit;
}
export async function clearAttempts(conn: Conn, identity: string): Promise<void> {
  const key = createHash('sha256').update(identity).digest('hex');
  await conn.db.execute(sql`DELETE FROM auth_limits WHERE key = ${key}`);
}
