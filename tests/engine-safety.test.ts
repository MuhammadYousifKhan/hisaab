// Money safety. Each case in the first block once passed every ledger check while losing or inventing money.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { borrowerSummary, buildLive, explain, KIND_LABEL, runChecks, stateCoverage, traceChecks } from '@/lib/engine';
import type { Action, LiveInputs, PayCh, PayStatus, ServiceOp, State } from '@/lib/engine';
import { planPrepayment, planRestructure, settlementQuote, unpaidOf } from '@/lib/loans/schedule';
import type { LoanTerms } from '@/lib/loans/calculate';
import { paymentPayload, rawEventFor, reversalPayload } from '@/lib/ingest/payloads';
import { memoryConn } from '@/lib/db/client';
import { appendAction, appendBorrower, appendLoan, clockFor, createLiveBook, dbChecks, loadState } from '@/lib/db/store';
import { ingestPayments } from '@/lib/ingest/ingest';
import { hashSecret } from '@/lib/auth/password';

const DECLINING: LoanTerms = { annualBps: 2400, method: 'declining', frequency: 'weekly' };

/** A one-borrower book that inputs are appended to in arrival order. */
function book(o: { principal?: number; fee?: number; n?: number; firstDue?: number; terms?: LoanTerms } = {}) {
  const x: LiveInputs = {
    today: 100,
    borrowers: [{ id: 'B001', name: 'Ali', ur: 'علی', work: '', workUr: '', city: '', phone: '03001234567', ch: 'EP', ord: 1, recvDay: 100 }],
    loans: [{ id: 'L001', bid: 'B001', principal: o.principal ?? 1_200_000, fee: o.fee ?? 0, n: o.n ?? 12, firstDue: o.firstDue ?? 107, ord: 2, recvDay: 100, terms: o.terms }],
    raw: [], bank: [], actions: [],
  };
  let ord = 2, requests = 0;
  const raw = (ch: PayCh, payload: Record<string, unknown>) => {
    const k = ++ord;
    x.raw.push({ ...rawEventFor(ch, payload, { day: x.today, min: 1200 }), id: 'RE-' + k, ord: k, recvDay: x.today, recvMin: 1200 });
  };
  const state = () => buildLive(x);
  return {
    x, raw, state,
    pay(tid: string, amount: number, ch: PayCh = 'EP', status: PayStatus = 'success') {
      raw(ch, paymentPayload({ ch, tid, amount, phone: '03001234567', name: 'Ali', ref: 'L001', status, day: x.today, min: 600 }));
    },
    reverse(tid: string, ch: PayCh = 'EP') { raw(ch, reversalPayload(tid, 'Disputed by account holder', x.today, 700)); },
    act(a: Action) { x.actions.push({ ...a, ord: ++ord, at: x.today, by: 'ops: Test' }); },
    service(operation: ServiceOp, o: Partial<Extract<Action, { type: 'service' }>> = {}) {
      const S = state();
      const id = 'req-' + ++requests;
      this.act({
        type: 'service', operation, bid: 'B001', amount: 0, requestId: id, note: 'Agreed with the borrower',
        expectedOwed: S.ledger.balance('1200', 'B001'), expectedCredit: -S.ledger.balance('2000', 'B001'), ...o,
      });
      return id;
    },
  };
}

function check(S: State) {
  const bad = [...runChecks(S), ...traceChecks(S)].filter(c => !c.pass).map(c => c.title + ': ' + c.value);
  expect(bad).toEqual([]);
  expect(stateCoverage(S).filter(r => r.bad).map(r => r.label)).toEqual([]);
  for (const e of S.ledger.entries.filter(e => e.lines.some(l => l.sub))) {
    expect(explain(e, 'en'), e.reason).not.toMatch(/undefined|NaN/);
    expect(explain(e, 'en'), e.reason).not.toBe('');
    expect(explain(e, 'ur'), e.reason).toMatch(/[؀-ۿ]/);
  }
  return S;
}
const owed = (S: State) => S.ledger.balance('1200', 'B001');
const credit = (S: State) => -S.ledger.balance('2000', 'B001') || 0;
const applied = (S: State, id: string) => S.servicing.some(e => e.id === id);

