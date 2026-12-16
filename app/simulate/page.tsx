import type { Metadata } from 'next';
import Link from 'next/link';
import Metric, { Metrics } from '@/components/Metric';
import PageHeader from '@/components/PageHeader';
import { AdvanceForm, BrokenForm, ClaimPaidForm, DepositForm, RepeatForm, ReverseForm, SandboxForm, SendForm, SettleForm } from '@/components/SimForms';
import { Pill } from '@/components/ui';
import { requireOps } from '@/lib/auth/viewer';
import { clockFor, loadState } from '@/lib/db/store';
import { CH, claimLeft, dayName, fmtDate, fmtRs } from '@/lib/engine';
import { openFlash } from '@/lib/security/flash';
import { simulatorEnabled } from '@/lib/security/settings';
import { PAGE } from '@/lib/ui/pages';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: PAGE.simulator };

export default async function SimulatePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ok = openFlash(sp.ok);
  await requireOps('/simulate');
  if (!simulatorEnabled()) {
    return (
      <div className="page">
        <PageHeader title={PAGE.simulator} icon="simulator" />
        <section className="panel empty-state">
          <h2>The simulator is turned off here</h2>
          <p>It writes made-up payments and bank lines into the live ledger, which can’t be edited or deleted afterwards. In production it stays off unless the deployment sets SIMULATOR_ENABLED=true.</p>
          <Link className="btn" href="/console?tab=intake">Add real payments instead</Link>
        </section>
      </div>
    );
  }
  const L = await loadState();
  const { S, book } = L;
  const withLoan = S.borrowers.filter(b => S.loanByBid.has(b.id)).map(b => ({ id: b.id, name: b.name, phone: b.phone }));
  const reversible = S.txnList.filter(t => t.ch !== 'BR' && (t.state === 'applied' || t.state === 'held')).slice().reverse().slice(0, 40)
    .map(t => ({ tid: t.tid, label: t.tid + ' · ' + CH[t.ch].name + ' · ' + fmtRs(t.amount) + ' · ' + fmtDate(t.day) }));
  const open = Array.from(S.batches.values()).filter(b => !b.settled && b.ch !== 'RA' && b.gross - b.clawback > 0).sort((a, b) => a.day - b.day);
  const today = clockFor(book).day;
  const repeatable = S.raw.filter(r => !r.redelivery && r.payload.event !== 'payment.reversed').slice().reverse().slice(0, 20)
    .map(r => ({ id: r.id, label: r.tid + ' · ' + CH[r.ch].name }));
  const claims = S.exceptions.filter(e => e.kind === 'settlement_short' && e.status !== 'resolved' && e.batch)
    .map(e => ({ batch: e.batch!, left: claimLeft(e), label: e.batch + ' · ' + fmtRs(claimLeft(e)) + ' still claimed' }));

  return (
    <div className="page">
      <PageHeader title={PAGE.simulator} icon="simulator" description="Create made-up payments and bank lines to see how each one is handled. They are written into this ledger for good." />
      {ok && <div className="banner" role="status"><Pill cls="good" icon="✓">Done</Pill><span>{ok}</span></div>}
      <Metrics>
        <Metric label="Date" icon="clock" tone="neutral" value={dayName(today) + ' ' + fmtDate(today)} note={book.clockOffset ? 'Simulated, ' + book.clockOffset + ' day' + (book.clockOffset === 1 ? '' : 's') + ' ahead' : 'Today'} />
        <Metric label="Borrowers with a loan" icon="users" value={withLoan.length} note={withLoan.length ? 'Can be sent a payment' : <Link href="/borrowers">Add a borrower and issue a loan first</Link>} />
        <Metric label="Unsettled batches" icon="bank" value={open.length} note="Waiting for the bank" />
        <Metric label="Open review items" icon="alert" tone={S.exceptions.some(e => e.status === 'open') ? 'warn' : 'good'} value={S.exceptions.filter(e => e.status === 'open').length} note={<Link href="/console?tab=queue">Open the Review Queue</Link>} />
      </Metrics>

      <section className="panel">
        <h2>Sandbox scenario</h2>
        <p className="muted">Adds four sandbox borrowers and one of every payment situation to this book, then checks each one.</p>
        <SandboxForm />
      </section>

      <div className="p-grid">
        <section className="panel">
          <h2>Send a payment</h2>
          <SendForm borrowers={withLoan} />
        </section>
        <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
          <section className="panel">
            <h2>Reverse a payment</h2>
            <ReverseForm payments={reversible} />
          </section>
          <section className="panel">
            <h2>Other events</h2>
            <div className="form">
              <RepeatForm options={repeatable} />
              <BrokenForm />
              <DepositForm />
              <ClaimPaidForm claims={claims} />
            </div>
          </section>
          <section className="panel">
            <h2>Move the date forward</h2>
            <AdvanceForm />
          </section>
        </div>
      </div>

      <section className="panel">
        <h2>Settle a batch</h2>
        {open.length ? (
          <div className="tbl-wrap">
            <table>
              <thead><tr><th>Batch</th><th>Channel</th><th className="n">Payments</th><th className="n">Gross</th><th className="n">Expected</th><th>Status</th><th>Shortfall (Rs)</th></tr></thead>
              <tbody>
                {open.map(b => {
                  const fee = Math.round((b.gross * CH[b.ch].bps) / 10000), exp = b.gross - fee - b.clawback;
                  return (
                    <tr key={b.id}>
                      <td className="mono nw">{b.id}</td><td className="nw">{CH[b.ch].name}</td><td className="n">{b.txns.length}</td>
                      <td className="n">{fmtRs(b.gross)}</td><td className="n">{fmtRs(exp)}</td>
                      <td>{b.late ? <Pill cls="crit" icon="!">Overdue</Pill> : <Pill cls="info" icon="→">Due {fmtDate(b.day + 1)}</Pill>}</td>
                      <td><SettleForm batch={b.id} expected={fmtRs(exp)} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No batch is waiting.</p>}
      </section>
    </div>
  );
}
