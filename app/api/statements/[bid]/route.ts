// One account's documents. Staff may download any; a borrower only their own.
//   (default) statement PDF · ?format=statement-csv · ?format=schedule · ?format=schedule-csv · ?format=csv (payments)
//   ?receipt=<transaction ID> · ?voucher=<refund item ID> · &from=YYYY-MM-DD&to=YYYY-MM-DD for statements and payments
import { getSession, loadView } from '@/lib/auth/viewer';
import { csvFile } from '@/lib/documents/pdf';
import { receiptPdf, scheduleCsvRows, schedulePdf, statementCsvRows, statementPdf, voucherPdf } from '@/lib/documents/records';
import { dayFromIso } from '@/lib/engine/util';
import { filterPayments, listRefunds, paymentCsvRows, statementFor } from '@/lib/payments/history';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
// Filenames are built only from characters we choose.
const safe = (s: string) => s.replace(/[^A-Za-z0-9-]/g, '-').slice(0, 60);
const file = (body: BodyInit, type: string, name: string) => new Response(body, { headers: { ...headers, 'Content-Type': type, 'Content-Disposition': 'attachment; filename="' + name + '"' } });
const pdf = (body: Uint8Array<ArrayBuffer>, name: string) => file(body, 'application/pdf', name);
const csv = (rows: unknown[][], name: string) => file(csvFile(rows), 'text/csv; charset=utf-8', name);
const refuse = (text: string, status: number) => new Response(text, { status, headers });

export async function GET(req: Request, context: { params: Promise<{ bid: string }> }) {
  const session = await getSession();
  const { bid } = await context.params;
  if (!session) return refuse('Sign in required', 401);
  if (session.role === 'borrower' && session.bid !== bid) return refuse('Forbidden', 403);
  const L = await loadView(session);
  const { S } = L;
  if (!S.bById.has(bid)) return refuse('Not found', 404);
  const q = new URL(req.url).searchParams;
  const format = q.get('format') ?? 'pdf';
  const from = dayFromIso(q.get('from') ?? ''), to = dayFromIso(q.get('to') ?? '');

  const tid = q.get('receipt');
  if (tid !== null) {
    const t = S.txns.get(tid);
    if (!t || t.borrowerId !== bid || t.state !== 'applied') return refuse('No applied payment receipt found', 404);
    return pdf(receiptPdf(S, L.book.id, t), 'hisaab-receipt-' + safe(tid) + '.pdf');
  }
  const voucher = q.get('voucher');
  if (voucher !== null) {
    const refund = listRefunds(S, bid).find(r => r.id === voucher && r.status === 'paid');
    if (!refund) return refuse('No paid refund found', 404);
    return pdf(voucherPdf(S, L.book.id, refund), 'hisaab-refund-' + safe(voucher) + '.pdf');
  }
  if (format === 'csv') return csv(paymentCsvRows(S, filterPayments(S, { bid, from, to }), false), 'hisaab-payments-' + safe(bid) + '.csv');
  if (format === 'schedule' || format === 'schedule-csv') {
    if (!S.loanByBid.has(bid)) return refuse('This account has no loan', 404);
    return format === 'schedule' ? pdf(schedulePdf(S, bid), 'hisaab-schedule-' + safe(bid) + '.pdf') : csv(scheduleCsvRows(S, bid), 'hisaab-schedule-' + safe(bid) + '.csv');
  }
  const statement = statementFor(S, bid, from, to);
  return format === 'statement-csv' ? csv(statementCsvRows(statement), 'hisaab-statement-' + safe(bid) + '.csv') : pdf(statementPdf(S, bid, statement), 'hisaab-statement-' + safe(bid) + '.pdf');
}
