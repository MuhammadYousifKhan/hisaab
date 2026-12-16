// Loan applications from the public form. An application is only a request: no borrower, loan or money exists
// until staff approve it, and approval goes through the same append-only path as a borrower added by staff.
import { and, desc, eq, sql } from 'drizzle-orm';
import { spendTime, verifySecret } from '@/lib/auth/password';
import type { PayCh } from '@/lib/engine';
import type { Conn } from './client';
import { applications, borrowers } from './schema';
import { appendBorrower, appendLoan, type NewLoan } from './store';

export interface NewApplication {
  name: string; phone: string; work: string; city: string; ch: PayCh; amount: number; weeks: number;
  /** Declared monthly income in paisa, years in this work (0, 1 or 3 meaning under 1, 1 to 3, over 3), and an optional reference. */
  income?: number | null; workYears?: number | null; refName?: string | null; refPhone?: string | null;
}
export type AppRow = typeof applications.$inferSelect;

export async function createApplication(conn: Conn, bookId: number, a: NewApplication, pinHash: string): Promise<{ id: number } | { error: 'borrower' | 'pending' }> {
  const [b] = await conn.db.select({ id: borrowers.id }).from(borrowers).where(and(eq(borrowers.bookId, bookId), eq(borrowers.phone, a.phone))).limit(1);
  if (b) return { error: 'borrower' };
  const [p] = await conn.db.select({ id: applications.id }).from(applications).where(and(eq(applications.bookId, bookId), eq(applications.phone, a.phone), eq(applications.status, 'pending'))).limit(1);
  if (p) return { error: 'pending' };
  try {
    const [row] = await conn.db.insert(applications).values({
      bookId, name: a.name, phone: a.phone, work: a.work, city: a.city, channel: a.ch, amountPaisa: a.amount, weeks: a.weeks, pinHash,
      incomePaisa: a.income ?? null, workYears: a.workYears ?? null, refName: a.refName || null, refPhone: a.refPhone || null,
    }).returning({ id: applications.id });
    return { id: row.id };
  } catch {
    return { error: 'pending' }; // two submissions racing: the unique index keeps one pending application per phone
  }
}

/**
 * A guide for staff, from what the applicant declared (not verified): the weekly installment at the usual 20% charge
 * as a share of weekly income, and the largest loan that keeps it to a quarter of income.
 */
export function affordability(a: { amountPaisa: number; weeks: number; incomePaisa: number | null }) {
  if (!a.incomePaisa || a.incomePaisa <= 0) return null;
  const weeklyIncome = (a.incomePaisa * 12) / 52;
  const total = Math.round(a.amountPaisa * 1.2);
  const installment = total / a.weeks;
  const share = installment / weeklyIncome;
  const maxPrincipal = Math.floor((0.25 * weeklyIncome * a.weeks) / 1.2 / 50000) * 50000;
  return { weeklyIncome: Math.round(weeklyIncome), installment: Math.round(installment), share, maxPrincipal, level: share <= 0.25 ? 'good' : share <= 0.4 ? 'warn' : 'crit' } as const;
}

export async function listApplications(conn: Conn, bookId: number, status: 'pending' | 'approved' | 'declined' = 'pending'): Promise<AppRow[]> {
  return conn.db.select().from(applications).where(and(eq(applications.bookId, bookId), eq(applications.status, status))).orderBy(desc(applications.id));
}

export async function pendingCount(conn: Conn, bookId: number): Promise<number> {
  const [{ n }] = await conn.db.select({ n: sql<number>`count(*)::int` }).from(applications).where(and(eq(applications.bookId, bookId), eq(applications.status, 'pending')));
  return Number(n);
}

/** For sign-in: the newest application from this phone whose PIN matches, if no borrower exists yet. */
export async function applicationFor(conn: Conn, bookId: number, phone: string, pin: string): Promise<AppRow | null> {
  const [row] = await conn.db.select().from(applications).where(and(eq(applications.bookId, bookId), eq(applications.phone, phone))).orderBy(desc(applications.id)).limit(1);
  // Spend the same time whether or not this number has ever applied.
  if (!row) { await spendTime(pin); return null; }
  return (await verifySecret(pin, row.pinHash)) ? row : null;
}

/** Approve: open the borrower's account with the PIN they chose, issue the loan, and mark the application approved. */
export async function approveApplication(conn: Conn, bookId: number, id: number, loan: Omit<NewLoan, 'bid'>, by: string): Promise<{ bid: string; loanId: string } | { error: string }> {
  return conn.db.transaction(async tx => {
  const scoped = { ...conn, db: tx as unknown as Conn['db'] };
  const [a] = await tx.select().from(applications).where(and(eq(applications.bookId, bookId), eq(applications.id, id))).limit(1).for('update');
  if (!a || a.status !== 'pending') return { error: 'That application was already decided.' };
  const b = await appendBorrower(scoped, bookId, { name: a.name, nameUr: '', phone: a.phone, work: a.work, workUr: '', city: a.city, ch: a.channel as PayCh }, a.pinHash, by);
  if ('error' in b) return { error: 'A borrower with this phone number already exists.' };
  const l = await appendLoan(scoped, bookId, { ...loan, bid: b.id }, by);
  if ('error' in l) throw new Error('Approval rolled back: ' + l.error);
  await tx.update(applications).set({ status: 'approved', borrowerId: b.id, decidedBy: by, decidedAt: new Date() }).where(eq(applications.id, id));
  return { bid: b.id, loanId: l.id };
  });
}

export async function declineApplication(conn: Conn, bookId: number, id: number, by: string): Promise<boolean> {
  const r = await conn.db.update(applications).set({ status: 'declined', decidedBy: by, decidedAt: new Date() })
    .where(and(eq(applications.bookId, bookId), eq(applications.id, id), eq(applications.status, 'pending'))).returning({ id: applications.id });
  return r.length > 0;
}
