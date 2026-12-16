// Pure schedule arithmetic. The engine applies these results while replaying; the screens call the same
// functions to preview a change before staff record it, so what is previewed is what gets posted.
import type { Installment, Loan } from '@/lib/engine/types';
import { amortize, annuity, dueDate, periodRate, spread, type Frequency } from './calculate';

export type PrepayMode = 'advance' | 'reduce_term' | 'reduce_installment';

export interface Components { principal: number; interest: number; fee: number; lateFee: number }
/** Money paid into a row covers its late fee first, then charges, then interest, and principal last. */
const ORDER = ['lateFee', 'fee', 'interest', 'principal'] as const;

const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

export function splitPaid(i: Installment): { paid: Components; unpaid: Components } {
  const paid: Components = { principal: 0, interest: 0, fee: 0, lateFee: 0 }, unpaid: Components = { principal: 0, interest: 0, fee: 0, lateFee: 0 };
  let rest = i.paid;
  for (const c of ORDER) {
    const used = Math.min(rest, i[c]);
    paid[c] = used;
    unpaid[c] = i[c] - used;
    rest -= used;
  }
  return { paid, unpaid };
}
export const unpaidOf = (i: Installment) => splitPaid(i).unpaid;

/** Rows still owing, oldest first. */
export const openRows = (rows: Installment[]) => rows.filter(i => i.amount > i.paid).sort((a, b) => a.due - b.due || a.no - b.no);

/**
 * Interest on each row that has not been earned yet on `day`: all of it for a period that hasn't started, and the
 * days still to run for the current one. Rows already due have earned theirs.
 */
export function unearnedByRow(rows: Installment[], day: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const i of openRows(rows)) {
    if (i.due <= day) continue;
    const from = i.from ?? day;
    const earned = from >= day || i.due <= from ? 0 : Math.round((i.interest * (day - from)) / (i.due - from));
    const amount = Math.max(0, Math.min(i.interest - earned, unpaidOf(i).interest));
    if (amount) out.set(i.id, amount);
  }
  return out;
}

export interface SettlementQuote { owed: number; rebate: number; payoff: number }
/** What clears the whole loan on `day`. Unearned interest comes off unless the loan's terms say otherwise. */
export function settlementQuote(loan: Loan, rows: Installment[], day: number): SettlementQuote {
  const owed = sum(openRows(rows), i => i.amount - i.paid);
  const rebate = loan.terms && loan.terms.rebate !== false ? sum([...unearnedByRow(rows, day).values()], x => x) : 0;
  return { owed, rebate, payoff: owed - rebate };
}

export interface PlanRow extends Components { id: string; no: number; due: number; from: number; amount: number }
export type PrepayError = 'no_terms' | 'dues_only' | 'use_settlement' | 'nothing_ahead';
export type PrepayPlan =
  | { ok: false; error: PrepayError }
  | { ok: true; toDues: number; extra: number; saved: number; rows: PlanRow[]; removed: string[] };

/**
 * A part payment that reduces principal. Anything already due is paid first; the rest comes off the principal of
 * the installments not yet started. Interest for the current period is charged in full; the saving starts after it.
 */
export function planPrepayment(loan: Loan, rows: Installment[], day: number, amount: number, mode: Exclude<PrepayMode, 'advance'>): PrepayPlan {
  const terms = loan.terms;
  if (!terms) return { ok: false, error: 'no_terms' };
  const open = openRows(rows);
  const toDues = sum(open.filter(i => i.due <= day), i => i.amount - i.paid);
  if (amount <= toDues) return { ok: false, error: 'dues_only' };
  const extra = amount - toDues;
  const ahead = open.filter(i => i.due > day && i.paid === 0 && !i.kind);
  if (!ahead.length) return { ok: false, error: 'nothing_ahead' };
  const before = sum(ahead, i => i.principal);
  if (extra >= before) return { ok: false, error: 'use_settlement' };

  const left = before - extra, r = periodRate(terms.annualBps, terms.frequency), first = ahead[0];
  const next: { principal: number; interest: number }[] = [];
  if (mode === 'reduce_installment') {
    const n = ahead.length;
    if (terms.method === 'flat') {
      spread(left, n).forEach((principal, k) => next.push({ principal, interest: k ? Math.round(left * r) : first.interest }));
    } else {
      const level = Math.round(annuity(left, r, n));
      let balance = left;
      for (let k = 0; k < n; k++) {
        const interest = k ? Math.round(balance * r) : first.interest;
        const base = k ? interest : Math.round(left * r);
        const principal = k === n - 1 ? balance : Math.min(balance, Math.max(0, level - base));
        next.push({ principal, interest });
        balance -= principal;
      }
    }
  } else {
    // Keep the payment where it was and finish sooner. A last sliver under Rs 1 joins the installment before it.
    const level = first.principal + first.interest;
    let balance = left;
    for (let k = 0; k < ahead.length && balance > 0; k++) {
      const interest = k ? Math.round((terms.method === 'flat' ? left : balance) * r) : first.interest;
      const base = k ? interest : Math.round(left * r);
      const step = terms.method === 'flat' ? first.principal : level - base;
      let principal = k === ahead.length - 1 ? balance : Math.min(balance, Math.max(100, step));
      if (balance - principal < 100) principal = balance;
      next.push({ principal, interest });
      balance -= principal;
    }
  }
  // Only interest is saved. Charges, and any late fee a restructure carried onto these rows, stay owed.
  const fees = spread(sum(ahead, i => i.fee), next.length), lates = spread(sum(ahead, i => i.lateFee), next.length);
  const planned: PlanRow[] = next.map((x, k) => {
    const interest = Math.min(x.interest, ahead[k].interest);
    return { id: ahead[k].id, no: ahead[k].no, due: ahead[k].due, from: ahead[k].from ?? day, principal: x.principal, interest, fee: fees[k], lateFee: lates[k], amount: x.principal + interest + fees[k] + lates[k] };
  });
  return {
    ok: true, toDues, extra, saved: sum(ahead, i => i.interest) - sum(planned, x => x.interest), rows: planned,
    removed: ahead.slice(planned.length).map(i => i.id),
  };
}

