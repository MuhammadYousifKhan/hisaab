// Spreadsheet exports across accounts. A borrower only ever gets their own rows; collections lists are staff only.
import { getSession, loadView } from '@/lib/auth/viewer';
import { csvFile } from '@/lib/documents/pdf';
import { amtStr, iso } from '@/lib/engine/util';
import { lateFeeHistory } from '@/lib/loans/late-fees';
import { agingReport, BUCKETS } from '@/lib/payments/collections';
import { filterPayments, listRefunds, paymentCsvRows, readFilter } from '@/lib/payments/history';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

export async function GET(req: Request, context: { params: Promise<{ kind: string }> }) {
  const session = await getSession();
  if (!session) return new Response('Sign in required', { status: 401, headers });
  const { kind } = await context.params;
  const staff = session.role === 'ops';
  const own = session.role === 'borrower' ? session.bid : null;
  if (!staff && (kind === 'overdue' || kind === 'late-fees')) return new Response('Forbidden', { status: 403, headers });
  const { S } = await loadView(session);
  const q = new URL(req.url).searchParams;
  let rows: unknown[][];
  if (kind === 'payments') {
    rows = paymentCsvRows(S, filterPayments(S, readFilter(k => q.get(k) ?? undefined, own)), staff);
  } else if (kind === 'refunds') {
    rows = [['Decided', 'Reference', 'Borrower ID', 'Paid to', 'Source', 'Amount (PKR)', 'Status', 'Paid out', 'Payout reference'],
      ...listRefunds(S, own).map(r => [iso(r.day), r.id, r.bid ?? '', r.who, r.source, amtStr(r.amount), r.status, r.paidDay === null ? '' : iso(r.paidDay), r.reference ?? ''])];
  } else if (kind === 'overdue') {
    rows = [['Borrower ID', 'Borrower', 'Mobile', 'Loan', 'Overdue (PKR)', 'Installments overdue', 'Days late', 'Age band', 'In grace', 'Total owed (PKR)', 'Last payment'],
      ...agingReport(S).accounts.map(a => [a.bid, a.name, a.phone, a.loanId, amtStr(a.overdue), a.installments, a.daysLate, BUCKETS.find(b => b.key === a.bucket)!.label, a.inGrace ? 'yes' : 'no', amtStr(a.outstanding), a.lastPaymentDay === null ? '' : iso(a.lastPaymentDay)])];
  } else if (kind === 'late-fees') {
    rows = [['Date', 'Entry', 'Borrower ID', 'Borrower', 'Installment', 'Fee (PKR)', 'Recorded by', 'Policy basis'],
      ...lateFeeHistory(S).map(f => [iso(f.day), f.entry, f.bid, S.bById.get(f.bid)?.name ?? '', f.no ?? '', amtStr(f.amount), f.by, f.note ?? ''])];
  } else return new Response('Not found', { status: 404, headers });
  return new Response(csvFile(rows), { headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="hisaab-' + kind + '.csv"' } });
}
