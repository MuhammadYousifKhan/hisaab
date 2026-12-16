import { z } from 'zod';
import { DAY0 } from '@/lib/engine/util';

export const Terms = z.object({
  annualBps: z.number().int().min(0).max(10000),
  method: z.enum(['flat', 'declining']),
  frequency: z.enum(['weekly', 'monthly']),
});
export type Terms = z.infer<typeof Terms>;
export type Frequency = Terms['frequency'];

/** value is paisa for a flat fee, basis points of the overdue amount for a percentage. */
export const LateFeePolicy = z.object({
  kind: z.enum(['flat', 'percent']),
  value: z.number().int().positive().max(100_000_000),
  graceDays: z.number().int().min(0).max(60),
});
export type LateFeePolicy = z.infer<typeof LateFeePolicy>;

/** The terms copied into a loan when it is issued. Later product changes never touch them. */
export const LoanTerms = Terms.extend({
  /** Take unearned interest off when the loan is paid down early. Treated as true when not recorded. */
  rebate: z.boolean().optional(),
  lateFee: LateFeePolicy.nullish(),
  productId: z.number().int().positive().optional(),
  productName: z.string().max(60).optional(),
});
export type LoanTerms = z.infer<typeof LoanTerms>;

export const QuoteInput = Terms.extend({
  principal: z.number().int().min(10000).max(100_000_000),
  fee: z.number().int().min(0).max(50_000_000),
  n: z.number().int().min(1).max(104),
  firstDue: z.number().int().min(-10000).max(100000),
});
export type QuoteInput = z.infer<typeof QuoteInput>;
export interface ScheduleRow { no: number; due: number; principal: number; interest: number; fee: number; amount: number; balance: number }

/** Calendar months stay anchored to the original day, clamped at month end. */
export function dueDate(first: number, index: number, frequency: Frequency) {
  if (frequency === 'weekly') return first + index * 7;
  const d = new Date(DAY0 + first * 86400000);
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + index + 1, 0)).getUTCDate();
  return Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + index, Math.min(d.getUTCDate(), end)) - DAY0) / 86400000);
}

export const periodsPerYear = (f: Frequency) => (f === 'weekly' ? 52 : 12);
export const periodRate = (annualBps: number, f: Frequency) => annualBps / 10000 / periodsPerYear(f);

/** Nominal percentages: the annual rate divided by 12 and by 52. */
export const nominalRates = (annualBps: number) => ({ annual: annualBps / 100, monthly: annualBps / 1200, weekly: annualBps / 5200 });

export type RateBasis = 'year' | 'month' | 'week';
/** A rate typed per year, per month or per week, stored as annual basis points. */
export function toAnnualBps(percent: number, basis: RateBasis): number {
  return Math.round(percent * 100 * (basis === 'year' ? 1 : basis === 'month' ? 12 : 52));
}

/** The level payment that repays `principal` over `n` periods at `r` per period. */
export const annuity = (principal: number, r: number, n: number) => (r === 0 ? principal / n : (principal * r) / -Math.expm1(-n * Math.log1p(r)));

/** `total` paisa in `n` whole parts; the last takes the remainder. */
export function spread(total: number, n: number): number[] {
  const each = Math.floor(total / n);
  return Array.from({ length: n }, (_, k) => (k === n - 1 ? total - each * (n - 1) : each));
}

/** Principal and interest per period. Interest is rounded to paisa each period; nothing compounds. */
export function amortize(principal: number, r: number, n: number, method: Terms['method']): { principal: number; interest: number }[] {
  const level = Math.round(annuity(principal, r, n));
  const flat = spread(Math.round(principal * r * n), n);
  const rows: { principal: number; interest: number }[] = [];
  let balance = principal;
  for (let k = 0; k < n; k++) {
    const interest = method === 'flat' ? flat[k] : Math.round(balance * r);
    const part = k === n - 1 ? balance : Math.min(balance, method === 'flat' ? Math.floor(principal / n) : Math.max(0, level - interest));
    balance -= part;
    rows.push({ principal: part, interest });
  }
  return rows;
}

/**
 * What the borrowing really costs per year, service charge included: the periodic rate that discounts every
 * installment back to the amount lent. `nominal` is that rate times the periods in a year; `compounded` compounds it.
 */
export function effectiveCost(principal: number, amounts: number[], frequency: Frequency): { nominal: number; compounded: number } {
  const total = amounts.reduce((s, a) => s + a, 0);
  if (principal <= 0 || total <= principal) return { nominal: 0, compounded: 0 };
  const pv = (r: number) => amounts.reduce((s, a, k) => s + a / Math.pow(1 + r, k + 1), 0);
  let lo = 0, hi = 1;
  while (pv(hi) > principal && hi < 1e6) hi *= 2;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (pv(mid) > principal) lo = mid;
    else hi = mid;
  }
  const p = periodsPerYear(frequency);
  return { nominal: lo * p * 100, compounded: (Math.pow(1 + lo, p) - 1) * 100 };
}

/** Nominal annual rate / 52 or / 12. The final installment absorbs rounding; fees do not earn interest. */
export function calculateLoan(input: QuoteInput) {
  const x = QuoteInput.parse(input);
  const parts = amortize(x.principal, periodRate(x.annualBps, x.frequency), x.n, x.method);
  const fees = spread(x.fee, x.n);
  let balance = x.principal;
  const rows: ScheduleRow[] = parts.map((p, k) => {
    balance -= p.principal;
    return { no: k + 1, due: dueDate(x.firstDue, k, x.frequency), principal: p.principal, interest: p.interest, fee: fees[k], amount: p.principal + p.interest + fees[k], balance };
  });
  const interest = rows.reduce((s, row) => s + row.interest, 0);
  return { rows, interest, total: x.principal + x.fee + interest, installment: rows[0].amount, rates: nominalRates(x.annualBps) };
}
