import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { calculateLoan, dueDate } from '@/lib/loans/calculate';
import { borrowerSummary, buildLive, dayFromIso, runChecks, traceChecks } from '@/lib/engine';
import type { Action, LiveInputs } from '@/lib/engine';
import { paymentPayload, rawEventFor, reversalPayload } from '@/lib/ingest/payloads';

describe('loan calculations', () => {
  it('calculates annual flat interest and a declining amortization independently', () => {
    const input = { principal: 10000000, fee: 0, n: 12, firstDue: 100, annualBps: 1200, frequency: 'monthly' as const };
    expect(calculateLoan({ ...input, method: 'flat' }).interest).toBe(1200000);
    const q = calculateLoan({ ...input, method: 'declining' });
    expect(q.installment).toBe(888488);
    expect(q.rows[0].interest).toBe(100000);
    expect(q.rows[1].interest).toBeLessThan(q.rows[0].interest);
    expect(q.rows.at(-1)!.balance).toBe(0);
  });
  it('anchors monthly dates across February and leap years', () => {
    const first = dayFromIso('2028-01-31')!;
    expect(dueDate(first, 1, 'monthly')).toBe(dayFromIso('2028-02-29'));
    expect(dueDate(first, 2, 'monthly')).toBe(dayFromIso('2028-03-31'));
  });
  it('conserves every paisa across rates, terms, methods and fees', () => {
    fc.assert(fc.property(fc.integer({ min: 10000, max: 100000000 }), fc.integer({ min: 0, max: 10000 }), fc.integer({ min: 1, max: 104 }), fc.integer({ min: 0, max: 1000000 }), (principal, annualBps, n, fee) => {
      for (const method of ['flat','declining'] as const) for (const frequency of ['weekly','monthly'] as const) {
        const q = calculateLoan({ principal, annualBps, n, fee, method, frequency, firstDue: 100 });
        expect(q.rows.reduce((s, r) => s + r.principal, 0)).toBe(principal);
        expect(q.rows.reduce((s, r) => s + r.amount, 0)).toBe(q.total);
        expect(q.rows.every(r => Number.isSafeInteger(r.amount) && r.balance >= 0)).toBe(true);
      }
    }), { numRuns: 120 });
  });
  it('rejects invalid amounts and rates', () => {
    expect(() => calculateLoan({ principal: NaN, fee: 0, n: 12, firstDue: 100, annualBps: 1000, frequency: 'weekly', method: 'flat' })).toThrow();
  });
});

function inputs(): LiveInputs {
  return { today: 100, borrowers: [{ id: 'B001', name: 'Ali', ur: 'Ali', work: '', workUr: '', city: '', phone: '03001234567', ch: 'EP', ord: 1, recvDay: 100 }],
    loans: [{ id: 'L001', bid: 'B001', principal: 1000000, fee: 0, n: 12, firstDue: 107, ord: 2, recvDay: 100, terms: { annualBps: 1200, method: 'declining', frequency: 'monthly' } }], raw: [], bank: [], actions: [] };
}
function addPayment(x: LiveInputs, amount: number) {
  const payload = paymentPayload({ ch: 'EP', tid: 'EP12345678', amount, phone: '03001234567', name: 'Ali', ref: 'L001', status: 'success', day: 100, min: 600 });
  x.raw.push({ ...rawEventFor('EP', payload, { day: 100, min: 600 }), id: 'RE-3', ord: 3 });
}
function act(x: LiveInputs, operation: Extract<Action, { type: 'service' }>['operation'], amount: number, ord = 4) {
  const S = buildLive(x);
  x.actions.push({ type: 'service', operation, amount, bid: 'B001', expectedOwed: S.ledger.balance('1200', 'B001'), expectedCredit: -S.ledger.balance('2000', 'B001'), firstDue: 120, n: 12, requestId: 'request-' + ord, note: 'Agreed with borrower', by: 'ops: Test', at: 100, ord });
}
function check(x: LiveInputs) {
  const S = buildLive(x);
  expect([...runChecks(S), ...traceChecks(S)].filter(c => !c.pass).map(c => c.title + ': ' + c.value)).toEqual([]);
  return S;
}
describe('servicing in the existing ledger', () => {
  it('does not expose a payment to a different borrower who reports its reference', () => {
    const x = inputs(); addPayment(x, 100000);
    x.borrowers.push({ ...x.borrowers[0], id: 'B002', name: 'Sara', phone: '03005556666', ord: 4 });
    x.actions.push({ type: 'report', n: 1, bid: 'B002', ch: 'EP', amount: 100000, day: 100, tid: 'EP12345678', ord: 5, at: 100 });
    expect(borrowerSummary(buildLive(x), 'B002').pays).toEqual([]);
  });
  it('settles using received credit, never by creating another receipt', () => {
    const x = inputs(), total = buildLive(x).loans[0].total;
    addPayment(x, total);
    act(x, 'settle', total);
    const S = check(x);
    expect(S.ledger.balance('1200','B001')).toBe(0);
    expect(S.ledger.balance('2000','B001')).toBe(0);
    expect(S.txnList).toHaveLength(1);
    const before = S.ledger.entries.length;
    x.actions.push({ ...x.actions[0], ord: 5 });
    expect(check(x).ledger.entries.length).toBe(before);
  });
  it('keeps partial repayment, waiver and penalty in balance', () => {
    const x = inputs(); addPayment(x, 100000); act(x, 'prepay', 40000); check(x);
    act(x, 'waive', 1000, 5); check(x);
    act(x, 'penalty', 500, 6); check(x);
  });
  it('reschedules without changing the already posted journal', () => {
    const x = inputs(), before = buildLive(x).ledger.entries;
    act(x, 'restructure', 0);
    const S = check(x);
    expect(S.ledger.entries).toEqual(before);
    expect(S.insts[0].due).toBe(120);
  });
  it('rejects stale servicing instructions', () => {
    const x = inputs(); addPayment(x, 200000); act(x, 'prepay', 100000);
    x.actions.push({ ...x.actions[0], requestId: 'other', ord: 5 } as Action);
    expect(check(x).notes.filter(n => n.ex)).toHaveLength(1);
  });
  it('reopens the schedule if an early payment is reversed later', () => {
    const x = inputs(); addPayment(x, 100000); act(x, 'prepay', 100000);
    const payload = reversalPayload('EP12345678', 'Returned', 101, 700);
    x.raw.push({ ...rawEventFor('EP', payload, { day: 101, min: 700 }), id: 'RE-5', ord: 5 }); x.today = 101;
    const S = check(x);
    expect(S.ledger.balance('2000', 'B001')).toBe(0);
    expect(S.ledger.balance('1200', 'B001')).toBe(S.loans[0].total);
  });
});
