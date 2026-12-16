// Payment history, account statements and refunds: read-only views over the ledger.
import { CH } from '@/lib/engine/data';
import { explain } from '@/lib/engine/explain';
import type { Entry, Exception, State, Txn } from '@/lib/engine/types';
import { amtStr, dayFromIso, iso } from '@/lib/engine/util';

export interface PaymentFilter { bid?: string | null; q?: string; status?: string; ch?: string; from?: number | null; to?: number | null }

/** Read filters from a query string. Anything unrecognised is ignored. */
export function readFilter(get: (key: string) => string | undefined, bid: string | null): PaymentFilter {
  const day = (v: string | undefined) => (v ? dayFromIso(v) : null);
  return { bid, q: (get('q') ?? '').trim().slice(0, 80), status: get('status') ?? '', ch: get('ch') ?? '', from: day(get('from')), to: day(get('to')) };
}

export function filterPayments(S: State, f: PaymentFilter): Txn[] {
  const q = f.q?.toLowerCase() ?? '';
  return S.txnList.filter(t =>
    (!f.bid || t.borrowerId === f.bid)
    && (!f.status || t.state === f.status)
    && (!f.ch || t.ch === f.ch)
    && (f.from == null || t.day >= f.from)
    && (f.to == null || t.day <= f.to)
    && (!q || [t.tid, t.borrowerId ?? '', S.bById.get(t.borrowerId ?? '')?.name ?? ''].some(s => s.toLowerCase().includes(q))),
  ).sort((a, b) => b.day - a.day || b.min - a.min);
}

export function paginate<T>(items: T[], page: number, size = 25) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(pages, Math.max(1, Math.floor(page) || 1));
  return { rows: items.slice((current - 1) * size, current * size), page: current, pages, total: items.length };
}

export const STATE_LABEL: Record<string, string> = { applied: 'Applied', held: 'Held for review', failed: 'Failed', pending: 'Pending', reversed: 'Reversed', refund_due: 'Refund due', refunded: 'Refunded' };

export function paymentCsvRows(S: State, list: Txn[], withBorrower: boolean): unknown[][] {
  return [
    ['Date', 'Reference', 'Channel', ...(withBorrower ? ['Borrower ID', 'Borrower'] : []), 'Amount (PKR)', 'Status', 'Bank settled'],
    ...list.map(t => [iso(t.day), t.tid, CH[t.ch].name, ...(withBorrower ? [t.borrowerId ?? '', S.bById.get(t.borrowerId ?? '')?.name ?? 'Not matched'] : []), amtStr(t.amount), STATE_LABEL[t.state ?? ''] ?? t.status, t.settled ? 'yes' : 'no']),
  ];
}

export interface StatementLine { day: number; entry: Entry; text: string; loan: number; credit: number; balance: number; creditBalance: number }
export interface Statement { from: number; to: number; opening: number; closing: number; openingCredit: number; closingCredit: number; lines: StatementLine[]; payments: Txn[] }

/** One borrower's account over a period: what they owed at the start, every change since, and the running balance. */
export function statementFor(S: State, bid: string, from: number | null, to: number | null): Statement {
  const changes = S.ledger.entries
    .map(entry => {
      let loan = 0, credit = 0;
      for (const l of entry.lines) {
        if (l.sub !== bid) continue;
        if (l.acct === '1200') loan += l.dr - l.cr;
        if (l.acct === '2000') credit += l.cr - l.dr;
      }
      return { entry, loan, credit, touches: entry.lines.some(l => l.sub === bid) };
    })
    .filter(c => c.touches)
    .sort((a, b) => a.entry.day - b.entry.day);
  const first = from ?? changes[0]?.entry.day ?? S.today;
  const last = Math.max(first, to ?? S.today);
  let balance = 0, creditBalance = 0;
  for (const c of changes) if (c.entry.day < first) { balance += c.loan; creditBalance += c.credit; }
  const opening = balance, openingCredit = creditBalance;
  const lines: StatementLine[] = [];
  for (const c of changes) {
    if (c.entry.day < first || c.entry.day > last) continue;
    balance += c.loan;
    creditBalance += c.credit;
    lines.push({ day: c.entry.day, entry: c.entry, text: explain(c.entry, 'en'), loan: c.loan, credit: c.credit, balance, creditBalance });
  }
  return { from: first, to: last, opening, closing: balance, openingCredit, closingCredit: creditBalance, lines, payments: filterPayments(S, { bid, from: first, to: last }).reverse() };
}

export type RefundStatus = 'due' | 'paid' | 'cancelled' | 'void';
export interface RefundView {
  ex: Exception; id: string; bid: string | null; who: string; amount: number; source: string; day: number; status: RefundStatus;
  decidedBy: string; paidDay: number | null; reference: string | null; note: string | null; waitingDays: number;
}

export function listRefunds(S: State, bid?: string | null): RefundView[] {
  return S.exceptions.filter(e => e.kind === 'refund_payable' && (!bid || e.bid === bid)).map(ex => {
    const original = ex.from && ex.from !== 'credit' ? S.exById.get(ex.from) : undefined;
    const change = ex.from === 'credit' ? S.servicing.find(e => 'EX-PAY-CR-' + e.id === ex.id) : undefined;
    const action = ex.resolution?.action;
    const status: RefundStatus = ex.status !== 'resolved' ? 'due' : action === 'paid' ? 'paid' : action === 'cancel' ? 'cancelled' : 'void';
    const paid = status === 'paid' ? S.ledger.entries.find(e => e.id === ex.resolution?.je) : undefined;
    return {
      ex, id: ex.id, bid: ex.bid ?? null, amount: ex.amount, day: ex.day, status,
      who: ex.bid ? S.bById.get(ex.bid)?.name ?? ex.bid : ex.batch ? (ex.ch ? CH[ex.ch].name : 'Channel') : 'The sender',
      source: ex.from === 'credit' ? 'Borrower credit' : ex.batch ? 'Owed back to a channel' : 'Held payment ' + (ex.tid ?? ''),
      decidedBy: change?.by ?? original?.resolution?.by ?? '',
      paidDay: paid?.day ?? null, reference: paid?.params.payRef ?? null,
      // A paid refund already shows its date and reference, so it needs no note.
      note: status === 'due' ? change?.note ?? original?.resolution?.reason ?? null : status === 'paid' ? null : ex.resolution?.note ?? null,
      waitingDays: status === 'due' ? S.today - ex.day : 0,
    };
  }).reverse();
}
