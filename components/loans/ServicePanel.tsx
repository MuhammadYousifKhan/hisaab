'use client';
// Changes to one loan account. Each choice shows what it will do before it is recorded, using the same arithmetic
// the ledger applies.
import { useActionState, useState, type ReactNode } from 'react';
import { service } from '@/app/loans/actions';
import { Feedback, type Outcome } from '@/components/ActionForm';
import type { Installment, Loan } from '@/lib/engine/types';
import { dayFromIso, fmtDate, fmtRs, iso } from '@/lib/engine/util';
import { openRows, planPrepayment, planRestructure, planShape, settlementQuote, unpaidOf, type PrepayMode } from '@/lib/loans/schedule';

type Operation = 'prepay' | 'settle' | 'restructure' | 'waive' | 'penalty' | 'refund_credit';
const OPERATIONS: [Operation, string, string][] = [
  ['prepay', 'Part repayment', 'Use credit the borrower has already paid in'],
  ['settle', 'Early settlement', 'Close the whole loan today'],
  ['restructure', 'Restructure', 'New plan for what is still owed'],
  ['waive', 'Waive charges', 'Forgive fees or interest'],
  ['penalty', 'Late fee', 'Only under an approved policy'],
  ['refund_credit', 'Refund credit', 'Send unused credit back'],
];
const MODES: [PrepayMode, string, string][] = [
  ['advance', 'Pay upcoming installments', 'Fills the next installments in order. No interest is saved.'],
  ['reduce_term', 'Finish sooner', 'Comes off principal. Same payment, fewer installments, less interest.'],
  ['reduce_installment', 'Pay less each time', 'Comes off principal. Same dates, smaller installments, less interest.'],
];

export interface ServiceProps {
  loan: Loan; rows: Installment[]; today: number; owed: number; credit: number; requestId: string;
  lateFees: { enabled: boolean; reference: string; cap: number; charged: number };
}

const Line = ({ label, before, after }: { label: string; before: ReactNode; after: ReactNode }) => <><span>{label}</span><b>{before}</b><b>{after}</b></>;
const day = (d: number | null) => (d === null ? '—' : fmtDate(d, 'en', true));