describe('regressions: channel messages that lost or invented money', () => {
  it('takes consumed credit back when the payment that created it is reversed', () => {
    const b = book();
    b.pay('EP11111111', 200_000);
    b.x.today = 121;
    expect(borrowerSummary(b.state(), 'B001').insts.filter(i => i.paid >= i.amount)).toHaveLength(2);
    b.reverse('EP11111111');
    const S = check(b.state());
    expect(credit(S)).toBe(0);
    expect(owed(S)).toBe(1_200_000);
    expect(S.insts.reduce((s, i) => s + i.paid, 0)).toBe(0);
  });

  it('keeps an applied payment when the channel later calls it failed, so a chargeback still works', () => {
    const b = book();
    b.pay('EP22222222', 100_000);
    b.pay('EP22222222', 100_000, 'EP', 'failed');
    let S = check(b.state());
    expect(S.txns.get('EP22222222')?.state).toBe('applied');
    expect(S.exceptions.filter(e => e.kind === 'status_conflict')).toHaveLength(1);
    b.reverse('EP22222222');
    S = check(b.state());
    expect(S.txns.get('EP22222222')?.state).toBe('reversed');
    expect(credit(S)).toBe(0);
  });

  it('keeps two channels that use the same transaction ID apart', () => {
    const b = book();
    b.pay('900100200', 100_000, 'EP');
    b.pay('900100200', 50_000, 'CA');
    let S = check(b.state());
    expect(S.txns.get('900100200')?.ch).toBe('EP');
    expect(S.txns.get('900100200~CA')?.amount).toBe(50_000);
    b.reverse('900100200', 'CA');
    S = check(b.state());
    expect(S.txns.get('900100200')?.state).toBe('applied');
    expect(S.txns.get('900100200~CA')?.state).toBe('reversed');
  });

  it('applies a reversal that arrives before its payment', () => {
    const b = book();
    b.reverse('EP99999999');
    let S = check(b.state());
    expect(S.exceptions.find(e => e.kind === 'status_conflict')?.status).toBe('open');
    b.pay('EP99999999', 100_000);
    S = check(b.state());
    expect(S.txns.get('EP99999999')?.state).toBe('reversed');
    expect(owed(S)).toBe(1_200_000);
    expect(credit(S)).toBe(0);
    expect(S.exceptions.find(e => e.kind === 'status_conflict')?.status).toBe('resolved');
  });

  it('flags a repeat delivery that carries a different amount', () => {
    const b = book();
    b.pay('EP33333333', 100_000);
    b.pay('EP33333333', 900_000);
    const S = check(b.state());
    expect(credit(S)).toBe(100_000);
    expect(S.exceptions.find(e => e.kind === 'status_conflict')?.amount).toBe(900_000);
  });

  it('posts a corrected payload sent after a malformed one, and keeps both of two simultaneous reports', async () => {
    const conn = await memoryConn();
    const live = await createLiveBook(conn), today = clockFor(live).day;
    await appendBorrower(conn, live.id, { name: 'Ali', nameUr: '', phone: '03001234567', work: '', workUr: '', city: '', ch: 'EP' }, await hashSecret('4321'), 'ops: T');
    await appendLoan(conn, live.id, { bid: 'B001', principal: 1_200_000, fee: 0, n: 12, firstDue: today + 1 }, 'ops: T');
    const good = paymentPayload({ ch: 'EP', tid: 'EP66666666', amount: 100_000, phone: '03001234567', name: 'Ali', ref: 'L001', status: 'success', day: today, min: 1 });
    const send = async (payload: Record<string, unknown>) => (await ingestPayments([{ ch: 'EP', payload }], conn)).results[0].status;
    expect(await send({ ...good, amount_pkr: 'one thousand' })).toBe('quarantined');
    expect(await send(good)).toBe('accepted');
    expect(await send(good)).toBe('duplicate');
    let L = await loadState({ conn, bookId: live.id });
    expect(L.S.txnList).toHaveLength(1);
    expect(L.S.ledger.balance('1200', 'B001')).toBe(1_100_000);

    const n = L.S.reports.length + 1;
    await Promise.all(['EP00000001', 'EP00000002'].map(tid => appendAction(conn, live.id, { type: 'report', n, bid: 'B001', ch: 'EP', amount: 100_000, day: today, tid })));
    L = await loadState({ conn, bookId: live.id });
    expect(L.S.reports.map(r => r.reportedTid).sort()).toEqual(['EP00000001', 'EP00000002']);
    expect([...runChecks(L.S), ...(await dbChecks(L))].filter(c => !c.pass)).toEqual([]);
  });
});

