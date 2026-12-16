'use client';
// Create a loan product, or save a new version of one.
import { useActionState, useState } from 'react';
import { saveProduct } from '@/app/loans/actions';
import { Feedback, type Outcome } from '@/components/ActionForm';
import { nominalRates, toAnnualBps, type RateBasis } from '@/lib/loans/calculate';
import type { Product } from '@/lib/loans/product-rules';

export default function ProductForm({ product }: { product?: Product }) {
  const [result, action, pending] = useActionState(saveProduct, {} as Outcome);
  const c = product?.config;
  const [rate, setRate] = useState(String(product ? product.terms.annualBps / 100 : 24));
  const [basis, setBasis] = useState<RateBasis>('year');
  const [lateKind, setLateKind] = useState<'none' | 'flat' | 'percent'>(c?.lateFee?.kind ?? 'none');
  const annualBps = rate === '' ? NaN : toAnnualBps(Number(rate), basis);
  const r = nominalRates(annualBps);
  const key = product ? String(product.id) : 'new';

  return (
    // A fresh form after a new product saves; an edit keeps its values.
    <form action={action} className="loan-form" key={product ? key : result.ok ?? key}>
      {product && <input type="hidden" name="replaces" value={product.id} />}
      {!product && <div><h3>Create a loan product</h3><p className="muted small">Save reusable terms. Loans already issued keep the terms agreed at issue.</p></div>}
      <label>Product name<input name="name" required minLength={2} maxLength={60} defaultValue={product?.name} placeholder="Small business loan" /></label>
      <label>Description (optional)<input name="description" maxLength={200} defaultValue={c?.description} placeholder="Who it is for" /></label>

      <fieldset>
        <legend>Interest</legend>
        <div className="form-grid">
          <label>Interest rate (%)<input name="rate" type="number" min="0" max="100" step="0.001" value={rate} onChange={e => setRate(e.target.value)} required /></label>
          <label>Rate is quoted<select name="basis" value={basis} onChange={e => setBasis(e.target.value as RateBasis)}><option value="year">per year</option><option value="month">per month</option><option value="week">per week</option></select></label>
        </div>
        <p className="muted small" aria-live="polite">{Number.isFinite(annualBps) && annualBps >= 0 && annualBps <= 10000
          ? 'Stored as ' + r.annual.toFixed(2) + '% a year, which is ' + r.monthly.toFixed(3) + '% a month and ' + r.weekly.toFixed(3) + '% a week (nominal, to 0.01% a year).'
          : 'The rate must come to between 0% and 100% a year.'}</p>
        <div className="form-grid">
          <label>Calculation<select name="method" defaultValue={product?.terms.method ?? 'declining'}><option value="declining">Declining balance</option><option value="flat">Flat rate</option></select></label>
          <label>Repayment frequency<select name="frequency" defaultValue={product?.terms.frequency ?? 'weekly'}><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
        </div>
      </fieldset>

      <fieldset>
        <legend>Limits and charges</legend>
        <div className="form-grid">
          <label>Smallest loan (Rs)<input name="minPrincipal" type="number" min="1000" max="1000000" defaultValue={c ? c.minPrincipal / 100 : 5000} required /></label>
          <label>Largest loan (Rs)<input name="maxPrincipal" type="number" min="1000" max="1000000" defaultValue={c ? c.maxPrincipal / 100 : 200000} required /></label>
          <label>Fewest installments<input name="minN" type="number" min="1" max="104" defaultValue={c?.minN ?? 4} required /></label>
          <label>Most installments<input name="maxN" type="number" min="1" max="104" defaultValue={c?.maxN ?? 52} required /></label>
        </div>
        <label>Service charge (% of amount lent)<input name="feePct" type="number" min="0" max="50" step="0.01" defaultValue={c ? c.feeBps / 100 : 0} required /></label>
        <label className="check-label"><input type="checkbox" name="rebate" defaultChecked={c?.rebate ?? true} /> Take off interest not yet earned when the borrower pays early</label>
      </fieldset>

      <fieldset>
        <legend>Late fee policy</legend>
        <p className="muted small">Only where the law and an approved policy permit it. Nothing is charged automatically, and charging also needs late fees to be switched on for this deployment.</p>
        <div className="form-grid">
          <label>Late fee<select name="lateKind" value={lateKind} onChange={e => setLateKind(e.target.value as typeof lateKind)}><option value="none">None</option><option value="flat">Fixed amount</option><option value="percent">Percent of the overdue installment</option></select></label>
          <label>{lateKind === 'percent' ? 'Percent (up to 25)' : 'Amount (Rs)'}<input name="lateValue" type="number" min="0" step="0.01" disabled={lateKind === 'none'} defaultValue={c?.lateFee ? c.lateFee.value / 100 : ''} /></label>
          <label>Days of grace<input name="graceDays" type="number" min="0" max="60" defaultValue={c?.lateFee?.graceDays ?? 3} readOnly={lateKind === 'none'} required /></label>
        </div>
      </fieldset>

      <Feedback result={result} />
      <button className="btn" disabled={pending}>{pending && <span className="spinner" aria-hidden="true" />}{pending ? 'Saving…' : product ? 'Save as new version' : 'Save product'}</button>
    </form>
  );
}
