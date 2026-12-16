// Late and overdue tracking, from the installment schedule. Read-only.
import type { State } from '@/lib/engine/types';
import { countsInRecord } from '@/lib/engine/views';

export const BUCKETS = [
  { key: 'd7', label: '1–7 days', min: 1, max: 7 },
  { key: 'd30', label: '8–30 days', min: 8, max: 30 },
  { key: 'd60', label: '31–60 days', min: 31, max: 60 },
  { key: 'd90', label: '61–90 days', min: 61, max: 90 },
  { key: 'd90plus', label: 'Over 90 days', min: 91, max: Infinity },
] as const;
export type BucketKey = (typeof BUCKETS)[number]['key'];
export const bucketFor = (daysLate: number) => BUCKETS.find(b => daysLate >= b.min && daysLate <= b.max)!;

export interface OverdueAccount {
  bid: string; name: string; phone: string; loanId: string; overdue: number; installments: number;
  /** Days since the oldest unpaid installment fell due. */
  daysLate: number; bucket: BucketKey;
  /** Every overdue installment is still within the grace days of the loan's late-fee policy. */
  inGrace: boolean;
  outstanding: number; lastPaymentDay: number | null; paidLate: number;
}
export interface Aging {
  accounts: OverdueAccount[];
  buckets: { key: BucketKey; label: string; amount: number; installments: number }[];
  total: number; outstanding: number;
  /** Installments paid in full, but after their due date. */
  paidLate: number;
}

export function agingReport(S: State, bid?: string | null): Aging {
  const buckets = BUCKETS.map(b => ({ key: b.key, label: b.label, amount: 0, installments: 0 }));
  const accounts: OverdueAccount[] = [];
  let paidLate = 0;
  for (const loan of S.loans) {
    if (bid && loan.bid !== bid) continue;
    const rows = S.insts.filter(i => i.bid === loan.bid);
    const late = rows.filter(i => countsInRecord(i) && i.paid >= i.amount && (i.fullDay ?? 0) > i.due).length;
    paidLate += late;
    const overdue = rows.filter(i => i.due < S.today && i.paid < i.amount);
    if (!overdue.length) continue;
    for (const i of overdue) {
      const slot = buckets.find(b => b.key === bucketFor(S.today - i.due).key)!;
      slot.amount += i.amount - i.paid;
      slot.installments += 1;
    }
    const daysLate = S.today - Math.min(...overdue.map(i => i.due));
    const grace = loan.terms?.lateFee?.graceDays ?? 0;
    const b = S.bById.get(loan.bid)!;
    const paid = S.txnList.filter(t => t.borrowerId === loan.bid && t.state === 'applied');
    accounts.push({
      bid: loan.bid, name: b.name, phone: b.phone, loanId: loan.id, overdue: overdue.reduce((s, i) => s + i.amount - i.paid, 0), installments: overdue.length,
      daysLate, bucket: bucketFor(daysLate).key, inGrace: grace > 0 && daysLate <= grace, outstanding: S.ledger.balance('1200', loan.bid),
      lastPaymentDay: paid.length ? Math.max(...paid.map(t => t.day)) : null, paidLate: late,
    });
  }
  accounts.sort((a, b) => b.daysLate - a.daysLate || b.overdue - a.overdue);
  return { accounts, buckets, total: accounts.reduce((s, a) => s + a.overdue, 0), outstanding: accounts.reduce((s, a) => s + a.outstanding, 0), paidLate };
}