describe('regressions: loan servicing records', () => {
  it('never files a loan change as a borrower report', () => {
    const b = book({ fee: 120_000 });
    const id = b.service('waive', { amount: 5000 });
    const S = check(b.state());
    expect(applied(S, id)).toBe(true);
    expect(S.exceptions.map(e => KIND_LABEL[e.kind])).toEqual([]);
    expect(S.servicing[0]).toMatchObject({ op: 'waive', amount: 5000, by: 'ops: Test' });
  });

  it('never waives principal, and a waiver does not count as paying on time', () => {
    const b = book({ fee: 240_000 });
    const refused = b.service('waive', { amount: 240_001 });
    expect(applied(b.state(), refused)).toBe(false);
    b.service('waive', { amount: 240_000 });
    const S = check(b.state()), s = borrowerSummary(S, 'B001');
    expect(owed(S)).toBe(1_200_000);
    expect(s.record).toMatchObject({ paid: 0, onTime: 0, repaid: 0 });
  });
});

describe('early settlement', () => {
  it('takes off only interest not yet earned, and settles from money already received', () => {
    const b = book({ terms: DECLINING });
    b.x.today = 117;
    b.pay('EP10000001', 1_500_000);
    const S0 = b.state(), q = settlementQuote(S0.loans[0], S0.insts, 117);
    const interestAhead = S0.insts.filter(i => i.due > 117).reduce((s, i) => s + unpaidOf(i).interest, 0);
    expect(q.rebate).toBeGreaterThan(0);
    expect(q.rebate).toBeLessThan(interestAhead); // the days already run in the current week are charged
    expect(q.payoff).toBe(q.owed - q.rebate);
    const available = credit(S0);
    b.service('settle', { amount: q.payoff, rebate: q.rebate });
    const S = check(b.state());
    expect(owed(S)).toBe(0);
    expect(credit(S)).toBe(available - q.payoff);
    expect(S.txnList).toHaveLength(1);
  });

  it('keeps the full balance when the loan terms say no rebate, and for service-charge loans', () => {
    for (const o of [{ terms: { ...DECLINING, rebate: false } }, { fee: 240_000 }]) {
      const S = book(o).state();
      expect(settlementQuote(S.loans[0], S.insts, 100).rebate).toBe(0);
    }
  });

  it('refuses a rebate larger than the interest still ahead', () => {
    const b = book({ terms: DECLINING });
    b.pay('EP10000001', 1_500_000);
    const S = b.state();
    const ahead = S.insts.reduce((s, i) => s + unpaidOf(i).interest, 0);
    const id = b.service('settle', { amount: owed(S) - ahead - 1, rebate: ahead + 1 });
    expect(applied(check(b.state()), id)).toBe(false);
  });

  it('puts the interest saving back if the settling payment is reversed', () => {
    const b = book({ terms: DECLINING });
    b.pay('EP10000001', 1_500_000);
    const S0 = b.state(), total = S0.loans[0].total, q = settlementQuote(S0.loans[0], S0.insts, 100);
    b.service('settle', { amount: q.payoff, rebate: q.rebate });
    b.x.today = 101;
    b.reverse('EP10000001');
    const S = check(b.state());
    expect(owed(S)).toBe(total);
    expect(credit(S)).toBe(0);
  });
});

