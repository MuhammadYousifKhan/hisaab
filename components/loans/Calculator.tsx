'use client';
// The repayment calculator: a public planning tool, and, for staff, the step before issuing a loan on a product.
import Link from 'next/link';
import { useActionState, useState } from 'react';
import { originate } from '@/app/loans/actions';
import { Feedback, type Outcome } from '@/components/ActionForm';
import ScheduleChart, { CostSplit } from '@/components/charts/ScheduleChart';
import { dayFromIso, fmtDate, fmtRs, iso } from '@/lib/engine/util';
import { calculateLoan, effectiveCost, nominalRates, type Terms } from '@/lib/loans/calculate';
import { checkAgainstProduct, describeLateFee, productFee, termsFrom, type Product } from '@/lib/loans/product-rules';

type Quote = ReturnType<typeof calculateLoan> | null;
const quoteFor = (principal: string, fee: string, n: string, date: string, terms: Terms): Quote => {
  try {
    if (!principal || !n || !date || fee === '') return null;
    return calculateLoan({ ...terms, principal: Math.round(Number(principal) * 100), fee: Math.round(Number(fee) * 100), n: Number(n), firstDue: dayFromIso(date) ?? NaN });
  } catch {
    return null; // The guidance beside the fields says what is needed.
  }
};
const yearly = (principal: string, q: NonNullable<Quote>, frequency: Terms['frequency']) => effectiveCost(Math.round(Number(principal) * 100), q.rows.map(r => r.amount), frequency);

export function RateStrip({ annualBps }: { annualBps: number }) {
  const r = nominalRates(annualBps);
  return (
    <div className="rate-strip">
      <span>Annual<b>{r.annual.toFixed(2)}%</b></span>
      <span>Monthly<b>{r.monthly.toFixed(3)}%</b></span>
      <span>Weekly<b>{r.weekly.toFixed(3)}%</b></span>
    </div>
  );
}

