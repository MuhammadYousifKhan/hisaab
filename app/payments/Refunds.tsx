import { randomUUID } from 'node:crypto';
import ActionForm from '@/components/ActionForm';
import { Pill } from '@/components/ui';
import { service } from '@/app/loans/actions';
import type { Loaded } from '@/lib/db/store';
import { fmtDate, fmtRs } from '@/lib/engine/util';
import type { RefundStatus, RefundView } from '@/lib/payments/history';
import { cancelRefund, payRefund } from './actions';

const STATUS: Record<RefundStatus, [string, string, string]> = {
  due: ['warn', '↩', 'Awaiting payout'], paid: ['good', '✓', 'Paid out'], cancelled: ['neutral', '–', 'Cancelled'], void: ['neutral', '↺', 'No longer owed'],
};

export default function Refunds({ L, bid, refunds }: { L: Loaded; bid: string | null; refunds: RefundView[] }) {
  const { S } = L;
  const staff = !bid;
  const withCredit = S.borrowers.map(b => ({ b, credit: -S.ledger.balance('2000', b.id), owed: S.ledger.balance('1200', b.id) })).filter(x => x.credit > 0 && (!bid || x.b.id === bid));
  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div><h2>Refund management</h2><p className="muted small">A refund stays payable until its payout and reference are recorded. Cancelling one puts the money back where it came from.</p></div>
          {refunds.length > 0 && <a className="btn ghost sm" href="/api/exports/refunds" download>Export CSV</a>}
        </div>
        {!refunds.length && <div className="empty-state">No refunds to show.</div>}
        <div className="stagger">
          {refunds.map(r => {
            const [cls, icon, label] = STATUS[r.status];
            return (
              <article className="product-row" key={r.id} style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <div style={{ flex: '1 1 260px' }}>
                  <h3>{staff ? r.who : r.source}</h3>
                  <p>{staff ? r.source + ' · ' : ''}decided {fmtDate(r.day, 'en', true)}{staff && r.decidedBy ? ' by ' + r.decidedBy : ''}{r.status === 'due' && r.waitingDays > 0 ? ' · waiting ' + r.waitingDays + ' day' + (r.waitingDays === 1 ? '' : 's') : ''}</p>
                  {r.status === 'paid' && <p>Paid {r.paidDay === null ? '' : fmtDate(r.paidDay, 'en', true)}{r.reference ? ' · reference ' + r.reference : ''}</p>}
                  {staff && r.note && <p className="reason">“{r.note}”</p>}
                </div>
                <div className="row-actions">
                  <b>{fmtRs(r.amount)}</b>
                  <Pill cls={cls} icon={icon}>{label}</Pill>
                  {r.status === 'paid' && r.bid && <a href={'/api/statements/' + r.bid + '?voucher=' + encodeURIComponent(r.id)}>Voucher PDF</a>}
                </div>
                {staff && r.status === 'due' && (
                  <details className="drawer" style={{ flexBasis: '100%' }}>
                    <summary>Record the payout, or cancel</summary>
                    <div className="workspace-split">
                      <ActionForm action={payRefund} submit="Record as paid out">
                        <input type="hidden" name="exId" value={r.id} />
                        <p className="muted small">Pay {fmtRs(r.amount)} first, then record it here.</p>
                        <div className="form-grid">
                          <label>Paid by<select name="method"><option>Wallet</option><option>Bank</option><option>Cash</option></select></label>
                          <label>Payout reference<input name="ref" minLength={3} maxLength={50} required placeholder="Transfer ID or receipt no." /></label>
                        </div>
                      </ActionForm>
                      <ActionForm action={cancelRefund} submit="Cancel this refund" ghost>
                        <input type="hidden" name="exId" value={r.id} />
                        <label>Why is it being cancelled?<input name="note" minLength={5} maxLength={200} required /></label>
                      </ActionForm>
                    </div>
                  </details>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <section className="panel">
        <h2>{staff ? 'Unused borrower credit' : 'Your unused credit'}</h2>
        <p className="muted small">Money paid ahead is used on the next due date automatically. {staff ? 'It can also be refunded, for example after a loan is settled.' : 'Ask the lender if you would rather have it back.'}</p>
        {!withCredit.length && <div className="empty-state">{staff ? 'No account holds unused credit.' : 'You have no unused credit.'}</div>}
        {withCredit.map(({ b, credit, owed }) => (
          <article className="product-row" key={b.id} style={{ flexWrap: 'wrap' }}>
            <span style={{ flex: '1 1 220px' }}><b>{b.name}</b> <span className="muted">{owed > 0 ? '· still owes ' + fmtRs(owed) : '· nothing owed'}</span></span>
            <b>{fmtRs(credit)}</b>
            {staff && (
              <details className="drawer" style={{ flexBasis: '100%' }}>
                <summary>Refund some or all of it</summary>
                <ActionForm action={service} submit="Decide refund">
                  <input type="hidden" name="bid" value={b.id} />
                  <input type="hidden" name="operation" value="refund_credit" />
                  <input type="hidden" name="requestId" value={randomUUID()} />
                  <input type="hidden" name="expectedOwed" value={owed} />
                  <input type="hidden" name="expectedCredit" value={credit} />
                  <div className="form-grid">
                    <label>Amount (Rs)<input name="amount" type="number" min="0.01" max={credit / 100} step="0.01" defaultValue={credit / 100} required /></label>
                    <label>Reason<input name="note" minLength={5} maxLength={200} required placeholder="Borrower asked for it back" /></label>
                  </div>
                </ActionForm>
              </details>
            )}
          </article>
        ))}
      </section>
    </>
  );
}
