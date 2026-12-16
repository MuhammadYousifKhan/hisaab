// Staff accounts and borrower sign-in PINs. These are the only mutable records: passwords change and
// failed sign-ins lock an account for a while. Nothing here touches the ledger.
import { and, asc, eq, sql } from 'drizzle-orm';
import { hashSecret, spendTime, verifySecret } from '@/lib/auth/password';
import type { Session } from '@/lib/auth/session';
import type { Conn } from './client';
import { borrowerLogins, staff } from './schema';
import type { Book } from './store';

export const MAX_FAILED = 5;
export const LOCK_MINUTES = 5;
const MAX_LOCK_MINUTES = 24 * 60;

export interface StaffRow { id: number; username: string; name: string; disabled: boolean; passVersion: number }
const staffCols = { id: staff.id, username: staff.username, name: staff.name, disabled: staff.disabled, passVersion: staff.passVersion };

export async function listStaff(conn: Conn): Promise<StaffRow[]> {
  return conn.db.select(staffCols).from(staff).orderBy(asc(staff.id));
}

export async function checkStaff(conn: Conn, username: string, password: string): Promise<StaffRow | null> {
  const [s] = await conn.db.select().from(staff).where(eq(staff.username, username.trim().toLowerCase())).limit(1);
  if (!s || s.disabled) { await spendTime(password); return null; }
  return (await verifySecret(password, s.passHash)) ? { id: s.id, username: s.username, name: s.name, disabled: false, passVersion: s.passVersion } : null;
}

export async function addStaff(conn: Conn, username: string, name: string, password: string): Promise<{ ok: true } | { error: 'taken' }> {
  const u = username.trim().toLowerCase();
  const [have] = await conn.db.select({ id: staff.id }).from(staff).where(eq(staff.username, u)).limit(1);
  if (have) return { error: 'taken' };
  await conn.db.insert(staff).values({ username: u, name: name.trim(), passHash: await hashSecret(password) });
  return { ok: true };
}

/** Change your own password. Returns the new version; every session signed in before it stops working. */
export async function changeStaffPassword(conn: Conn, id: number, current: string, next: string): Promise<{ version: number } | { error: 'wrong' }> {
  const [s] = await conn.db.select().from(staff).where(eq(staff.id, id)).limit(1);
  if (!s || s.disabled || !(await verifySecret(current, s.passHash))) return { error: 'wrong' };
  const [row] = await conn.db.update(staff).set({ passHash: await hashSecret(next), passVersion: sql`${staff.passVersion} + 1` }).where(eq(staff.id, id)).returning({ version: staff.passVersion });
  return { version: row.version };
}

/** Turn a staff account off or back on. The last working account can't be turned off. */
export async function setStaffDisabled(conn: Conn, id: number, disabled: boolean): Promise<boolean> {
  return conn.db.transaction(async tx => {
    const rows = await tx.select({ id: staff.id, disabled: staff.disabled }).from(staff).for('update');
    if (!rows.some(r => r.id === id)) return false;
    if (disabled && !rows.some(r => r.id !== id && !r.disabled)) return false;
    await tx.update(staff).set({ disabled, passVersion: sql`${staff.passVersion} + 1` }).where(eq(staff.id, id));
    return true;
  });
}

/** Whether a signed session still matches its account: not disabled, and no password or PIN change since. */
export async function sessionCurrent(conn: Conn, s: Session): Promise<boolean> {
  if (s.role === 'ops') {
    const [row] = await conn.db.select({ v: staff.passVersion, disabled: staff.disabled, username: staff.username }).from(staff).where(eq(staff.id, s.staffId)).limit(1);
    return !!row && !row.disabled && row.username === s.username && row.v === (s.v ?? 0);
  }
  const [row] = await conn.db.select({ v: borrowerLogins.pinVersion }).from(borrowerLogins)
    .where(and(eq(borrowerLogins.bookId, s.bookId), eq(borrowerLogins.borrowerId, s.bid))).limit(1);
  return !!row && row.v === (s.v ?? 0);
}

export type PinResult = { ok: true } | { ok: false; reason: 'wrong' | 'locked' | 'no_login'; minutes?: number };

/**
 * Check a borrower's PIN against the stored hash. After MAX_FAILED wrong attempts in a row the account is locked
 * for LOCK_MINUTES, and each lock after that lasts twice as long, up to a day. A short PIN can't be guessed by
 * simply waiting out the locks.
 */
export async function checkBorrowerPin(conn: Conn, book: Book, bid: string, pin: string, now = new Date()): Promise<PinResult> {
  const where = and(eq(borrowerLogins.bookId, book.id), eq(borrowerLogins.borrowerId, bid));
  const [row] = await conn.db.select().from(borrowerLogins).where(where).limit(1);
  if (!row) { await spendTime(pin); return { ok: false, reason: 'no_login' }; }
  if (row.lockedUntil && row.lockedUntil > now) return { ok: false, reason: 'locked', minutes: Math.ceil((row.lockedUntil.getTime() - now.getTime()) / 60000) };
  if (await verifySecret(pin, row.pinHash)) {
    if (row.failed || row.lockedUntil || row.lockCount) await conn.db.update(borrowerLogins).set({ failed: 0, lockedUntil: null, lockCount: 0, updatedAt: now }).where(where);
    return { ok: true };
  }
  // Counted in one statement, so guesses sent at the same moment can't share a count.
  const [after] = await conn.db.update(borrowerLogins).set({ failed: sql`${borrowerLogins.failed} + 1`, updatedAt: now }).where(where)
    .returning({ failed: borrowerLogins.failed, locks: borrowerLogins.lockCount });
  if (after.failed < MAX_FAILED) return { ok: false, reason: 'wrong' };
  const minutes = Math.min(MAX_LOCK_MINUTES, LOCK_MINUTES * 2 ** Math.min(after.locks, 12));
  await conn.db.update(borrowerLogins).set({ failed: 0, lockCount: after.locks + 1, lockedUntil: new Date(now.getTime() + minutes * 60000) }).where(where);
  return { ok: false, reason: 'locked', minutes };
}

/** The version a new borrower session is signed with. */
export async function pinVersion(conn: Conn, bookId: number, bid: string): Promise<number> {
  const [row] = await conn.db.select({ v: borrowerLogins.pinVersion }).from(borrowerLogins).where(and(eq(borrowerLogins.bookId, bookId), eq(borrowerLogins.borrowerId, bid))).limit(1);
  return row?.v ?? 0;
}

/** Ops sets a new PIN for a borrower (forgotten PIN). Clears any lock and signs the old PIN out everywhere. */
export async function resetBorrowerPin(conn: Conn, bookId: number, bid: string, pin: string): Promise<boolean> {
  const pinHash = await hashSecret(pin);
  const res = await conn.db.update(borrowerLogins).set({ pinHash, failed: 0, lockedUntil: null, lockCount: 0, pinVersion: sql`${borrowerLogins.pinVersion} + 1`, updatedAt: new Date() })
    .where(and(eq(borrowerLogins.bookId, bookId), eq(borrowerLogins.borrowerId, bid))).returning({ id: borrowerLogins.borrowerId });
  return res.length > 0;
}