describe('part repayment', () => {
  it.each(['declining', 'flat'] as const)('reduce_term on a %s loan finishes sooner and saves interest', method => {
    const b = book({ terms: { ...DECLINING, method } });
    b.pay('EP20000001', 500_000);
    const S0 = b.state();
    const plan = planPrepayment(S0.loans[0], S0.insts, 100, 500_000, 'reduce_term');
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.saved).toBeGreaterThan(0);
    expect(plan.removed.length).toBeGreaterThan(0);
    b.service('prepay', { amount: 500_000, mode: 'reduce_term' });
    const S = check(b.state());
    expect(S.insts.filter(i => !i.kind)).toHaveLength(12 - plan.removed.length);
    expect(owed(S)).toBe(owed(S0) - 500_000 - plan.saved);
  });

  it('reduce_installment keeps the dates and lowers the payment', () => {
    const b = book({ terms: DECLINING });
    b.pay('EP20000002', 400_000);
    const S0 = b.state();
    b.service('prepay', { amount: 400_000, mode: 'reduce_installment' });
    const S = check(b.state());
    const regular = S.insts.filter(i => !i.kind);
    expect(regular.map(i => i.due)).toEqual(S0.insts.map(i => i.due));
    expect(regular[1].amount).toBeLessThan(S0.insts[1].amount);
    expect(regular.reduce((s, i) => s + i.principal, 0) + 400_000).toBe(1_200_000);
  });

  it('keeps a late fee that a restructure carried onto a future installment', () => {
    const b = book({ terms: DECLINING });
    b.x.today = 108;
    b.service('penalty', { amount: 5000 });
    b.service('restructure', { n: 4, firstDue: 112, frequency: 'weekly' });
    b.pay('EP20000009', 100_000);
    b.service('prepay', { amount: 100_000, mode: 'reduce_installment' });
    const S = check(b.state());
    expect(S.insts.reduce((s, i) => s + i.lateFee, 0)).toBe(5000);
  });

  it('pays what is already due before touching principal', () => {
    const b = book({ terms: DECLINING });
    b.x.today = 110;
    b.pay('EP20000003', 10_000);
    b.x.today = 130;
    b.pay('EP20000004', 600_000);
    const S0 = b.state();
    if (credit(S0) <= 0) return;
    b.service('prepay', { amount: credit(S0), mode: 'reduce_term' });
    check(b.state());
  });

  it('makes the prepaid principal due again, and returns the saving, if that money is reversed', () => {
    const b = book({ terms: DECLINING });
    b.pay('EP20000005', 500_000);
    const total = b.state().loans[0].total;
    b.service('prepay', { amount: 500_000, mode: 'reduce_term' });
    b.x.today = 102;
    b.reverse('EP20000005');
    const S = check(b.state());
    expect(owed(S)).toBe(total);
    expect(borrowerSummary(S, 'B001').overdue.reduce((s, i) => s + i.amount - i.paid, 0)).toBe(500_000);
  });
});

describe('restructuring', () => {
  it('spreads what is owed over a longer plan and books only the change in interest', () => {
    const b = book({ terms: DECLINING });
    b.x.today = 130;
    const S0 = b.state();
    const plan = planRestructure(S0.loans[0], S0.insts, 130, { n: 24, firstDue: 137, frequency: 'weekly' });
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.pastDueMoved).toBe(4);
    b.service('restructure', { n: 24, firstDue: 137, frequency: 'weekly' });
    const S = check(b.state()), s = borrowerSummary(S, 'B001');
    expect(s.overdue).toEqual([]);
    expect(owed(S)).toBe(owed(S0) + plan.delta);
    expect(S.insts.map(i => i.no)).toEqual(Array.from({ length: 24 }, (_, k) => k + 1));
    expect(s.record).toMatchObject({ restructures: 1, rescheduledPastDue: 4, paid: 0, onTime: 0 });
  });

  it('can change the rate and the frequency, and keeps paid rows reversible', () => {
    const b = book({ terms: DECLINING });
    b.x.today = 108;
    b.pay('EP30000001', 150_000);
    b.service('restructure', { n: 6, firstDue: 140, frequency: 'monthly', annualBps: 1200 });
    let S = check(b.state());
    expect(S.loans[0].terms).toMatchObject({ annualBps: 1200, frequency: 'monthly' });
    const before = owed(S), unused = credit(S);
    b.x.today = 109;
    b.reverse('EP30000001');
    S = check(b.state());
    // The part that had paid an installment is owed again; the unused extra simply disappears.
    expect(owed(S)).toBe(before + 150_000 - unused);
    expect(credit(S)).toBe(0);
  });

  it('carries earned interest and charges without charging interest on them', () => {
    const b = book({ fee: 120_000, terms: DECLINING });
    b.x.today = 130;
    const S0 = b.state();
    const plan = planRestructure(S0.loans[0], S0.insts, 130, { n: 12, firstDue: 137, frequency: 'weekly' });
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.rows.reduce((s, r) => s + r.principal, 0)).toBe(1_200_000);
    expect(plan.carried).toBeGreaterThan(120_000);
    expect(plan.rows.reduce((s, r) => s + r.fee, 0)).toBe(plan.carried);
  });

  it('applies the new due dates to credit already held', () => {
    const b = book();
    b.service('restructure', { n: 12, firstDue: 130, frequency: 'weekly' });
    b.pay('EP30000002', 100_000);
    b.x.today = 131;
    const S = check(b.state());
    expect(borrowerSummary(S, 'B001').insts[0]).toMatchObject({ due: 130, paid: 100_000 });
  });
});

