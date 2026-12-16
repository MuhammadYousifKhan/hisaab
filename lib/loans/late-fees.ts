// Late fees, only where a lender is allowed to charge them. They stay off until the deployment states the policy it
// is relying on and a ceiling. Nothing here posts by itself: staff review proposals and record each one, so the
// ledger never depends on a setting that might change later.
import { borrowerSummary } from '@/lib/engine/views';
import type { State } from '@/lib/engine/types';
import { lateFeeFor, unpaidOf } from './schedule';

export interface LateFeeSettings { enabled: boolean; reference: string; /** Most that may be charged on one loan over its life, in paisa. */ cap: number }

export function lateFeeSettings(env: Record<string, string | undefined> = process.env): LateFeeSettings {
  const cap = Math.round(Number(env.LATE_FEE_MAX_RUPEES || 0) * 100);
  const reference = (env.LATE_FEE_POLICY_REFERENCE ?? '').trim();
  return { enabled: env.LATE_FEES_ENABLED === 'true' && !!reference && Number.isSafeInteger(cap) && cap > 0, reference, cap: Number.isSafeInteger(cap) && cap > 0 ? cap : 0 };
}

/** Late fees charged on a borrower's loan so far. A waived fee still counts towards the lifetime ceiling. */
export const lateFeesCharged = (S: State, bid: string) =>
  S.ledger.entries.filter(e => e.reason === 'LATE_FEE' && e.params.bid === bid).reduce((s, e) => s + (e.params.amount ?? 0), 0);

export const overdueRows = (S: State, bid: string) => S.insts.filter(i => i.bid === bid && i.due < S.today && i.paid < i.amount);

/** Why this fee can't be charged, or null if it can. */
export function lateFeeRefusal(S: State, bid: string, amount: number, settings: LateFeeSettings): string | null {
  if (!settings.enabled) return 'Late fees are turned off. Set LATE_FEES_ENABLED, LATE_FEE_POLICY_REFERENCE and LATE_FEE_MAX_RUPEES only once a policy has been approved.';
  const overdue = overdueRows(S, bid).reduce((s, i) => s + i.amount - i.paid, 0);
  if (!overdue) return 'Nothing is overdue on this loan, so no late fee can be charged.';
  if (amount <= 0) return 'Enter the fee amount.';
  if (amount > overdue) return 'A late fee can’t be more than the overdue amount.';
  if (amount + lateFeesCharged(S, bid) > settings.cap) return 'This would pass the lifetime late-fee ceiling for this loan.';
  return null;
}

export interface LateFeeProposal { bid: string; name: string; no: number; due: number; daysLate: number; overdue: number; amount: number }

/** Installments past their grace period that the loan's own agreed policy charges a fee on, at most once each. */
export function lateFeeProposals(S: State, settings: LateFeeSettings): LateFeeProposal[] {
  if (!settings.enabled) return [];
  const out: LateFeeProposal[] = [];
  for (const loan of S.loans) {
    const policy = loan.terms?.lateFee;
    if (!policy) continue;
    let room = settings.cap - lateFeesCharged(S, loan.bid);
    for (const i of overdueRows(S, loan.bid).sort((a, b) => a.due - b.due)) {
      const daysLate = S.today - i.due;
      // The fee is for missing the installment, so one that only owes an earlier fee isn't charged again.
      const u = unpaidOf(i);
      if (i.kind || i.lateFeeCharged || daysLate <= policy.graceDays || u.principal + u.interest + u.fee === 0) continue;
      const amount = Math.min(lateFeeFor(i, policy), i.amount - i.paid, room);
      if (amount <= 0) continue;
      room -= amount;
      out.push({ bid: loan.bid, name: S.bById.get(loan.bid)!.name, no: i.no, due: i.due, daysLate, overdue: i.amount - i.paid, amount });
    }
  }
  return out;
}

export interface LateFeeRecord { entry: string; day: number; bid: string; no?: number; amount: number; by: string; note?: string }
/** Every late fee charged, newest first, with who charged it. */
export const lateFeeHistory = (S: State): LateFeeRecord[] =>
  S.ledger.entries.filter(e => e.reason === 'LATE_FEE').map(e => ({ entry: e.id, day: e.day, bid: String(e.params.bid), no: e.params.no, amount: e.params.amount ?? 0, by: e.actor, note: e.params.note })).reverse();

/** Late fees still owed on a loan. */
export const lateFeesOutstanding = (S: State, bid: string) => borrowerSummary(S, bid).insts.reduce((s, i) => s + unpaidOf(i).lateFee, 0);
