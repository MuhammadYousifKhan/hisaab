'use server';
// Payment management: reminder choices, reminder retries, refunds and collection notes.
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { actorName, getSession, loadView, requireOps } from '@/lib/auth/viewer';
import { appendAction, loadState } from '@/lib/db/store';
import { dayFromIso, fmtRs } from '@/lib/engine/util';
import { addCollectionNote, OUTCOMES, type Outcome } from '@/lib/payments/collection-notes';
import { retryReminder, savePreference, sendDueReminders } from '@/lib/payments/reminders';

export type Result = { error?: string; ok?: string };

const Bid = z.string().regex(/^B\d{2,4}$/);
const ExId = z.string().min(3).max(100);

export async function reminderPreference(_: Result, fd: FormData): Promise<Result> {
  const session = await getSession();
  if (!session || session.role !== 'borrower') return { error: 'Sign in as the borrower to manage reminders.' };
  const p = z.object({ channel: z.enum(['sms', 'whatsapp', 'off']), lang: z.enum(['en', 'ur']).default('en'), consent: z.string().optional() }).safeParse(Object.fromEntries(fd));
  if (!p.success || (p.data.channel !== 'off' && p.data.consent !== 'on')) return { error: 'Confirm your consent to receive payment reminders.' };
  const L = await loadView(session);
  await savePreference(L.conn, session.bookId, { bid: session.bid, channel: p.data.channel, lang: p.data.lang }, 'borrower self-service');
  revalidatePath('/payments');
  return { ok: p.data.channel === 'off' ? 'Reminders turned off.' : 'Reminder preference saved.' };
}

export async function sendRemindersNow(): Promise<Result> {
  await requireOps('/payments?tab=reminders');
  const r = await sendDueReminders(undefined, { enforceHours: true });
  revalidatePath('/payments');
  if (!r.configured) return { error: 'No messaging provider is set up, so nothing was sent.' };
  if (r.held === 'outside_hours') return { error: 'It is outside sending hours in Pakistan, so nothing was sent.' };
  if (r.held === 'simulated_date') return { error: 'The simulator has moved this book’s date, so nothing was sent.' };
  return { ok: r.accepted + ' accepted by the provider, ' + r.failed + ' refused, ' + r.unknown + ' uncertain, ' + r.skipped + ' skipped.' };
}

export async function retryDelivery(_: Result, fd: FormData): Promise<Result> {
  await requireOps('/payments?tab=reminders');
  const key = z.string().regex(/^\d+:B\d{2,4}:-?\d+$/).safeParse(fd.get('key'));
  if (!key.success) return { error: 'Choose a reminder.' };
  const outcome = await retryReminder(await loadState(), key.data);
  revalidatePath('/payments');
  return outcome === 'accepted' ? { ok: 'Accepted by the provider.' }
    : { error: outcome === 'not_retryable' ? 'This reminder no longer applies or can’t be retried.' : outcome === 'failed' ? 'The provider refused it again.' : 'No clear answer from the provider. Check its logs.' };
}

/** Append a decision on a refund item, then confirm the engine applied it. */
async function onRefund(exId: string, build: (bookId: number) => Parameters<typeof appendAction>[2], expect: 'paid' | 'cancel'): Promise<boolean> {
  const L = await loadState();
  const ex = L.S.exById.get(exId);
  if (!ex || ex.kind !== 'refund_payable' || ex.status === 'resolved') return false;
  await appendAction(L.conn, L.book.id, build(L.book.id));
  const after = await loadState({ conn: L.conn, bookId: L.book.id });
  revalidatePath('/', 'layout');
  return after.S.exById.get(exId)?.resolution?.action === expect;
}
const STALE: Result = { error: 'This refund was already paid, cancelled or changed. Refresh to see where it stands.' };

export async function payRefund(_: Result, fd: FormData): Promise<Result> {
  const staff = await requireOps('/payments?tab=refunds');
  const p = z.object({ exId: ExId, method: z.enum(['Wallet', 'Bank', 'Cash']), ref: z.string().trim().min(3, 'Enter the payout reference from the wallet, bank or cash receipt.').max(50) }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Check the form.' };
  const ok = await onRefund(p.data.exId, () => ({ type: 'paid', exId: p.data.exId, ref: p.data.method + ' ' + p.data.ref, by: actorName(staff) }), 'paid');
  return ok ? { ok: 'Payout recorded.' } : STALE;
}

export async function cancelRefund(_: Result, fd: FormData): Promise<Result> {
  const staff = await requireOps('/payments?tab=refunds');
  const p = z.object({ exId: ExId, note: z.string().trim().min(5, 'Say why the refund is being cancelled (at least 5 characters).').max(200) }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Check the form.' };
  const ok = await onRefund(p.data.exId, () => ({ type: 'cancel_refund', exId: p.data.exId, note: p.data.note, by: actorName(staff) }), 'cancel');
  return ok ? { ok: 'Refund cancelled. The money is back where it was before the decision.' } : STALE;
}

export async function logCollection(_: Result, fd: FormData): Promise<Result> {
  const staff = await requireOps('/payments?tab=overdue');
  const p = z.object({
    bid: Bid, outcome: z.enum(Object.keys(OUTCOMES) as [Outcome, ...Outcome[]]), note: z.string().trim().min(3, 'Write what happened.').max(200), promised: z.string().default(''),
  }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Check the form.' };
  const L = await loadState();
  if (!L.S.bById.has(p.data.bid)) return { error: 'Borrower not found.' };
  const promised = p.data.promised ? dayFromIso(p.data.promised) : null;
  if (p.data.outcome === 'promised' && (promised === null || promised < L.S.today)) return { error: 'Choose the day the borrower promised to pay.' };
  await addCollectionNote(L.conn, L.book.id, { bid: p.data.bid, outcome: p.data.outcome, note: p.data.note, promisedDay: p.data.outcome === 'promised' ? promised : null, by: actorName(staff) });
  revalidatePath('/payments');
  const owed = L.S.insts.filter(i => i.bid === p.data.bid && i.due < L.S.today).reduce((s, i) => s + i.amount - i.paid, 0);
  return { ok: 'Noted. ' + fmtRs(owed) + ' is still overdue.' };
}
