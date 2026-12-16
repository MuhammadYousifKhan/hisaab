// Applies a staff change to a loan account while the engine replays. Servicing only ever moves money already
// received through intake; it never invents a bank receipt. Every rule here is checked again at replay, so a
// decision made against balances that have since changed does nothing.
import type { Action, Entry, EntryParams, Installment, LineIn, Loan, ServiceEvent, State } from '@/lib/engine/types';
import {
  openRows, planPrepayment, planRestructure, planShape, unpaidOf, type Components,
} from './schedule';

type Service = Extract<Action, { type: 'service' }>;
const COMPONENTS = ['principal', 'interest', 'fee', 'lateFee'] as const;

/** Add a row that isn't part of the original schedule. Their numbers start at 1001 so they never look scheduled. */
export function addRow(S: State, loan: Loan, kind: NonNullable<Installment['kind']>, o: { due: number; from: number; principal: number }): Installment {
  const k = S.insts.filter(i => i.bid === loan.bid && i.kind).length + 1;
  const row: Installment = {
    id: loan.id + (kind === 'prepayment' ? '-P' : '-R') + k, loanId: loan.id, bid: loan.bid, no: 1000 + k, due: o.due, from: o.from,
    amount: o.principal, principal: o.principal, interest: 0, fee: 0, lateFee: 0, waived: 0, paid: 0, parts: [], fullDay: null, kind,
  };
  S.insts.push(row);
  S.scheduleChanged = true;
  return row;
}

/** Put money into rows, in the order given. */
function allocate(rows: Installment[], amount: number, tid: string | null, day: number) {
  let left = amount;
  for (const i of rows) {
    const part = Math.min(left, i.amount - i.paid);
    if (part <= 0) continue;
    i.paid += part;
    i.parts.push({ tid, amt: part, day });
    if (i.paid >= i.amount) i.fullDay = day;
    left -= part;
    if (!left) break;
  }
}

/**
 * Move a borrower's credit onto their loan. Each use is traced to the payment the money came from, oldest first, so
 * that a later channel reversal of that payment reopens exactly what it paid.
 */
function spendCredit(S: State, loan: Loan, a: Service, targets: Installment[], amount: number, day: number) {
  const entries: string[] = [], funding: { tid: string; amt: number }[] = [];
  const byId = new Map(S.ledger.entries.map(e => [e.id, e]));
  // Credit already consumed elsewhere: on due dates, or set aside to be refunded.
  let consumed = S.insts.filter(i => i.bid === a.bid).flatMap(i => i.parts).filter(p => p.tid === null).reduce((s, p) => s + p.amt, 0)
    + S.exceptions.filter(e => e.kind === 'refund_payable' && e.bid === a.bid && e.from === 'credit' && (e.status !== 'resolved' || e.resolution?.action === 'paid')).reduce((s, e) => s + e.amount, 0);
  const post = (use: number, src: string[]) => {
    const e = S.ledger.post({
      day, reason: 'EARLY_REPAYMENT', params: { bid: a.bid, amount: use },
      lines: [{ acct: '2000', sub: a.bid, dr: use }, { acct: '1200', sub: a.bid, cr: use }], src, actor: a.by,
    });
    entries.push(e.id);
    return e;
  };
  let left = amount;
  for (const t of S.txnList) {
    if (!left) break;
    if (t.borrowerId !== a.bid || t.state !== 'applied') continue;
    const net = t.entries.reduce((s, id) => s + (byId.get(id)?.lines ?? []).filter(l => l.acct === '2000' && l.sub === a.bid).reduce((x, l) => x + l.cr - l.dr, 0), 0);
    const used = Math.min(Math.max(0, net), consumed);
    consumed -= used;
    const use = Math.min(left, Math.max(0, net - used));
    if (!use) continue;
    allocate(targets, use, t.tid, day);
    t.entries.push(post(use, [loan.id, t.tid]).id);
    funding.push({ tid: t.tid, amt: use });
    left -= use;
  }
  // Credit that doesn't trace to one payment (for example a cancelled refund).
  if (left) {
    allocate(targets, left, null, day);
    post(left, [loan.id]);
  }
  return { entries, funding };
}

