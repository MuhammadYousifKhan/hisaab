import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Metric, { Metrics } from '@/components/Metric';
import PageHeader from '@/components/PageHeader';
import ScheduleChart from '@/components/charts/ScheduleChart';
import { RateStrip } from '@/components/loans/Calculator';
import ServicePanel from '@/components/loans/ServicePanel';
import CountUp from '@/components/motion/CountUp';
import { Pill } from '@/components/ui';
import { requireOps } from '@/lib/auth/viewer';
import { loadState } from '@/lib/db/store';
import { REASON_LABEL } from '@/lib/engine/data';
import { explain } from '@/lib/engine/explain';
import type { ServiceEvent } from '@/lib/engine/types';
import { fmtDate, fmtRs, iso } from '@/lib/engine/util';
import { borrowerSummary, type InstView } from '@/lib/engine/views';
import { effectiveCost } from '@/lib/loans/calculate';
import { lateFeeSettings, lateFeesCharged } from '@/lib/loans/late-fees';
import { describeLateFee } from '@/lib/loans/product-rules';
import { settlementQuote } from '@/lib/loans/schedule';
import { PAGE } from '@/lib/ui/pages';

export const dynamic = 'force-dynamic';
export const metadata = { title: PAGE.loanAccount };

const OP_LABEL: Record<ServiceEvent['op'], string> = { prepay: 'Part repayment', settle: 'Early settlement', restructure: 'Restructured', penalty: 'Late fee', waive: 'Waiver', refund_credit: 'Credit refund' };
const MODE_LABEL = { advance: 'paid upcoming installments', reduce_term: 'shortened the term', reduce_installment: 'lowered the installments' };

function rowStatus(i: InstView) {
  if (i.closed) return <Pill cls="neutral" icon="↻">Closed at restructure</Pill>;
  if (i.paid >= i.amount) return <Pill cls={i.status === 'late' ? 'warn' : 'good'} icon="✓">{i.status === 'late' ? 'Paid late' : 'Paid'}</Pill>;
  if (i.status === 'overdue') return <Pill cls="crit" icon="!">Overdue</Pill>;
  return <Pill cls="neutral" icon="◷">{i.status === 'today' ? 'Due today' : 'Coming up'}</Pill>;
}
const rowName = (i: InstView) => (i.kind === 'prepayment' ? 'Early' : i.kind === 'recovery' ? 'Due back' : '#' + i.no);