export default function Calculator({ today, products = [], borrowers = [], canIssue = false }: { today: number; products?: Product[]; borrowers?: { id: string; name: string }[]; canIssue?: boolean }) {
  const [result, action, pending] = useActionState(originate, {} as Outcome);
  const first = canIssue ? products[0] : undefined;
  const [productId, setProductId] = useState(first?.id ?? 0);
  const [principal, setPrincipal] = useState('25000');
  /** Empty until someone types one: the product's own charge applies until then. */
  const [typedFee, setTypedFee] = useState<string | null>(null);
  const [n, setN] = useState('12');
  const [rate, setRate] = useState('24');
  const [method, setMethod] = useState<Terms['method']>('declining');
  const [frequency, setFrequency] = useState<Terms['frequency']>('weekly');
  const [date, setDate] = useState(iso(today + 7));
  const [review, setReview] = useState(false);

  const product = products.find(p => p.id === productId);
  const productCharge = product ? String(productFee(product.config, Math.round(Number(principal) * 100) || 0) / 100) : '0';
  const fee = typedFee ?? productCharge;
  const terms: Terms = canIssue && product ? product.terms : { annualBps: Math.round(Number(rate) * 100), method, frequency };
  const quote = (canIssue && !product) || (!canIssue && rate === '') ? null : quoteFor(principal, fee, n, date, terms);
  const refused = canIssue && product && quote ? checkAgainstProduct(product, { principal: Math.round(Number(principal) * 100), fee: Math.round(Number(fee) * 100), n: Number(n) }) : null;
  const cost = quote ? yearly(principal, quote, terms.frequency) : null;
  const other = !canIssue && quote ? quoteFor(principal, fee, n, date, { ...terms, method: terms.method === 'flat' ? 'declining' : 'flat' }) : null;
  const flat = terms.method === 'flat' ? quote : other, declining = terms.method === 'flat' ? other : quote;

  /** On the public calculator a product only fills in the fields; they stay editable. */
  const startFrom = (id: number) => {
    setProductId(id);
    const p = products.find(x => x.id === id);
    if (!p || canIssue) return;
    setRate(String(p.terms.annualBps / 100));
    setMethod(p.terms.method);
    setFrequency(p.terms.frequency);
    setTypedFee(null);
  };
  const unlink = () => { if (!canIssue) setProductId(0); };

  if (canIssue && !products.length) {
    return <div className="empty-state"><h2>Create a loan product first</h2><p>A loan with interest is issued on a saved product, so every borrower on it gets the same terms.</p><Link className="btn" href="/loans?tab=products">Create a product</Link></div>;
  }

  return (
    <div className="calculator">
      <form action={canIssue ? action : undefined} onSubmit={canIssue ? undefined : e => e.preventDefault()}
        onChange={e => { if (!(e.target instanceof HTMLInputElement && e.target.type === 'checkbox')) setReview(false); }} className="loan-form">
        <div>
          <h2>{canIssue ? 'Issue a loan' : 'Your figures'}</h2>
          {canIssue && <p className="muted">Check each installment and the full cost with the borrower before confirming.</p>}
        </div>
        {canIssue && (
          <div className="form-grid">
            <label>Borrower<select aria-label="Borrower" name="bid" required defaultValue=""><option value="" disabled>Select a borrower</option>{borrowers.map(b => <option key={b.id} value={b.id}>{b.name} · {b.id}</option>)}</select></label>
            <label>Loan product<select aria-label="Loan product" name="productId" value={productId} onChange={e => { setProductId(Number(e.target.value)); setTypedFee(null); }}>{products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          </div>
        )}
        {!canIssue && products.length > 0 && (
          <label>Start from one of our loan products<select value={productId} onChange={e => startFrom(Number(e.target.value))}><option value={0}>My own figures</option>{products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        )}
        <div className="form-grid">
          <label>Principal (Rs)<input name="principal" type="number" min="1000" max="1000000" step="0.01" value={principal} onChange={e => setPrincipal(e.target.value)} required /></label>
          <label>Service charge (Rs)<input name="fee" type="number" min="0" max="500000" step="0.01" value={fee} onChange={e => setTypedFee(e.target.value)} required /></label>
        </div>
        {!canIssue && (
          <div className="form-grid">
            <label>Annual interest (%)<input type="number" min="0" max="100" step="0.01" value={rate} onChange={e => { setRate(e.target.value); unlink(); }} /></label>
            <label>Calculation<select value={method} onChange={e => { setMethod(e.target.value as Terms['method']); unlink(); }}><option value="declining">Declining balance</option><option value="flat">Flat rate</option></select></label>
            <label>Frequency<select aria-label="Frequency" value={frequency} onChange={e => { setFrequency(e.target.value as Terms['frequency']); unlink(); }}><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
          </div>
        )}
        <div className="form-grid">
          <label>Number of installments<input name="n" type="number" min="1" max="104" value={n} onChange={e => setN(e.target.value)} required /></label>
          <label>First due date<input name="firstDue" type="date" value={date} min={iso(today + 1)} onChange={e => setDate(e.target.value)} required /></label>
        </div>
        {canIssue && product && <p className="muted small">{product.terms.method === 'flat' ? 'Flat rate' : 'Declining balance'} · {product.terms.frequency} · {describeLateFee(termsFrom(product).lateFee).toLowerCase()} · {product.config.rebate ? 'unearned interest comes off if paid early' : 'no interest rebate for paying early'}.</p>}
        <RateStrip annualBps={terms.annualBps} />
        <p className="muted small">Nominal rates: annual ÷ 12 or ÷ 52, not APR. {terms.method === 'flat' ? 'Flat interest is charged on the original principal for the whole term.' : 'Declining-balance interest is charged on the principal still owed each period.'} The final installment absorbs rounding.</p>
        {!quote && <p role="status" className="notice">Enter valid amounts and 1–104 installments to see a schedule.</p>}
        {refused && <p role="status" className="notice error">{refused}</p>}
        <Feedback result={result} />
        {canIssue && (
          <>
            <label className="check-label"><input type="checkbox" name="confirm" checked={review} onChange={e => setReview(e.target.checked)} required /> I have reviewed the schedule and confirmed the terms with the borrower.</label>
            <button className="btn" disabled={pending || !quote || !!refused || !review || !borrowers.length}>{pending && <span className="spinner" aria-hidden="true" />}{pending ? 'Issuing loan…' : 'Confirm & issue loan'}</button>
            {!borrowers.length && <p className="muted small">Every borrower already has a loan. <Link href="/borrowers">Add a borrower or approve an application</Link>.</p>}
          </>
        )}
      </form>

      <div className="quote-panel" aria-live="polite">
        <span className="eyebrow">Your repayment plan</span>
        <h2>{quote ? fmtRs(quote.total) : '—'}</h2>
        <p>Total repayment</p>
        <div className="quote-breakdown">
          <div><span>First {terms.frequency} installment</span><strong>{quote ? fmtRs(quote.installment) : '—'}</strong></div>
          <div><span>Total interest</span><strong>{quote ? fmtRs(quote.interest) : '—'}</strong></div>
          <div><span>Yearly cost with charges</span><strong>{cost ? cost.nominal.toFixed(2) + '%' : '—'}</strong></div>
        </div>
        {quote && <CostSplit principal={Math.round(Number(principal) * 100)} interest={quote.interest} charges={Math.round(Number(fee) * 100)} />}
        <p className="small">The yearly cost spreads interest and charges over what you actually still hold, so flat and declining offers can be compared. Preview only: no money moves when you calculate.</p>
      </div>

      {quote && (
        <div className="calc-wide">
          {flat && declining && !canIssue && (
            <section className="preview" aria-label="Flat compared with declining balance">
              <h4>Same rate, two ways of charging it</h4>
              <div className="compare">
                <span /><span className="head">Declining</span><span className="head">Flat</span>
                <span>First installment</span><b>{fmtRs(declining.installment)}</b><b>{fmtRs(flat.installment)}</b>
                <span>Total interest</span><b>{fmtRs(declining.interest)}</b><b>{fmtRs(flat.interest)}</b>
                <span>Total repayment</span><b>{fmtRs(declining.total)}</b><b>{fmtRs(flat.total)}</b>
                <span>Yearly cost</span><b>{yearly(principal, declining, terms.frequency).nominal.toFixed(2)}%</b><b>{yearly(principal, flat, terms.frequency).nominal.toFixed(2)}%</b>
              </div>
              {flat.interest > declining.interest && <p className="small">At the same quoted rate, flat charging costs {fmtRs(flat.interest - declining.interest)} more.</p>}
            </section>
          )}
          <ScheduleChart rows={quote.rows.map(r => ({ no: r.no, due: r.due, principal: r.principal, interest: r.interest, charges: r.fee }))} />
          <details className="schedule-preview">
            <summary>View all {quote.rows.length} installments</summary>
            <div className="table-scroll">
              <table>
                <caption>Estimated repayment schedule in Pakistani rupees</caption>
                <thead><tr><th>Due</th><th>Principal</th><th>Interest</th><th>Fee</th><th>Payment</th><th>Principal left</th></tr></thead>
                <tbody>{quote.rows.map(r => <tr key={r.no}><td>{fmtDate(r.due, 'en', true)}</td><td>{fmtRs(r.principal)}</td><td>{fmtRs(r.interest)}</td><td>{fmtRs(r.fee)}</td><td><b>{fmtRs(r.amount)}</b></td><td>{fmtRs(r.balance)}</td></tr>)}</tbody>
              </table>
            </div>
          </details>
        </div>
      )}
    </div>
  );
}