describe('late fees and waivers', () => {
  it('charges only an overdue installment, once for an automatic fee', () => {
    const b = book();
    const early = b.service('penalty', { amount: 5000 });
    expect(applied(b.state(), early)).toBe(false);
    b.x.today = 110;
    const first = b.service('penalty', { amount: 5000, no: 1, auto: true });
    const again = b.service('penalty', { amount: 5000, no: 1, auto: true });
    const S = check(b.state());
    expect([applied(S, first), applied(S, again)]).toEqual([true, false]);
    expect(S.insts[0]).toMatchObject({ lateFee: 5000, lateFeeCharged: true, amount: 105_000 });
  });

  it('waives a late fee on its own, and does not charge it automatically again', () => {
    const b = book();
    b.x.today = 110;
    b.service('penalty', { amount: 5000, no: 1, auto: true });
    b.service('waive', { amount: 5000, target: 'late_fee' });
    const again = b.service('penalty', { amount: 5000, no: 1, auto: true });
    const S = check(b.state());
    expect(applied(S, again)).toBe(false);
    expect(owed(S)).toBe(1_200_000);
  });
});

describe('refunds', () => {
  const payable = (S: State) => S.exceptions.find(e => e.kind === 'refund_payable' && e.status !== 'resolved')!;

  it('moves credit to refunds payable, then pays it out', () => {
    const b = book();
    b.pay('EP40000001', 100_000);
    const tooMuch = b.service('refund_credit', { amount: 100_001 });
    expect(applied(b.state(), tooMuch)).toBe(false);
    b.service('refund_credit', { amount: 60_000 });
    let S = check(b.state());
    expect(credit(S)).toBe(40_000);
    expect(-S.ledger.balance('2200')).toBe(60_000);
    b.act({ type: 'paid', exId: payable(S).id, ref: 'TRX-1' });
    S = check(b.state());
    expect(-S.ledger.balance('2200') || 0).toBe(0);
  });

  it('can be cancelled, returning the money to credit', () => {
    const b = book();
    b.pay('EP40000002', 100_000);
    b.service('refund_credit', { amount: 100_000 });
    b.act({ type: 'cancel_refund', exId: payable(b.state()).id });
    const S = check(b.state());
    expect(credit(S)).toBe(100_000);
    expect(payable(S)).toBeUndefined();
  });

  it('cancels a held-payment refund back into review, and can decide it again', () => {
    const b = book();
    b.pay('EP40000003', 100_000);
    b.pay('EP40000004', 100_000);
    b.act({ type: 'refund', exId: 'EX-DUP-EP40000004' });
    b.act({ type: 'cancel_refund', exId: 'EX-PAY-EP40000004' });
    let S = check(b.state());
    const reopened = S.exceptions.find(e => e.kind === 'possible_duplicate' && e.status === 'open')!;
    expect(S.txns.get('EP40000004')?.state).toBe('held');
    b.act({ type: 'refund', exId: reopened.id });
    S = check(b.state());
    expect(payable(S).id).toBe('EX-PAY-EP40000004-2');
  });

  it('cancels an unpaid credit refund when the money behind it is reversed', () => {
    const b = book();
    b.pay('EP40000005', 100_000);
    b.service('refund_credit', { amount: 100_000 });
    b.reverse('EP40000005');
    const S = check(b.state());
    expect(credit(S)).toBe(0);
    expect(owed(S)).toBe(1_200_000);
    expect(payable(S)).toBeUndefined();
  });

  it('adds money back to the loan when a reversal follows a refund already paid out', () => {
    const b = book();
    b.pay('EP40000006', 100_000);
    b.service('refund_credit', { amount: 100_000 });
    b.act({ type: 'paid', exId: payable(b.state()).id, ref: 'TRX-2' });
    b.reverse('EP40000006');
    let S = check(b.state());
    expect(credit(S)).toBe(0);
    expect(owed(S)).toBe(1_300_000);
    expect(S.insts.find(i => i.kind === 'recovery')?.due).toBe(107);
    b.x.today = 109;
    S = check(b.state());
  });
});

