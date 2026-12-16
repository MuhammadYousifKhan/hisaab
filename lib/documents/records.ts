// The documents the app hands out: payment receipts, refund vouchers, account statements and repayment schedules.
import { CH } from '@/lib/engine/data';
import type { Entry, State, Txn } from '@/lib/engine/types';
import { amtStr, fmtDate, fmtRs, hhmm, iso } from '@/lib/engine/util';
import { borrowerSummary } from '@/lib/engine/views';
import { effectiveCost, nominalRates } from '@/lib/loans/calculate';
import { splitPaid } from '@/lib/loans/schedule';
import type { RefundView, Statement } from '@/lib/payments/history';
import { STATE_LABEL } from '@/lib/payments/history';
import { documentPdf, type Block } from './pdf';

const date = (d: number) => fmtDate(d, 'en', true);
const rowName = (i: { no: number; kind?: string }) => (i.kind === 'prepayment' ? 'Early' : i.kind === 'recovery' ? 'Due back' : String(i.no));
const STATUS: Record<string, string> = { ontime: 'Paid on time', late: 'Paid late', overdue: 'Overdue', today: 'Due today', upcoming: 'Coming up' };

export function termsLine(S: State, bid: string): string {
  const t = S.loanByBid.get(bid)?.terms;
  if (!t) return 'Service-charge loan, no interest';
  const r = nominalRates(t.annualBps);
  return `${r.annual.toFixed(2)}% a year (${r.monthly.toFixed(3)}% a month, ${r.weekly.toFixed(3)}% a week), ${t.method === 'flat' ? 'flat' : 'declining balance'}, ${t.frequency}`;
}

const ownerFacts = (S: State, bid: string): [string, string][] => {
  const b = S.bById.get(bid)!, loan = S.loanByBid.get(bid);
  return [['Borrower', `${b.name} (${bid})`], ['Loan', loan ? loan.id : 'No loan'], ...(loan ? [['Terms', termsLine(S, bid)] as [string, string]] : [])];
};

export const receiptNumber = (bookId: number, tid: string) => 'R' + bookId + '-' + tid.replace(/[^A-Za-z0-9-]/g, '-');

/** Where a payment's money went, read back from the entries it posted. */
function allocation(S: State, t: Txn): { rows: string[][]; credit: number; entries: Entry[] } {
  const byId = new Map(S.ledger.entries.map(e => [e.id, e]));
  const entries = t.entries.map(id => byId.get(id)).filter((e): e is Entry => !!e && !e.reversedBy);
  const rows: string[][] = [];
  let credit = 0;
  for (const e of entries) {
    for (const a of e.params.applied ?? []) rows.push(['Installment ' + a.no, fmtRs(a.amt)]);
    credit += e.params.excess ?? 0;
    if (e.reason === 'EARLY_REPAYMENT') { rows.push(['Early repayment from credit', fmtRs(e.params.amount ?? 0)]); credit -= e.params.amount ?? 0; }
  }
  if (credit > 0) rows.push(['Held as your credit', fmtRs(credit)]);
  return { rows, credit, entries };
}

export function receiptPdf(S: State, bookId: number, t: Txn) {
  const bid = t.borrowerId!;
  const a = allocation(S, t);
  // What was owed once this payment was applied: the loan balance just after its first applying entry.
  const applied = a.entries.find(e => e.params.applied);
  let balance: number | null = null;
  if (applied) {
    balance = 0;
    for (const e of S.ledger.entries) {
      for (const l of e.lines) if (l.sub === bid && l.acct === '1200') balance += l.dr - l.cr;
      if (e.id === applied.id) break;
    }
  }
  return documentPdf('Payment receipt', 'Receipt ' + receiptNumber(bookId, t.tid) + '  |  issued ' + date(S.today), [
    { type: 'facts', rows: [...ownerFacts(S, bid), ['Amount received', fmtRs(t.amount)], ['Paid through', CH[t.ch].name], ['Transaction ID', t.tid], ['Payment date', date(t.day) + ', ' + hhmm(t.min)], ['Bank settlement', t.settled ? 'Confirmed ' + date(t.settleDay ?? t.day) : 'Not yet confirmed by the bank'], ...(balance === null ? [] : [['Owed after this payment', fmtRs(balance)] as [string, string]])] },
    { type: 'heading', text: 'Where the money went' },
    { type: 'table', head: ['Applied to', 'Amount'], widths: [3, 1], right: [1], rows: a.rows },
    { type: 'text', muted: true, text: 'This receipt confirms that the payment was applied to the account. It is not by itself proof that the money reached the lender’s bank; see Bank settlement above. If the payment channel later reverses it, the account changes and this receipt no longer applies.' },
  ]);
}

export function voucherPdf(S: State, bookId: number, r: RefundView) {
  return documentPdf('Refund voucher', 'Voucher V' + bookId + '-' + r.id.replace(/[^A-Za-z0-9-]/g, '-'), [
    { type: 'facts', rows: [...(r.bid ? ownerFacts(S, r.bid) : [['Paid to', r.who] as [string, string]]), ['Amount refunded', fmtRs(r.amount)], ['Refund of', r.source], ['Decided', date(r.day) + (r.decidedBy ? ' by ' + r.decidedBy : '')], ['Paid out', r.paidDay === null ? '-' : date(r.paidDay)], ['Payout reference', r.reference ?? 'Not recorded']] },
    { type: 'text', muted: true, text: 'The lender recorded this payout in its ledger on the date shown. Compare the payout reference with your wallet or bank statement.' },
  ]);
}

