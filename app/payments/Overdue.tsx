import Link from 'next/link';
import ActionForm from '@/components/ActionForm';
import { Pill } from '@/components/ui';
import type { Loaded } from '@/lib/db/store';
import { fmtDate, fmtRs, iso, maskPhone, pktAt } from '@/lib/engine/util';
import { BUCKETS, type Aging } from '@/lib/payments/collections';
import { listCollectionNotes, OUTCOMES } from '@/lib/payments/collection-notes';
import { logCollection } from './actions';

const writtenOn = (at: Date) => fmtDate(pktAt(at.getTime()).day, 'en', true);

export default async function Overdue({ L, aging }: { L: Loaded; aging: Aging }) {
  const { S } = L;
  const notes = await listCollectionNotes(L.conn, L.book.id);
  const most = Math.max(1, ...aging.buckets.map(b => b.amount));
  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div><h2>How old the overdue money is</h2><p className="muted small">Each unpaid installment is placed by the days since it fell due. {aging.paidLate} installment{aging.paidLate === 1 ? ' has' : 's have'} been paid late and cleared.</p></div>
          <a className="btn ghost sm" href="/api/exports/overdue" download>Export CSV</a>
        </div>
        <div className="aging">
          {aging.buckets.map(b => (
            <div className="aging-row" key={b.key}>
              <span>{b.label}<small>{b.installments} installment{b.installments === 1 ? '' : 's'}</small></span>
              <div className="aging-track" aria-hidden="true">{b.amount > 0 && <span className="bar-fill" style={{ width: Math.max(1.5, (b.amount / most) * 100) + '%' }} />}</div>
              <b>{fmtRs(b.amount)}</b>
            </div>
          ))}
        </div>
      </section>

      <section className="panel">
        <h2>Accounts to follow up</h2>
        {!aging.accounts.length && <div className="empty-state">Nothing is overdue. Installments appear here the day after they fall due.</div>}
        <div className="stagger">
          {aging.accounts.map(a => {
            const mine = notes.filter(n => n.bid === a.bid);
            const latest = mine[0];
            return (
              <article className="product-row" key={a.bid} style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 260px' }}>
                  <h3>{a.name} <span className="muted mono">{a.bid}</span></h3>
                  <p>{a.installments} installment{a.installments === 1 ? '' : 's'} · oldest {a.daysLate} day{a.daysLate === 1 ? '' : 's'} late · last payment {a.lastPaymentDay === null ? 'never' : fmtDate(a.lastPaymentDay, 'en', true)}</p>
                  {latest && <p>Last note {writtenOn(latest.at)}: {OUTCOMES[latest.outcome]} — {latest.note}{latest.promisedDay !== null && ' (promised ' + fmtDate(latest.promisedDay, 'en', true) + (latest.promisedDay < S.today ? ', date passed' : '') + ')'}</p>}
                </div>
                <div className="row-actions">
                  <b className="overdue-value">{fmtRs(a.overdue)}</b>
                  <Pill cls={a.inGrace ? 'warn' : 'crit'} icon="!">{a.inGrace ? 'In grace' : BUCKETS.find(b => b.key === a.bucket)!.label}</Pill>
                  <Link className="btn ghost sm" href={'/loans/' + a.bid}>Open account</Link>
                </div>
                <details className="drawer" style={{ flexBasis: '100%' }}>
                  <summary>Follow up{mine.length ? ' · ' + mine.length + ' note' + (mine.length === 1 ? '' : 's') : ''}</summary>
                  <p className="small">Call <a href={'tel:+92' + a.phone.replace(/^0/, '')} className="mono">{a.phone}</a> <span className="muted">({maskPhone(a.phone)})</span> · total still owed {fmtRs(a.outstanding)}</p>
                  <ActionForm action={logCollection} submit="Add note">
                    <input type="hidden" name="bid" value={a.bid} />
                    <div className="form-grid">
                      <label>What happened<select name="outcome">{Object.entries(OUTCOMES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
                      <label>Promised payment day (if promised)<input type="date" name="promised" min={iso(S.today)} /></label>
                    </div>
                    <label>Note<input name="note" minLength={3} maxLength={200} required placeholder="What was said or agreed" /></label>
                  </ActionForm>
                  {mine.length > 0 && <ol className="timeline mt">{mine.slice(0, 8).map((n, k) => <li key={k}><span className="when">{writtenOn(n.at)} · {n.by}</span><p><b>{OUTCOMES[n.outcome]}</b>: {n.note}</p></li>)}</ol>}
                </details>
              </article>
            );
          })}
        </div>
      </section>
    </>
  );
}