export default async function LoanPage({ params }: { params: Promise<{ bid: string }> }) {
  await requireOps('/loans');
  const { bid } = await params;
  const { S } = await loadState();
  if (!S.loanByBid.has(bid)) notFound();
  const s = borrowerSummary(S, bid), loan = s.loan!;
  const overdue = s.overdue.reduce((n, i) => n + i.amount - i.paid, 0);
  const quote = settlementQuote(loan, s.insts, S.today);
  const history = S.servicing.filter(e => e.bid === bid).slice().reverse();
  const adjustments = s.changes.filter(e => ['INTEREST_REINSTATED', 'CREDIT_UNAPPLIED', 'CREDIT_SHORTFALL_DUE'].includes(e.reason));
  const settings = lateFeeSettings();
  const scheduled = s.insts.filter(i => !i.kind);
  const cost = loan.terms && !loan.restructures && !history.length ? effectiveCost(loan.principal, scheduled.map(i => i.amount), loan.terms.frequency) : null;
  const base = '/api/statements/' + bid;
  const policy = loan.terms?.lateFee;

  return (
    <div className="page workspace">
      <PageHeader title={s.b.name} back={{ href: '/loans', label: PAGE.loans }}
        description={PAGE.loanAccount + ' ' + loan.id}
        actions={<Link className="btn ghost" href={'/borrower/' + bid}>{PAGE.borrowerView}</Link>}>
        <div className="row-actions">
          {s.owed <= 0 ? <Pill cls="good" icon="✓">Paid off</Pill> : overdue ? <Pill cls="crit" icon="!">Behind</Pill> : <Pill cls="info" icon="→">On track</Pill>}
          <span className="muted">{loan.terms ? (loan.terms.productName ? loan.terms.productName + ' · ' : '') + (loan.terms.method === 'flat' ? 'Flat rate' : 'Declining balance') + ' · ' + loan.terms.frequency : 'Original service-charge loan'} · started {fmtDate(loan.start, 'en', true)}</span>
        </div>
      </PageHeader>

      <Metrics>
        <Metric label="Outstanding" icon="wallet" value={<CountUp value={s.owed} format="money" />} note={'of ' + fmtRs(loan.total) + ' in total'} />
        <Metric label="Available credit" icon="bank" tone="good" value={<CountUp value={Math.max(0, s.credit)} format="money" />} note="Paid in, not yet used" />
        <Metric label="Overdue" icon="clock" tone={overdue ? 'crit' : 'good'} value={<CountUp value={overdue} format="money" />} note={s.overdue.length + ' installment' + (s.overdue.length === 1 ? '' : 's')} />
        <Metric label="Settles today for" icon="check" tone="neutral" value={<CountUp value={quote.payoff} format="money" />} note={quote.rebate ? 'saves ' + fmtRs(quote.rebate) + ' of interest' : 'the full balance'} />
      </Metrics>

      <section className="panel">
        <h2>Terms</h2>
        {loan.terms ? <RateStrip annualBps={loan.terms.annualBps} /> : <p className="muted">A fixed service charge of {fmtRs(loan.fee)}; no interest rate.</p>}
        <dl className="facts">
          <dt>Amount lent</dt><dd>{fmtRs(loan.principal)}</dd>
          {cost && <><dt>Yearly cost with charges</dt><dd>{cost.nominal.toFixed(2)}% (not compounded)</dd></>}
          <dt>Late fee policy</dt><dd>{describeLateFee(policy)}{policy && !settings.enabled ? ' (late fees are switched off)' : ''}</dd>
          <dt>Early payment</dt><dd>{loan.terms ? loan.terms.rebate === false ? 'No interest rebate' : 'Unearned interest is taken off' : 'No interest to rebate'}</dd>
          {loan.restructures > 0 && <><dt>Restructured</dt><dd>{loan.restructures} time{loan.restructures === 1 ? '' : 's'}; {loan.rescheduledPastDue} past-due installment{loan.rescheduledPastDue === 1 ? '' : 's'} moved</dd></>}
        </dl>
      </section>

      <div className="workspace-split">
        <section className="panel">
          {s.owed > 0 || s.credit > 0
            ? <ServicePanel loan={loan} rows={S.insts.filter(i => i.bid === bid)} today={S.today} owed={s.owed} credit={s.credit} requestId={randomUUID()}
              lateFees={{ enabled: settings.enabled, reference: settings.reference, cap: settings.cap, charged: lateFeesCharged(S, bid) }} />
            : <div className="empty-state"><h2>Nothing left to manage</h2><p>This loan is paid off and there is no unused credit.</p></div>}
        </section>
        <section className="panel">
          <h2>What each installment is made of</h2>
          <ScheduleChart rows={scheduled.map(i => ({ no: i.no, due: i.due, principal: i.principal, interest: i.interest, charges: i.fee + i.lateFee }))} />
          <h2 className="mt">History of changes</h2>
          {!history.length && !adjustments.length && <p className="muted">No changes since the loan was issued.</p>}
          <ol className="timeline">
            {history.map(e => (
              <li key={e.id}>
                <span className="when">{fmtDate(e.day, 'en', true)} · {e.by}</span>
                <p><b>{OP_LABEL[e.op]}</b>{e.mode ? ': ' + MODE_LABEL[e.mode] : ''}{e.amount ? ' · ' + fmtRs(e.amount) : ''}{e.rebate ? ' · ' + fmtRs(e.rebate) + ' interest taken off' : ''}</p>
                {e.op === 'restructure' && e.before && e.after && <p className="small">{e.before.remaining} × about {fmtRs(e.before.installment)} → {e.after.remaining} × about {fmtRs(e.after.installment)}, {e.after.frequency}{e.after.annualBps !== null ? ' at ' + e.after.annualBps / 100 + '% a year' : ''}</p>}
                <p className="reason">“{e.note}”</p>
              </li>
            ))}
            {adjustments.map(e => <li key={e.id}><span className="when">{fmtDate(e.day, 'en', true)} · {REASON_LABEL[e.reason]}</span><p>{explain(e, 'en')}</p></li>)}
          </ol>
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div><h2>Repayment schedule</h2><p className="muted small">Money paid into an installment covers any late fee first, then charges, interest and principal.</p></div>
          <div className="button-row"><a className="btn ghost sm" href={base + '?format=schedule'}>Schedule PDF</a><a className="btn ghost sm" href={base + '?format=schedule-csv'}>Schedule CSV</a></div>
        </div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>No.</th><th>Due</th><th className="n">Principal</th><th className="n">Interest</th><th className="n">Charges</th><th className="n">Late fee</th><th className="n">Total</th><th className="n">Paid</th><th>Status</th></tr></thead>
            <tbody>
              {s.insts.map(i => (
                <tr key={i.id}>
                  <td>{rowName(i)}</td><td>{fmtDate(i.due, 'en', true)}</td><td className="n">{fmtRs(i.principal)}</td><td className="n">{fmtRs(i.interest)}</td><td className="n">{fmtRs(i.fee)}</td><td className="n">{i.lateFee ? fmtRs(i.lateFee) : '—'}</td>
                  <td className="n"><b>{fmtRs(i.amount)}</b>{i.waived > 0 && <><br /><span className="muted small">{fmtRs(i.waived)} taken off</span></>}</td><td className="n">{fmtRs(i.paid)}</td><td>{rowStatus(i)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <h2>Account statement</h2>
        <form className="payment-filters" action={base} method="get">
          <label>From<input type="date" name="from" defaultValue={iso(loan.start)} max={iso(S.today)} /></label>
          <label>To<input type="date" name="to" defaultValue={iso(S.today)} max={iso(S.today)} /></label>
          <button className="btn" name="format" value="pdf">Download PDF</button>
          <button className="btn ghost" name="format" value="statement-csv">Download CSV</button>
        </form>
      </section>
    </div>
  );
}
