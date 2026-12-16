import Link from 'next/link';
import { Pill } from '@/components/ui';
import type { Loaded } from '@/lib/db/store';
import { CH } from '@/lib/engine/data';
import type { Ch } from '@/lib/engine/types';
import { fmtDate, fmtRs, iso } from '@/lib/engine/util';
import { txState } from '@/lib/engine/views';
import type { Aging } from '@/lib/payments/collections';
import { filterPayments, paginate, readFilter, STATE_LABEL } from '@/lib/payments/history';
import type { SP } from './page';

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);

export default function History({ L, bid, sp, aging }: { L: Loaded; bid: string | null; sp: SP; aging: Aging }) {
  const { S } = L;
  const staff = !bid;
  const filter = readFilter(k => one(sp[k]), bid);
  const found = filterPayments(S, filter);
  const page = paginate(found, Number(one(sp.page)), 25);
  const keep: Record<string, string> = {};
  for (const k of ['q', 'status', 'ch', 'from', 'to']) { const v = one(sp[k]); if (v) keep[k] = v; }
  const query = new URLSearchParams(keep).toString();
  const filtered = !!query;
  const pageHref = (n: number) => '/payments?' + new URLSearchParams({ tab: 'history', ...keep, page: String(n) }).toString();
  const mine = bid ? aging.accounts[0] : undefined;

  return (
    <>
      {mine && <p className="notice error">{fmtRs(mine.overdue)} is overdue, the oldest by {mine.daysLate} day{mine.daysLate === 1 ? '' : 's'}. If you have already paid, <Link href={'/borrower/' + bid + '?tab=help'}>report the payment</Link>.</p>}
      <section className="panel">
        <div className="panel-head">
          <h2>Payment history</h2>
          <a className="btn ghost sm" href={'/api/exports/payments' + (query ? '?' + query : '')}>Export {filtered ? 'these' : 'all'} as CSV</a>
        </div>
        <form className="payment-filters" action="/payments" method="get">
          <input type="hidden" name="tab" value="history" />
          <label className="grow">Search<input name="q" defaultValue={filter.q} placeholder={staff ? 'Transaction ID or borrower' : 'Transaction ID'} /></label>
          <label>Status<select name="status" defaultValue={filter.status}><option value="">All statuses</option>{Object.entries(STATE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>Channel<select name="ch" defaultValue={filter.ch}><option value="">All channels</option>{(Object.keys(CH) as Ch[]).map(c => <option key={c} value={c}>{CH[c].name}</option>)}</select></label>
          <label>From<input type="date" name="from" defaultValue={one(sp.from) ?? ''} max={iso(S.today)} /></label>
          <label>To<input type="date" name="to" defaultValue={one(sp.to) ?? ''} max={iso(S.today)} /></label>
          <button className="btn">Filter</button>
          {filtered && <Link className="btn ghost" href="/payments?tab=history">Clear</Link>}
        </form>
        {!found.length ? (
          <div className="empty-state">{filtered ? 'No payments match these filters.' : 'Payments will appear here when they arrive through intake.'}</div>
        ) : (
          <div className="table-scroll">
            <table className="stack">
              <caption>{page.total} payment record{page.total === 1 ? '' : 's'}</caption>
              <thead><tr><th>Date / reference</th>{staff && <th>Borrower</th>}<th className="n">Amount</th><th>Channel</th><th>Status</th><th>Receipt</th></tr></thead>
              <tbody>
                {page.rows.map(t => {
                  const state = txState(t);
                  return (
                    <tr key={t.tid}>
                      <td className="s-date">{fmtDate(t.day, 'en', true)}<br /><span className="mono">{t.tid}</span></td>
                      {staff && <td className="s-who">{t.borrowerId && S.bById.has(t.borrowerId) ? S.bById.get(t.borrowerId)!.name : <span className="muted">Awaiting match</span>}</td>}
                      <td className="n s-amt">{fmtRs(t.amount)}</td>
                      <td className="s-ch">{CH[t.ch].name}</td>
                      <td className="s-state"><Pill cls={t.state === 'applied' ? 'good' : state.cls} icon={state.icon}>{STATE_LABEL[t.state ?? ''] ?? state.label}</Pill><br /><span className="muted small">{t.settled ? 'Bank settled' : 'Not bank settled'}</span></td>
                      <td className="s-doc">{t.state === 'applied' && t.borrowerId ? <a href={'/api/statements/' + t.borrowerId + '?receipt=' + encodeURIComponent(t.tid)}>PDF receipt</a> : <span className="muted">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {page.pages > 1 && (
          <nav className="pager" aria-label="Pages">
            {page.page > 1 ? <Link className="btn ghost sm" href={pageHref(page.page - 1)} scroll={false}>← Newer</Link> : <span />}
            <span className="muted small">Page {page.page} of {page.pages}</span>
            {page.page < page.pages ? <Link className="btn ghost sm" href={pageHref(page.page + 1)} scroll={false}>Older →</Link> : <span />}
          </nav>
        )}
      </section>

      <section className="panel">
        <h2>Account statements</h2>
        {bid ? (
          <form className="payment-filters" action={'/api/statements/' + bid} method="get">
            <label>From<input type="date" name="from" max={iso(S.today)} defaultValue={iso(S.loanByBid.get(bid)?.start ?? S.today)} /></label>
            <label>To<input type="date" name="to" max={iso(S.today)} defaultValue={iso(S.today)} /></label>
            <button className="btn" name="format" value="pdf">Download statement PDF</button>
            <button className="btn ghost" name="format" value="statement-csv">Statement CSV</button>
          </form>
        ) : !S.borrowers.length ? <p className="muted">No accounts yet.</p> : (
          <details className="drawer">
            <summary>Download a statement for any of {S.borrowers.length} accounts</summary>
            {S.borrowers.map(b => (
              <div className="product-row" key={b.id}>
                <span><b>{b.name}</b> <span className="muted mono">{b.id}</span></span>
                <span className="row-actions"><a href={'/api/statements/' + b.id}>PDF</a><a href={'/api/statements/' + b.id + '?format=statement-csv'}>CSV</a>{S.loanByBid.has(b.id) && <Link href={'/loans/' + b.id}>Choose dates</Link>}</span>
              </div>
            ))}
          </details>
        )}
      </section>
    </>
  );
}