/** Post an adjustment between what a borrower owes (1200) and charge income (4000). Positive means they owe more. */
function charge(S: State, a: Service, loan: Loan, day: number, reason: string, delta: number, params: EntryParams = {}): Entry {
  const n = Math.abs(delta);
  const lines: LineIn[] = delta > 0
    ? [{ acct: '1200', sub: a.bid, dr: n }, { acct: '4000', cr: n }]
    : [{ acct: '4000', dr: n }, { acct: '1200', sub: a.bid, cr: n }];
  loan.total += delta;
  return S.ledger.post({ day, reason, params: { bid: a.bid, amount: n, note: a.note, ...params }, lines, src: [loan.id], actor: a.by });
}

function setComponents(i: Installment, c: Components) {
  for (const k of COMPONENTS) i[k] = c[k];
  i.amount = c.principal + c.interest + c.fee + c.lateFee;
}

export function serviceLoan(S: State, a: Service) {
  const day = a.at ?? S.today;
  S.cur = day;
  if (!a.requestId || !a.note?.trim() || S.servicing.some(e => e.id === a.requestId)) return;
  const owed = S.ledger.balance('1200', a.bid), credit = -S.ledger.balance('2000', a.bid);
  if (owed !== a.expectedOwed || credit !== a.expectedCredit) return;
  const amount = a.amount;
  if (!Number.isSafeInteger(amount) || amount < 0 || !S.bById.has(a.bid)) return;
  const by = a.by ?? 'system';
  const loan = S.loanByBid.get(a.bid);
  const mine = () => S.insts.filter(i => i.bid === a.bid);
  const record = (o: Pick<ServiceEvent, 'amount' | 'rebate' | 'entries' | 'funding'> & Partial<ServiceEvent>, before: ServiceEvent['before']) => {
    S.servicing.push({ id: a.requestId, day, bid: a.bid, op: a.operation, by, note: a.note!.trim(), before, after: loan ? planShape(loan, mine(), day) : null, ...o });
    S.notes.push({ day, by, bid: a.bid, text: a.operation + ': ' + a.note, ex: a.requestId });
  };

  if (a.operation === 'refund_credit') {
    if (amount <= 0 || amount > credit) return;
    const payId = 'EX-PAY-CR-' + a.requestId;
    if (S.exById.has(payId)) return;
    const e = S.ledger.post({ day, reason: 'CREDIT_REFUND_DUE', params: { bid: a.bid, amount, note: a.note }, lines: [{ acct: '2000', sub: a.bid, dr: amount }, { acct: '2200', sub: a.bid, cr: amount }], src: [payId], actor: a.by });
    const item = { id: payId, kind: 'refund_payable' as const, key: 'CR-' + a.requestId, day, amount, bid: a.bid, ch: S.bById.get(a.bid)!.ch, from: 'credit', status: 'open' as const };
    S.exceptions.push(item);
    S.exById.set(payId, item);
    record({ amount, rebate: 0, entries: [e.id], funding: [] }, loan ? planShape(loan, mine(), day) : null);
    return;
  }

  if (!loan) return;
  const open = openRows(mine());
  if (!open.length) return;
  const before = planShape(loan, mine(), day);

  if (a.operation === 'prepay') {
    const mode = a.mode ?? 'advance';
    if (amount <= 0 || amount > owed || amount > credit) return;
    if (mode === 'advance') {
      const used = spendCredit(S, loan, a, open, amount, day);
      record({ amount, rebate: 0, mode, ...used }, before);
      return;
    }
    const plan = planPrepayment(loan, mine(), day, amount, mode);
    if (!plan.ok) return;
    const entries: string[] = [];
    if (plan.saved > 0) entries.push(charge(S, a, loan, day, 'INTEREST_REBATE', -plan.saved).id);
    for (const row of plan.rows) {
      const i = S.insts.find(x => x.id === row.id)!;
      i.waived += Math.max(0, i.interest - row.interest);
      setComponents(i, row);
    }
    for (const id of plan.removed) S.retiredInstIds.add(id);
    S.insts = S.insts.filter(i => !plan.removed.includes(i.id));
    const dues = openRows(mine()).filter(i => i.due <= day);
    const extra = addRow(S, loan, 'prepayment', { due: day, from: day, principal: plan.extra });
    const used = spendCredit(S, loan, a, [...dues, extra], amount, day);
    record({ amount, rebate: plan.saved, mode, entries: [...entries, ...used.entries], funding: used.funding }, before);
    return;
  }

  if (a.operation === 'settle') {
    const rebate = a.rebate ?? 0;
    const ahead = open.filter(i => i.due > day);
    const most = ahead.reduce((s, i) => s + unpaidOf(i).interest, 0);
    if (!Number.isSafeInteger(rebate) || rebate < 0 || rebate > most || amount <= 0 || amount !== owed - rebate || amount > credit) return;
    const entries: string[] = [];
    if (rebate) {
      entries.push(charge(S, a, loan, day, 'INTEREST_REBATE', -rebate).id);
      // Latest first: the periods furthest ahead have earned nothing.
      let left = rebate;
      for (const i of [...ahead].reverse()) {
        const take = Math.min(left, unpaidOf(i).interest);
        i.interest -= take;
        i.amount -= take;
        i.waived += take;
        if (take && i.paid >= i.amount) i.fullDay = day;
        left -= take;
      }
    }
    const used = spendCredit(S, loan, a, openRows(mine()), amount, day);
    record({ amount, rebate, entries: [...entries, ...used.entries], funding: used.funding }, before);
    return;
  }

  if (a.operation === 'restructure') {
    const plan = planRestructure(loan, mine(), day, {
      n: a.n ?? open.length, firstDue: a.firstDue ?? -1, frequency: a.frequency ?? loan.terms?.frequency ?? 'weekly', annualBps: a.annualBps,
    });
    if (!plan.ok) return;
    const entries: string[] = [];
    for (const c of plan.close) {
      const i = S.insts.find(x => x.id === c.id)!;
      setComponents(i, c.to);
      i.closed = true;
      i.fullDay = day;
    }
    for (const id of plan.retire) S.retiredInstIds.add(id);
    S.insts = S.insts.filter(i => !plan.retire.includes(i.id));
    S.insts.push(...plan.rows.map(r => ({ ...r, loanId: loan.id, bid: a.bid, waived: 0, paid: 0, parts: [], fullDay: null })));
    S.scheduleChanged = true;
    if (plan.delta) entries.push(charge(S, a, loan, day, 'RESTRUCTURE_INTEREST', plan.delta, { diff: plan.delta }).id);
    if (loan.terms) loan.terms = { ...loan.terms, annualBps: plan.annualBps, frequency: plan.frequency };
    loan.restructures += 1;
    loan.rescheduledPastDue += plan.pastDueMoved;
    loan.n = S.insts.filter(i => i.bid === a.bid && !i.kind).length;
    loan.instAmt = plan.rows[0].amount;
    record({ amount: 0, rebate: 0, entries, funding: [] }, before);
    return;
  }

  if (a.operation === 'penalty') {
    const overdue = open.filter(i => i.due < day);
    const row = a.no === undefined ? overdue[0] : overdue.find(i => i.no === a.no);
    if (!row || amount <= 0 || (a.auto && row.lateFeeCharged)) return;
    row.lateFee += amount;
    row.amount += amount;
    row.lateFeeCharged = true;
    const e = charge(S, a, loan, day, 'LATE_FEE', amount, { no: row.no });
    record({ amount, rebate: 0, no: row.no, auto: a.auto, entries: [e.id], funding: [] }, before);
    return;
  }

  if (a.operation === 'waive') {
    const target = a.target ?? 'charges';
    // Principal is never waived here.
    const parts = target === 'late_fee' ? (['lateFee'] as const) : (['lateFee', 'fee', 'interest'] as const);
    const waivable = open.reduce((s, i) => s + parts.reduce((x, p) => x + unpaidOf(i)[p], 0), 0);
    if (amount <= 0 || amount > waivable) return;
    let left = amount;
    for (const i of target === 'late_fee' ? open : [...open].reverse()) {
      for (const p of parts) {
        const take = Math.min(left, unpaidOf(i)[p]);
        if (!take) continue;
        i[p] -= take;
        i.amount -= take;
        i.waived += take;
        left -= take;
        if (i.paid >= i.amount) i.fullDay = day;
      }
    }
    const e = charge(S, a, loan, day, 'CHARGE_WAIVED', -amount, { target });
    record({ amount, rebate: 0, target, entries: [e.id], funding: [] }, before);
  }
}
