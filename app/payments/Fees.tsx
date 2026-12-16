import Link from 'next/link';
import ActionForm from '@/components/ActionForm';
import { assessLateFees } from '@/app/loans/actions';
import type { Loaded } from '@/lib/db/store';
import { fmtDate, fmtRs } from '@/lib/engine/util';
import { lateFeeHistory, lateFeeProposals, type LateFeeSettings } from '@/lib/loans/late-fees';
import { unpaidOf } from '@/lib/loans/schedule';

export default function Fees({ L, settings }: { L: Loaded; settings: LateFeeSettings }) {
  const { S } = L;
  const proposals = lateFeeProposals(S, settings);
  const history = lateFeeHistory(S);
  const outstanding = S.insts.reduce((t, i) => t + unpaidOf(i).lateFee, 0);
  const waived = S.servicing.filter(e => e.op === 'waive' && e.target === 'late_fee').reduce((t, e) => t + e.amount, 0);
  const withPolicy = S.loans.filter(l => l.terms?.lateFee).length;
  return (
    <>
      <section className="panel">
        <h2>Late-fee controls</h2>
        <p className={'notice' + (settings.enabled ? '' : ' error')}>
          {settings.enabled
            ? 'Late fees are on, under policy ' + settings.reference + ', with a lifetime ceiling of ' + fmtRs(settings.cap) + ' per loan.'
            : 'Late fees are off. Turn them on only once a lawful, approved policy exists, by setting LATE_FEES_ENABLED=true, LATE_FEE_POLICY_REFERENCE and LATE_FEE_MAX_RUPEES.'}
        </p>
        <p className="muted small">This switch is an operating control, not legal advice that a fee is permitted. {withPolicy} loan{withPolicy === 1 ? ' carries' : 's carry'} a late-fee policy agreed at issue. {fmtRs(outstanding)} of late fees is unpaid and {fmtRs(waived)} has been waived.</p>
      </section>

      <section className="panel">
        <h2>Fees due for review</h2>
        <p className="muted small">Installments past their grace period, priced by the loan’s own policy, at most one fee for each. Nothing is charged until you record it.</p>
        <ActionForm action={assessLateFees} submit="Record ticked fees" disabled={!proposals.length}>
          {!proposals.length ? <div className="empty-state">{settings.enabled ? 'No installment currently qualifies for a fee.' : 'No proposals while late fees are off.'}</div> : <>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Charge</th><th>Borrower</th><th>Installment</th><th>Days late</th><th className="n">Unpaid</th><th className="n">Fee</th></tr></thead>
                <tbody>
                  {proposals.map(p => (
                    <tr key={p.bid + p.no}>
                      <td><input type="checkbox" name="fee" value={p.bid + ':' + p.no} aria-label={'Charge ' + p.name + ' installment ' + p.no} style={{ width: 20, minHeight: 20 }} /></td>
                      <td><Link href={'/loans/' + p.bid}>{p.name}</Link></td><td>#{p.no} · {fmtDate(p.due, 'en', true)}</td><td>{p.daysLate}</td><td className="n">{fmtRs(p.overdue)}</td><td className="n"><b>{fmtRs(p.amount)}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <label>Policy basis for these fees<input name="note" minLength={5} maxLength={200} required defaultValue={'Late fee under policy ' + settings.reference} /></label>
          </>}
        </ActionForm>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Late fees charged</h2>{history.length > 0 && <a className="btn ghost sm" href="/api/exports/late-fees" download>Export CSV</a>}</div>
        {!history.length ? <div className="empty-state">No late fee has been charged.</div> : (
          <div className="table-scroll">
            <table>
              <caption>To forgive a fee, open the account and choose Waive charges, then Late fees only.</caption>
              <thead><tr><th>Date</th><th>Borrower</th><th>Installment</th><th className="n">Fee</th><th>Recorded by</th><th>Policy basis</th></tr></thead>
              <tbody>{history.map(f => <tr key={f.entry}><td>{fmtDate(f.day, 'en', true)}</td><td><Link href={'/loans/' + f.bid}>{S.bById.get(f.bid)?.name ?? f.bid}</Link></td><td>{f.no ? '#' + f.no : '—'}</td><td className="n">{fmtRs(f.amount)}</td><td>{f.by}</td><td>{f.note ?? '—'}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