export default function ServicePanel({ loan, rows, today, owed, credit, requestId, lateFees }: ServiceProps) {
  const [result, action, pending] = useActionState(service, {} as Outcome);
  const [operation, setOperation] = useState<Operation>('prepay');
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<PrepayMode>('advance');
  const open = openRows(rows);
  const [n, setN] = useState(String(Math.max(1, open.length)));
  const [firstDue, setFirstDue] = useState(iso(today + 7));
  const [frequency, setFrequency] = useState(loan.terms?.frequency ?? 'weekly');
  const [rate, setRate] = useState(loan.terms ? String(loan.terms.annualBps / 100) : '');
  const [target, setTarget] = useState<'charges' | 'late_fee'>('charges');
  // Each saved change brings a new request ID: clear the amount so it can't be recorded again by accident.
  const [request, setRequest] = useState(requestId);
  if (request !== requestId) {
    setRequest(requestId);
    setAmount('');
    setN(String(Math.max(1, open.length)));
  }

  const paisa = Math.round(Number(amount) * 100) || 0;
  const now = planShape(loan, rows, today);
  const quote = settlementQuote(loan, rows, today);
  const overdue = open.filter(i => i.due < today);
  const waivable = open.reduce((s, i) => { const u = unpaidOf(i); return s + u.lateFee + (target === 'charges' ? u.fee + u.interest : 0); }, 0);

  let preview: ReactNode = null, blocked = false;
  if (operation === 'prepay') {
    if (!loan.terms && mode !== 'advance') { preview = <p className="small">This is a service-charge loan: there is no interest to save.</p>; blocked = true; }
    else if (paisa > 0 && paisa > Math.min(owed, credit)) { preview = <p className="small">Only {fmtRs(Math.max(0, Math.min(owed, credit)))} can be applied. Record incoming money under Add Payments first.</p>; blocked = true; }
    else if (paisa > 0 && mode !== 'advance') {
      const plan = planPrepayment(loan, rows, today, paisa, mode);
      if (!plan.ok) { preview = <p className="small">{plan.error === 'use_settlement' ? 'This clears the principal: use early settlement instead.' : plan.error === 'dues_only' ? 'This only covers what is already due.' : 'There is nothing ahead to reduce.'}</p>; blocked = true; }
      else {
        const kept = plan.rows.length;
        preview = (
          <div className="compare">
            <span /><span className="head">Now</span><span className="head">After</span>
            <Line label="Still owed" before={fmtRs(owed)} after={fmtRs(owed - paisa - plan.saved)} />
            <Line label="Next installment" before={fmtRs(now.installment)} after={fmtRs(plan.rows[0].amount)} />
            <Line label="Installments ahead" before={open.filter(i => i.due > today).length} after={open.filter(i => i.due > today).length - plan.removed.length} />
            <Line label="Last due date" before={day(now.lastDue)} after={day(plan.rows[kept - 1].due)} />
            <Line label="Interest saved" before="—" after={fmtRs(plan.saved)} />
          </div>
        );
      }
    } else if (paisa > 0) preview = <p className="small">Pays {fmtRs(paisa)} into the oldest unpaid installments. {fmtRs(owed - paisa)} will remain.</p>;
  } else if (operation === 'settle') {
    const short = quote.payoff - Math.max(0, credit);
    blocked = short > 0 || owed <= 0;
    preview = (
      <>
        <div className="compare">
          <span /><span className="head">Contract</span><span className="head">Today</span>
          <Line label="Still owed" before={fmtRs(quote.owed)} after={fmtRs(quote.payoff)} />
          <Line label="Unearned interest taken off" before="—" after={fmtRs(quote.rebate)} />
        </div>
        <p className="small">{short > 0 ? 'Needs ' + fmtRs(short) + ' more. Record that payment under Add Payments first.' : 'Applies ' + fmtRs(quote.payoff) + ' of credit and closes the loan.'}{loan.terms?.rebate === false ? ' These loan terms give no interest rebate for paying early.' : ''}</p>
      </>
    );
  } else if (operation === 'restructure') {
    const plan = planRestructure(loan, rows, today, { n: Number(n), firstDue: dayFromIso(firstDue) ?? -1, frequency, annualBps: loan.terms && rate !== '' ? Math.round(Number(rate) * 100) : undefined });
    blocked = !plan.ok;
    preview = !plan.ok ? <p className="small">Enter 1 to 104 installments and a first due date within the next year.</p> : (
      <>
        <div className="compare">
          <span /><span className="head">Now</span><span className="head">New plan</span>
          <Line label="Still owed" before={fmtRs(owed)} after={fmtRs(owed + plan.delta)} />
          <Line label="Each installment" before={fmtRs(now.installment)} after={fmtRs(plan.rows[0].amount)} />
          <Line label="Installments left" before={now.remaining} after={plan.rows.length} />
          <Line label="Last due date" before={day(now.lastDue)} after={day(plan.rows[plan.rows.length - 1].due)} />
        </div>
        <p className="small">
          {plan.delta === 0 ? 'No change in interest. ' : (plan.delta > 0 ? 'Interest goes up by ' : 'Interest goes down by ') + fmtRs(Math.abs(plan.delta)) + '. '}
          {plan.carried > 0 && 'Charges and earned interest of ' + fmtRs(plan.carried) + ' carry over without earning more interest. '}
          {plan.pastDueMoved > 0 && plan.pastDueMoved + ' past-due installment' + (plan.pastDueMoved === 1 ? ' moves' : 's move') + ' into the new plan, and the borrower’s shared record will say so.'}
        </p>
      </>
    );
  } else if (operation === 'waive') {
    blocked = waivable <= 0 || paisa > waivable;
    preview = <p className="small">{fmtRs(waivable)} of unpaid {target === 'late_fee' ? 'late fees' : 'charges and interest'} can be waived. Principal is never waived here.</p>;
  } else if (operation === 'penalty') {
    blocked = !lateFees.enabled || !overdue.length;
    preview = <p className="small">{!lateFees.enabled ? 'Late fees are turned off for this deployment.' : !overdue.length ? 'Nothing is overdue.' : 'Policy ' + lateFees.reference + '. ' + fmtRs(Math.max(0, lateFees.cap - lateFees.charged)) + ' is left under the lifetime ceiling for this loan. State the policy basis in the reason.'}</p>;
  } else {
    blocked = credit <= 0 || paisa > credit;
    preview = <p className="small">{fmtRs(Math.max(0, credit))} of unused credit can be refunded. It moves to refunds payable until you record the payout.</p>;
  }

  const needsAmount = operation !== 'settle' && operation !== 'restructure';
  return (
    <form action={action} className="loan-form">
      <input type="hidden" name="bid" value={loan.bid} />
      <input type="hidden" name="expectedOwed" value={owed} />
      <input type="hidden" name="expectedCredit" value={credit} />
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="expectedPayoff" value={quote.payoff} />
      <h2>Manage this loan</h2>
      <fieldset>
        <legend>What do you want to do?</legend>
        <div className="choice-grid">
          {OPERATIONS.map(([value, label, hint]) => (
            <label key={value} className="choice">
              <input type="radio" name="operation" value={value} checked={operation === value} onChange={() => { setOperation(value); setAmount(''); }} />
              {label}<small>{hint}</small>
            </label>
          ))}
        </div>
      </fieldset>
      <p className="muted small">Credit available: <b>{fmtRs(Math.max(0, credit))}</b>. Changes only use money already received. Record incoming payments under Add Payments first.</p>

      {operation === 'prepay' && (
        <fieldset>
          <legend>How should it be applied?</legend>
          <div className="choice-grid">
            {MODES.map(([value, label, hint]) => <label key={value} className="choice"><input type="radio" name="mode" value={value} checked={mode === value} onChange={() => setMode(value)} />{label}<small>{hint}</small></label>)}
          </div>
        </fieldset>
      )}
      {operation === 'restructure' && (
        <div className="form-grid">
          <label>Number of installments<input name="n" type="number" min="1" max="104" value={n} onChange={e => setN(e.target.value)} required /></label>
          <label>New first due date<input name="firstDue" type="date" min={iso(today + 1)} max={iso(today + 365)} value={firstDue} onChange={e => setFirstDue(e.target.value)} required /></label>
          <label>Frequency<select name="frequency" value={frequency} onChange={e => setFrequency(e.target.value as 'weekly' | 'monthly')}><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
          {loan.terms && <label>Annual interest (%)<input name="rate" type="number" min="0" max="100" step="0.01" value={rate} onChange={e => setRate(e.target.value)} required /></label>}
        </div>
      )}
      {operation === 'waive' && (
        <label>What to waive<select name="target" value={target} onChange={e => setTarget(e.target.value as typeof target)}><option value="charges">Unpaid charges and interest</option><option value="late_fee">Late fees only</option></select></label>
      )}
      {operation === 'penalty' && (
        <label>Overdue installment<select name="no">{overdue.map(i => <option key={i.id} value={i.no}>#{i.no} · due {day(i.due)} · {fmtRs(i.amount - i.paid)} unpaid</option>)}</select></label>
      )}
      {needsAmount && <label>Amount (Rs)<input name="amount" type="number" min="0.01" max="1000000" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} required /></label>}

      {preview && <div className="preview" key={operation} aria-live="polite"><h4>What will happen</h4>{preview}</div>}
      <label>Reason / borrower agreement<input name="note" minLength={5} maxLength={200} required placeholder="Record the reason and agreed terms" /></label>
      <Feedback result={result} />
      <button className="btn" disabled={pending || blocked}>{pending && <span className="spinner" aria-hidden="true" />}{pending ? 'Recording…' : 'Record loan update'}</button>
    </form>
  );
}
