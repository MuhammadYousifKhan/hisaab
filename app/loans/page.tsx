import Link from 'next/link';
import Metric, { Metrics } from '@/components/Metric';
import PageHeader from '@/components/PageHeader';
import Icon from '@/components/shell/Icon';
import Calculator from '@/components/loans/Calculator';
import ProductForm from '@/components/loans/ProductForm';
import CountUp from '@/components/motion/CountUp';
import { Pill } from '@/components/ui';
import { requireOps } from '@/lib/auth/viewer';
import { loadState } from '@/lib/db/store';
import { fmtDate, fmtRs } from '@/lib/engine/util';
import { borrowerSummary } from '@/lib/engine/views';
import { nominalRates } from '@/lib/loans/calculate';
import { describeLateFee, type Product } from '@/lib/loans/product-rules';
import { listProducts } from '@/lib/loans/products';
import { LOAN_TABS, PAGE } from '@/lib/ui/pages';
import { toggleProduct } from './actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: PAGE.loans };

type Tab = keyof typeof LOAN_TABS;

export default async function LoansPage({ searchParams }: { searchParams: Promise<{ tab?: string; show?: string }> }) {
  await requireOps('/loans');
  const sp = await searchParams;
  const tab: Tab = (Object.keys(LOAN_TABS) as Tab[]).find(k => k === sp.tab) ?? 'portfolio';
  const { S, conn } = await loadState();
  const products = await listProducts(conn);
  const active = products.filter(p => p.active);
  const accounts = S.loans.map(l => ({ loan: l, s: borrowerSummary(S, l.bid) }));
  const overdue = accounts.reduce((t, a) => t + a.s.overdue.reduce((x, i) => x + i.amount - i.paid, 0), 0);
  const behind = accounts.filter(a => a.s.overdue.length).length;
  const show = sp.show === 'behind' || sp.show === 'closed' ? sp.show : 'all';
  const shown = accounts.filter(a => show === 'all' || (show === 'behind' ? a.s.overdue.length > 0 : a.s.owed <= 0));
  const inUse = (p: Product) => S.loans.filter(l => l.terms?.productId === p.id).length;

  return (
    <div className="page workspace">
      <PageHeader title={PAGE.loans} icon="loans" description="Set terms, preview repayments and manage every loan account."
        actions={<><Link className="btn ghost" href="/calculator"><Icon name="calculator" size={18} />{PAGE.calculator}</Link><Link className="btn" href="/loans?tab=issue"><Icon name="plus" size={18} />Issue a loan</Link></>} />
      <Metrics>
        <Metric label="Loan accounts" icon="loans" value={<CountUp value={S.loans.length} />} note={accounts.filter(a => a.s.owed <= 0).length + ' paid off'} />
        <Metric label="Outstanding balance" icon="wallet" tone="neutral" value={<CountUp value={S.ledger.balance('1200')} format="money" />} note="Including agreed charges" />
        <Metric label="Overdue" icon="clock" tone={overdue ? 'crit' : 'good'} value={<CountUp value={overdue} format="money" />} note={behind + ' account' + (behind === 1 ? '' : 's') + ' behind'} />
        <Metric label="Products on offer" icon="settings" tone="neutral" value={<CountUp value={active.length} />} note={products.length - active.length + ' archived'} />
      </Metrics>
      <nav className="seg" aria-label="Loan sections">
        {(Object.entries(LOAN_TABS) as [Tab, string][]).map(([k, label]) => <Link key={k} href={'/loans?tab=' + k} aria-current={tab === k ? 'page' : undefined} scroll={false}>{label}</Link>)}
      </nav>

      {tab === 'issue' && (
        <section className="panel">
          <Calculator key={active.map(p => p.id).join(',')} today={S.today} products={active} borrowers={S.borrowers.filter(b => !b.loanId).map(b => ({ id: b.id, name: b.name }))} canIssue />
        </section>
      )}

      {tab === 'products' && (
        <div className="workspace-split">
          <section className="panel"><ProductForm /></section>
          <section className="panel">
            <h2>Loan products</h2>
            <p className="muted small">Saving an edit creates a new version and archives the old one. Issued loans never change.</p>
            {!products.length && <div className="empty-state">Your product library starts here. Create terms once, then reuse them for each borrower.</div>}
            <div className="stagger">
              {products.map(p => {
                const r = nominalRates(p.terms.annualBps), c = p.config;
                return (
                  <article className="product-row" key={p.id}>
                    <div>
                      <h3>{p.name} <span className="tag">v{p.version}</span> {!p.active && <Pill cls="neutral" icon="–">Archived</Pill>}</h3>
                      <p><b>{r.annual.toFixed(2)}% a year</b> · {r.monthly.toFixed(3)}% a month · {r.weekly.toFixed(3)}% a week</p>
                      <p>{p.terms.method === 'flat' ? 'Flat' : 'Declining balance'}, {p.terms.frequency} · {fmtRs(c.minPrincipal)} to {fmtRs(c.maxPrincipal)} · {c.minN}–{c.maxN} installments</p>
                      <p>Charge {c.feeBps / 100}% · {describeLateFee(c.lateFee)} · {c.rebate ? 'rebate on early payment' : 'no early rebate'} · {inUse(p)} loan{inUse(p) === 1 ? '' : 's'}</p>
                      {c.description && <p>{c.description}</p>}
                      {p.active && <details><summary>Edit terms</summary><ProductForm product={p} /></details>}
                    </div>
                    <form action={toggleProduct}>
                      <input type="hidden" name="id" value={p.id} />
                      <input type="hidden" name="active" value={p.active ? 'false' : 'true'} />
                      <button className="btn ghost sm">{p.active ? 'Archive' : 'Restore'}</button>
                    </form>
                  </article>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {tab === 'portfolio' && (
        <section className="panel">
          <div className="panel-head">
            <h2>All loan accounts</h2>
            <nav className="seg" aria-label="Filter accounts">
              {([['all', 'All'], ['behind', 'Behind'], ['closed', 'Paid off']] as const).map(([k, l]) => <Link key={k} href={'/loans?show=' + k} aria-current={show === k ? 'page' : undefined} scroll={false}>{l}</Link>)}
            </nav>
          </div>
          {!shown.length && <div className="empty-state">{S.loans.length ? 'No accounts match this filter.' : <>No loans yet. Add a borrower or approve an application, then <Link href="/loans?tab=issue">issue their loan</Link>.</>}</div>}
          <div className="cards-grid stagger">
            {shown.map(({ loan, s }) => {
              const pct = loan.total > 0 ? Math.round((s.paid / loan.total) * 100) : 0;
              const late = s.overdue.reduce((x, i) => x + i.amount - i.paid, 0);
              return (
                <article className="account-card" key={loan.id}>
                  <header>
                    <div><h3>{s.b.name}</h3><p className="muted small">{loan.id} · {loan.terms ? loan.terms.productName ?? (nominalRates(loan.terms.annualBps).annual + '% ' + loan.terms.method) : 'Service-charge loan'}</p></div>
                    {s.owed <= 0 ? <Pill cls="good" icon="✓">Paid off</Pill> : late ? <Pill cls="crit" icon="!">Behind</Pill> : <Pill cls="info" icon="→">On track</Pill>}
                  </header>
                  <div className="progress" role="img" aria-label={pct + '% repaid'}><span className="bar-fill" style={{ width: pct + '%' }} /></div>
                  <dl>
                    <dt>Lent</dt><dd>{fmtRs(loan.principal)}</dd>
                    <dt>Still owed</dt><dd>{fmtRs(s.owed)}</dd>
                    {late > 0 && <><dt>Overdue</dt><dd className="overdue-value">{fmtRs(late)}</dd></>}
                    <dt>Next due</dt><dd>{s.next ? fmtDate(s.next.due, 'en', true) : '—'}</dd>
                    {loan.restructures > 0 && <><dt>Restructured</dt><dd>{loan.restructures}×</dd></>}
                  </dl>
                  <Link className="btn ghost sm" href={'/loans/' + loan.bid}>Open account</Link>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
