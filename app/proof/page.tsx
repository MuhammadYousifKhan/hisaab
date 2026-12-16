import type { Metadata } from 'next';
import Link from 'next/link';
import PageHeader from '@/components/PageHeader';
import ProofButtons from '@/components/ProofButtons';
import { Pill } from '@/components/ui';
import { requireOps, loadView } from '@/lib/auth/viewer';
import { dbChecks } from '@/lib/db/store';
import { fmtRs, runChecks, stateCoverage, traceChecks, trialBalance } from '@/lib/engine';
import { STATE_SVG } from '@/lib/content/stateSvg';
import { PAGE } from '@/lib/ui/pages';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: PAGE.audit };

function Check({ c }: { c: { title: string; detail: string; pass: boolean; value: string } }) {
  return (
    <div className="check">
      <Pill cls={c.pass ? 'good' : 'crit'} icon={c.pass ? '✓' : '✕'}>{c.pass ? 'Pass' : 'Fail'}</Pill>
      <div><b>{c.title}</b><p>{c.detail}</p></div>
      <span className="v">{c.value}</span>
    </div>
  );
}

export default async function ProofPage() {
  const session = await requireOps('/proof');
  const L = await loadView(session);
  const { S } = L;
  const staff = session?.role === 'ops';
  const ledger = runChecks(S);
  const trace = traceChecks(S);
  const db = await dbChecks(L);
  const states = stateCoverage(S);
  const all = [...ledger, ...trace, ...db];
  const pass = all.filter(c => c.pass).length;
  const seen = states.filter(r => r.count > 0);
  const mishandled = states.filter(r => r.bad > 0);
  const tb = trialBalance(S);
  const dr = tb.reduce((s, a) => s + Math.max(0, a.bal), 0), cr = tb.reduce((s, a) => s + Math.max(0, -a.bal), 0);
  return (
    <div className="page">
      <PageHeader title={PAGE.audit} icon="audit" description="Whether the books balance and every rupee can be traced. Recomputed on every visit from everything stored." />
      <section className="panel proof-head">
        <div>
          <h2>{pass} of {all.length} checks pass</h2>
          <p className="muted">
            {seen.length} of {states.length} exceptional payment states seen in this book, {mishandled.length ? <b className="err">{mishandled.length} mishandled</b> : 'every one handled as designed'}.
          </p>
          {S.ledger.entries.length === 0 && <p className="err">Nothing has been recorded yet, so these checks have nothing to test. Staff can load sandbox transactions from the Simulator.</p>}
        </div>
        <ProofButtons />
      </section>

      {([['Ledger consistency', ledger], ['Traceability', trace], ['Database', db]] as const).map(([title, checks]) => (
        <section key={title}>
          <h2 className="section-title">{title}</h2>
          <div className="checks" style={{ marginTop: 0 }}>{checks.map(c => <Check key={c.title} c={c} />)}</div>
        </section>
      ))}

      <section className="panel">
        <h2>Exceptional payment states</h2>
        <p className="muted small" style={{ marginBottom: 10 }}>Each state is checked against the ledger: what should have been posted was, and nothing else.</p>
        <div className="tbl-wrap">
          <table>
            <thead><tr><th>State</th><th>What Hisaab does</th><th className="n">In this book</th><th>Handled</th>{staff && <th>Example</th>}</tr></thead>
            <tbody>
              {states.map(r => (
                <tr key={r.key}>
                  <td className="nw"><b>{r.label}</b></td>
                  <td style={{ minWidth: 260 }}>{r.handling}</td>
                  <td className="n">{r.count}</td>
                  <td className="nw">{!r.count ? <Pill cls="neutral" icon="·">Not seen yet</Pill> : r.bad ? <Pill cls="crit" icon="✕">{r.bad} wrong</Pill> : <Pill cls="good" icon="✓">As designed</Pill>}</td>
                  {staff && <td className="nw mono">{r.tid ? <Link href={'/console?tab=pay&open=' + encodeURIComponent(r.tid)}>{r.tid}</Link> : r.example ?? ''}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <h2>Payment states</h2>
        <div dangerouslySetInnerHTML={{ __html: STATE_SVG }} />
      </section>
      <section className="panel">
        <h2>Trial balance</h2>
        <div className="tbl-wrap">
          <table>
            <thead><tr><th>Account</th><th>Type</th><th className="n">Debit</th><th className="n">Credit</th></tr></thead>
            <tbody>
              {tb.map(a => <tr key={a.code}><td><span className="mono">{a.code}</span> {a.name}</td><td className="muted">{a.type}</td><td className="n">{a.bal > 0 ? fmtRs(a.bal) : ''}</td><td className="n">{a.bal < 0 ? fmtRs(-a.bal) : ''}</td></tr>)}
              <tr><td><b>Total</b></td><td /><td className="n"><b>{fmtRs(dr)}</b></td><td className="n"><b>{fmtRs(cr)}</b></td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