export interface RestructureInput { n: number; firstDue: number; frequency: Frequency; annualBps?: number }
export type RestructureError = 'nothing_owed' | 'bad_count' | 'bad_date' | 'no_rate' | 'too_many';
export type RestructurePlan =
  | { ok: false; error: RestructureError }
  | {
    ok: true; rows: PlanRow[]; close: { id: string; to: Components }[]; retire: string[]; pastDueMoved: number;
    /** What the ledger changes by: new interest less the unearned interest it replaces. */
    delta: number; interest: number; carried: number; annualBps: number; frequency: Frequency;
  };

/**
 * Replace everything still owed with a new schedule. Principal is spread again (with interest at the agreed rate);
 * charges, late fees and interest already earned are carried over without earning further interest; interest not yet
 * earned is dropped and replaced. Rows partly paid are closed at what was paid, so a later reversal still reopens them.
 */
export function planRestructure(loan: Loan, rows: Installment[], day: number, input: RestructureInput): RestructurePlan {
  const open = openRows(rows);
  if (!open.length) return { ok: false, error: 'nothing_owed' };
  const { n, firstDue, frequency } = input;
  if (!Number.isInteger(n) || n < 1 || n > 104) return { ok: false, error: 'bad_count' };
  if (!Number.isInteger(firstDue) || firstDue <= day || firstDue > day + 365) return { ok: false, error: 'bad_date' };
  if (!loan.terms && input.annualBps) return { ok: false, error: 'no_rate' };
  const annualBps = loan.terms ? input.annualBps ?? loan.terms.annualBps : 0;
  if (!Number.isInteger(annualBps) || annualBps < 0 || annualBps > 10000) return { ok: false, error: 'no_rate' };

  const unpaid = open.map(unpaidOf);
  const principal = sum(unpaid, u => u.principal);
  const unearned = sum([...unearnedByRow(rows, day).values()], x => x);
  const carried = sum(unpaid, u => u.fee) + sum(unpaid, u => u.interest) - unearned;
  const late = sum(unpaid, u => u.lateFee);
  if (principal + carried + late < n * 100) return { ok: false, error: 'too_many' };

  const core = loan.terms && principal > 0
    ? amortize(principal, periodRate(annualBps, frequency), n, loan.terms.method)
    : spread(principal, n).map(p => ({ principal: p, interest: 0 }));
  const interest = sum(core, x => x.interest);
  const fees = spread(carried, n), lates = spread(late, n);

  const retire = open.filter(i => i.paid === 0);
  const gone = new Set(retire.map(i => i.id));
  const lastKept = Math.max(0, ...rows.filter(i => !i.kind && !gone.has(i.id)).map(i => i.no));
  const planned: PlanRow[] = core.map((x, k) => {
    const no = lastKept + k + 1;
    return {
      id: loan.id + '-' + String(no).padStart(2, '0'), no, due: dueDate(firstDue, k, frequency), from: k ? dueDate(firstDue, k - 1, frequency) : day,
      principal: x.principal, interest: x.interest, fee: fees[k], lateFee: lates[k], amount: x.principal + x.interest + fees[k] + lates[k],
    };
  });
  return {
    ok: true, rows: planned, close: open.filter(i => i.paid > 0).map(i => ({ id: i.id, to: splitPaid(i).paid })), retire: retire.map(i => i.id),
    pastDueMoved: retire.filter(i => i.due < day && !i.kind).length, delta: interest - unearned, interest, carried: carried + late, annualBps, frequency,
  };
}

/** The late fee a loan's policy would charge on one overdue row. */
export function lateFeeFor(i: Installment, policy: { kind: 'flat' | 'percent'; value: number }): number {
  return policy.kind === 'flat' ? policy.value : Math.round(((i.amount - i.paid) * policy.value) / 10000);
}

export interface PlanShape { owed: number; remaining: number; nextDue: number | null; lastDue: number | null; installment: number; annualBps: number | null; frequency: Frequency }
/** A short description of what is left to repay, kept before and after every change. */
export function planShape(loan: Loan, rows: Installment[], day: number): PlanShape {
  const open = openRows(rows);
  const next = open.find(i => i.due > day) ?? open[0];
  return {
    owed: sum(open, i => i.amount - i.paid), remaining: open.length, nextDue: next?.due ?? null, lastDue: open.length ? open[open.length - 1].due : null,
    installment: next ? next.amount : 0, annualBps: loan.terms?.annualBps ?? null, frequency: loan.terms?.frequency ?? 'weekly',
  };
}