describe('any sequence of payments, reversals and loan changes', () => {
  const step = fc.record({
    kind: fc.constantFrom('pay', 'pay', 'pay', 'twice', 'reverse', 'days', 'prepay', 'reduce_term', 'reduce_installment', 'settle', 'restructure', 'penalty', 'waive', 'refund_credit', 'cancel', 'paid', 'review'),
    a: fc.integer({ min: 0, max: 1000 }),
    b: fc.integer({ min: 0, max: 1000 }),
  });

  it('keeps every ledger and traceability check passing', () => {
    // What the runs actually exercised: a run whose changes were all refused would prove nothing.
    const exercised = new Map<string, number>();
    const count = (k: string) => exercised.set(k, (exercised.get(k) ?? 0) + 1);
    fc.assert(fc.property(
      fc.constantFrom<{ fee: number; terms?: LoanTerms }>({ fee: 240_000 }, { fee: 0, terms: DECLINING }, { fee: 60_000, terms: { annualBps: 3600, method: 'flat', frequency: 'monthly' } }),
      fc.array(step, { minLength: 4, maxLength: 26 }),
      (loan, steps) => {
        const b = book(loan);
        let tids = 0;
        const sent: string[] = [];
        for (const s of steps) {
          const S = b.state();
          const c = credit(S), o = owed(S), part = (total: number) => Math.max(1, Math.floor((total * (s.a + 1)) / 1001));
          const items = S.exceptions.filter(e => e.status !== 'resolved');
          const pick = <T,>(xs: T[]) => xs[s.a % xs.length];
          if (s.kind === 'pay') { const tid = 'EP5' + String(++tids).padStart(7, '0'); b.pay(tid, 1000 + s.a * 700); sent.push(tid); }
          else if (s.kind === 'twice') for (let k = 0; k < 2; k++) { const tid = 'EP5' + String(++tids).padStart(7, '0'); b.pay(tid, 90_000); sent.push(tid); }
          else if (s.kind === 'reverse' && sent.length) b.reverse(pick(sent));
          else if (s.kind === 'days') b.x.today += 1 + (s.a % 20);
          else if (s.kind === 'prepay' && c > 0 && o > 0) b.service('prepay', { amount: part(Math.min(c, o)), mode: 'advance' });
          else if ((s.kind === 'reduce_term' || s.kind === 'reduce_installment') && c > 0 && o > 0) b.service('prepay', { amount: s.b % 2 ? Math.min(c, o) : part(Math.min(c, o)), mode: s.kind });
          else if (s.kind === 'settle' && o > 0 && S.loans[0]) { const q = settlementQuote(S.loans[0], S.insts, b.x.today); if (c >= q.payoff && q.payoff > 0) b.service('settle', { amount: q.payoff, rebate: q.rebate }); }
          else if (s.kind === 'restructure' && o > 0) b.service('restructure', { n: 1 + (s.a % 20), firstDue: b.x.today + 1 + (s.b % 30), frequency: s.b % 2 ? 'weekly' : 'monthly' });
          else if (s.kind === 'penalty') b.service('penalty', { amount: 100 + s.a, auto: s.b % 2 === 0 });
          else if (s.kind === 'waive' && o > 0) b.service('waive', { amount: 1 + s.a * 20, target: s.b % 2 ? 'charges' : 'late_fee' });
          else if (s.kind === 'refund_credit' && c > 0) b.service('refund_credit', { amount: part(c) });
          else if (s.kind === 'cancel') { const p = items.filter(e => e.kind === 'refund_payable'); if (p.length) b.act({ type: 'cancel_refund', exId: pick(p).id }); }
          else if (s.kind === 'paid') { const p = items.filter(e => e.kind === 'refund_payable'); if (p.length) b.act({ type: 'paid', exId: pick(p).id }); }
          else if (s.kind === 'review') { const h = items.filter(e => e.kind === 'possible_duplicate'); if (h.length) b.act(s.b % 2 ? { type: 'refund', exId: pick(h).id } : { type: 'apply', exId: pick(h).id, bid: 'B001' }); }
          check(b.state());
        }
        const end = b.state();
        for (const e of end.servicing) count(e.op + (e.mode ? ':' + e.mode : ''));
        for (const e of end.ledger.entries) count(e.reason);
      },
    ), { numRuns: 400, seed: 20261129 });
    for (const k of ['prepay:advance', 'prepay:reduce_term', 'prepay:reduce_installment', 'settle', 'restructure', 'penalty', 'waive', 'refund_credit',
      'CHANNEL_REVERSAL', 'INTEREST_REBATE', 'INTEREST_REINSTATED', 'CREDIT_UNAPPLIED', 'CREDIT_SHORTFALL_DUE', 'CREDIT_REFUND_CANCELLED', 'REFUND_CANCELLED', 'REFUND_PAID', 'RESTRUCTURE_INTEREST']) {
      expect(exercised.get(k) ?? 0, k + ' was never exercised').toBeGreaterThan(0);
    }
  });
});