export function statementPdf(S: State, bid: string, st: Statement) {
  const s = borrowerSummary(S, bid);
  const signed = (v: number) => (v === 0 ? '' : (v > 0 ? '+' : '-') + fmtRs(Math.abs(v)));
  return documentPdf('Account statement', date(st.from) + ' to ' + date(st.to) + '  |  issued ' + date(S.today), [
    { type: 'facts', rows: [...ownerFacts(S, bid), ['Owed at the start', fmtRs(st.opening)], ['Owed at the end', fmtRs(st.closing)], ['Credit at the end', fmtRs(st.closingCredit)]] },
    { type: 'heading', text: 'Account activity' },
    { type: 'table', head: ['Date', 'What happened', 'Owed', 'Credit', 'Balance owed'], widths: [1.2, 4.2, 1.2, 1.1, 1.3], right: [2, 3, 4], empty: 'No changes in this period.', rows: st.lines.map(l => [date(l.day), l.text, signed(l.loan), signed(l.credit), fmtRs(l.balance)]) },
    { type: 'heading', text: 'Payments received' },
    { type: 'table', head: ['Date', 'Transaction ID', 'Channel', 'Status', 'Amount'], widths: [1.2, 2.2, 1.6, 1.4, 1.2], right: [4], empty: 'No payments in this period.', rows: st.payments.map(t => [date(t.day), t.tid, CH[t.ch].name, STATE_LABEL[t.state ?? ''] ?? t.status, fmtRs(t.amount)]) },
    { type: 'heading', text: 'Repayment schedule as it stands' },
    { type: 'table', head: ['No.', 'Due', 'Amount', 'Paid', 'Status'], widths: [0.7, 1.6, 1.4, 1.4, 1.5], right: [2, 3], empty: 'No loan.', rows: s.insts.map(i => [rowName(i), date(i.due), fmtRs(i.amount), fmtRs(i.paid), i.closed ? 'Closed at restructure' : STATUS[i.status]]) },
  ] satisfies Block[]);
}

export function schedulePdf(S: State, bid: string) {
  const s = borrowerSummary(S, bid), loan = s.loan!;
  const sum = (f: (i: (typeof s.insts)[number]) => number) => s.insts.reduce((t, i) => t + f(i), 0);
  const original = S.ledger.entries.find(e => e.reason === 'LOAN_DISBURSED' && e.params.bid === bid);
  const cost = loan.terms && loan.restructures === 0 ? effectiveCost(loan.principal, s.insts.filter(i => !i.kind).map(i => i.amount), loan.terms.frequency) : null;
  return documentPdf('Repayment schedule', loan.id + '  |  as of ' + date(S.today), [
    { type: 'facts', rows: [...ownerFacts(S, bid), ['Amount lent', fmtRs(loan.principal)], ['Agreed total at issue', fmtRs(original?.params.total ?? loan.total)], ['Still owed', fmtRs(s.owed)], ...(cost ? [['Yearly cost including charges', cost.nominal.toFixed(2) + '% (not compounded)'] as [string, string]] : [])] },
    { type: 'table', head: ['No.', 'Due', 'Principal', 'Interest', 'Charges', 'Late fee', 'Total', 'Paid'], widths: [0.6, 1.4, 1.2, 1.1, 1.1, 1, 1.2, 1.2], right: [2, 3, 4, 5, 6, 7],
      rows: s.insts.map(i => [rowName(i), date(i.due), amtStr(i.principal), amtStr(i.interest), amtStr(i.fee), amtStr(i.lateFee), amtStr(i.amount), amtStr(i.paid)]),
      total: ['', 'Total', amtStr(sum(i => i.principal)), amtStr(sum(i => i.interest)), amtStr(sum(i => i.fee)), amtStr(sum(i => i.lateFee)), amtStr(sum(i => i.amount)), amtStr(sum(i => i.paid))] },
    { type: 'text', muted: true, text: 'Amounts in Pakistani rupees. Money paid into an installment covers any late fee first, then charges, then interest, then principal.' },
  ]);
}

export function scheduleCsvRows(S: State, bid: string): unknown[][] {
  const s = borrowerSummary(S, bid);
  return [
    ['No.', 'Due', 'Principal', 'Interest', 'Charges', 'Late fee', 'Waived or rebated', 'Total', 'Paid', 'Unpaid principal', 'Status'],
    ...s.insts.map(i => [rowName(i), iso(i.due), amtStr(i.principal), amtStr(i.interest), amtStr(i.fee), amtStr(i.lateFee), amtStr(i.waived), amtStr(i.amount), amtStr(i.paid), amtStr(splitPaid(i).unpaid.principal), i.closed ? 'Closed at restructure' : STATUS[i.status]]),
  ];
}

export function statementCsvRows(st: Statement): unknown[][] {
  const signed = (v: number) => (v < 0 ? '-' : '') + amtStr(Math.abs(v));
  return [
    ['Date', 'Entry', 'What happened', 'Change in amount owed', 'Change in credit', 'Balance owed', 'Credit balance'],
    [iso(st.from), '', 'Opening balance', '', '', signed(st.opening), signed(st.openingCredit)],
    ...st.lines.map(l => [iso(l.day), l.entry.id, l.text, signed(l.loan), signed(l.credit), signed(l.balance), signed(l.creditBalance)]),
  ];
}
