// P3 · Matching: ingest raw channel events and bank lines, identify borrowers, settle batches,
// raise typed exceptions, and apply recorded ops decisions and borrower reports.
// buildLive() is deterministic: the same inputs and actions always produce the same ledger.
import { normalize } from './adapters';
import { calculateLoan, spread } from '@/lib/loans/calculate';
import { addRow, serviceLoan } from '@/lib/loans/service';
import { openRows } from '@/lib/loans/schedule';
import { CH, CLR, KCODE, OPS, SYS } from './data';
import { makeLedger } from './ledger';
import type {
  Action, AcctCode, BankLine, Batch, Borrower, BorrowerIn, Ch, Entry, EntryParams, ExKind, Exception, Installment, LiveInputs, Loan, LoanIn,
  PayCh, RawEvent, State, Suggest, Txn,
} from './types';
import { fmtRs, iso, normPhone } from './util';

function newState(today: number, raw: RawEvent[], bank: BankLine[]): State {
  return {
    today, borrowers: [], loans: [], insts: [], raw, bank,
    ledger: makeLedger(), txns: new Map(), txnList: [], batches: new Map(), exceptions: [], exById: new Map(), notes: [],
    seenRaw: new Set(), seenBank: new Set(), ignored: [], quarantined: [], accepted: 0, rawById: new Map(), bankById: new Map(),
    reports: [], cur: 0,
    bById: new Map(), loanById: new Map(), loanByBid: new Map(), phoneIdx: new Map(), nameIdx: new Map(), nameDup: new Set(),
    servicing: [], retiredInstIds: new Set(), scheduleChanged: false, pendingReversals: new Map(), rawByKey: new Map(),
  };
}
/** Phone and name lookups. A name shared by two borrowers is never used for automatic matching. */
function indexBorrower(S: State, b: Borrower) {
  S.bById.set(b.id, b);
  S.phoneIdx.set(normPhone(b.phone), b.id);
  const nn = normName(b.name);
  if (!nn || S.nameDup.has(nn)) return;
  if (S.nameIdx.has(nn)) { S.nameIdx.delete(nn); S.nameDup.add(nn); return; }
  S.nameIdx.set(nn, b.id);
}

const blank = { paid: 0, fullDay: null, lateFee: 0, waived: 0 };

/** Weekly schedule for a loan. Whole-rupee installments; the last one takes the remainder. */
export function scheduleFor(l: Pick<LoanIn, 'id' | 'bid' | 'principal' | 'fee' | 'n' | 'firstDue' | 'terms'>): { loan: Omit<Loan, 'start' | 'restructures' | 'rescheduledPastDue'>; insts: Installment[] } {
  if (l.terms) {
    const q = calculateLoan({ ...l, ...l.terms });
    return {
      loan: { id: l.id, bid: l.bid, principal: l.principal, fee: l.fee + q.interest, interest: q.interest, total: q.total, n: l.n, instAmt: q.installment, terms: l.terms },
      insts: q.rows.map(r => ({ ...blank, id: l.id + '-' + String(r.no).padStart(2, '0'), loanId: l.id, bid: l.bid, no: r.no, due: r.due, amount: r.amount, principal: r.principal, interest: r.interest, fee: r.fee, parts: [] })),
    };
  }
  const total = l.principal + l.fee;
  const instAmt = Math.floor(total / l.n / 100) * 100;
  // Each installment carries an equal share of the service charge; the rest of it is principal.
  const charge = spread(l.fee, l.n);
  let carry = 0;
  const insts: Installment[] = [];
  for (let k = 1; k <= l.n; k++) {
    const amount = k < l.n ? instAmt : total - instAmt * (l.n - 1);
    const fee = Math.min(amount, charge[k - 1] + carry);
    carry += charge[k - 1] - fee;
    insts.push({ ...blank, id: l.id + '-' + String(k).padStart(2, '0'), loanId: l.id, bid: l.bid, no: k, due: l.firstDue + 7 * (k - 1), amount, principal: amount - fee, interest: 0, fee, parts: [] });
  }
  return { loan: { id: l.id, bid: l.bid, principal: l.principal, fee: l.fee, total, n: l.n, instAmt }, insts };
}

/**
 * The book: borrowers, loans, channel events, bank lines and decisions as they actually arrived.
 * Everything is replayed in arrival order (ord), and installment due dates are processed at the start
 * of their day, so a stored journal is always a prefix of any later replay.
 */
export function buildLive(inp: LiveInputs): State {
  const S = newState(inp.today, inp.raw, inp.bank);
  type It = { ord: number; day: number } & ({ k: 'b'; b: BorrowerIn } | { k: 'l'; l: LoanIn } | { k: 'raw'; re: RawEvent } | { k: 'bank'; bl: BankLine } | { k: 'act'; a: Action });
  const items: It[] = [];
  for (const b of inp.borrowers) items.push({ ord: b.ord, day: b.recvDay, k: 'b', b });
  for (const l of inp.loans) items.push({ ord: l.ord, day: l.recvDay, k: 'l', l });
  for (const re of inp.raw) items.push({ ord: re.ord ?? 0, day: re.recvDay ?? re.day, k: 'raw', re });
  for (const bl of inp.bank) items.push({ ord: bl.ord ?? 0, day: bl.recvDay ?? bl.day, k: 'bank', bl });
  for (const a of inp.actions) items.push({ ord: a.ord ?? 0, day: a.at ?? inp.today, k: 'act', a });
  items.sort((x, y) => x.ord - y.ord);

  const queue: Installment[] = [];
  let dirty = false;
  const flush = (upTo: number) => {
    if (dirty) { queue.sort((a, b) => a.due - b.due); dirty = false; }
    while (queue.length && queue[0].due <= upTo) {
      const i = queue.shift()!;
      S.cur = i.due;
      onDue(S, i);
    }
  };
  let lastDay = -Infinity;
  for (const it of items) {
    flush(it.day);
    if (it.day > lastDay) { detectMissing(S, it.day); lastDay = it.day; }
    S.cur = it.day;
    if (it.k === 'b') {
      const { ord: _o, recvDay: _r, ...b } = it.b;
      void _o; void _r;
      const bor: Borrower = { ...b, loanId: null };
      S.borrowers.push(bor);
      indexBorrower(S, bor);
    } else if (it.k === 'l') {
      const bor = S.bById.get(it.l.bid);
      if (!bor || S.loanByBid.has(bor.id)) { S.notes.push({ day: it.day, by: 'system', text: 'Loan ' + it.l.id + ' ignored: borrower missing or already has a loan' }); continue; }
      const { loan, insts } = scheduleFor(it.l);
      insts.forEach((i, k) => { i.from = k ? insts[k - 1].due : it.day; });
      const L: Loan = { ...loan, start: it.day, restructures: 0, rescheduledPastDue: 0 };
      S.loans.push(L);
      S.loanById.set(L.id, L);
      S.loanByBid.set(L.bid, L);
      bor.loanId = L.id;
      S.insts.push(...insts);
      queue.push(...insts);
      dirty = true;
      onDisburse(S, L);
    } else if (it.k === 'raw') onRaw(S, it.re);
    else if (it.k === 'bank') onBank(S, it.bl);
    else applyAction(S, it.a);
    // A plan change adds, drops or moves installments: rebuild the due queue from what is still ahead.
    if (S.scheduleChanged) {
      S.scheduleChanged = false;
      queue.length = 0;
      queue.push(...S.insts.filter(i => i.due > it.day));
      dirty = true;
    }
  }
  flush(S.today);
  S.cur = S.today;
  detectMissing(S);
  return S;
}

function onDisburse(S: State, L: Loan) {
  S.ledger.post({
    day: L.start, reason: 'LOAN_DISBURSED', params: { bid: L.bid, loan: L.id, principal: L.principal, fee: L.fee, total: L.total, n: L.n, ...(L.terms ? { interest: L.interest, frequency: L.terms.frequency } : {}) },
    lines: [{ acct: '1200', sub: L.bid, dr: L.total }, { acct: '3000', cr: L.principal }, { acct: '4000', cr: L.fee }], src: [L.id], actor: 'system: loan book',
  });
}
function onDue(S: State, i: Installment) {
  const credit = -S.ledger.balance('2000', i.bid);
  const rem = i.amount - i.paid;
  if (credit > 0 && rem > 0) {
    const use = Math.min(credit, rem);
    S.ledger.post({ day: i.due, reason: 'CREDIT_APPLIED', params: { bid: i.bid, amt: use, no: i.no }, lines: [{ acct: '2000', sub: i.bid, dr: use }, { acct: '1200', sub: i.bid, cr: use }], src: [i.id], actor: SYS });
    i.paid += use;
    i.parts.push({ tid: null, amt: use, day: i.due });
    if (i.paid >= i.amount) i.fullDay = i.due;
  }
}
/** Something a channel said that contradicts what it said before. Nothing is posted; staff are told. */
function conflict(S: State, o: { id: string; tid: string; ch: Ch; amount: number; bid: string | null; reason: string }) {
  const id = 'EX-CNF-' + o.id;
  if (S.exById.has(id)) return;
  addEx(S, { id, kind: 'status_conflict', key: o.id, day: S.cur, amount: o.amount, tid: o.tid, ch: o.ch, bid: o.bid, reason: o.reason });
  S.notes.push({ day: S.cur, by: 'system', ex: id, text: o.reason });
}

/** A repeat delivery is ignored, but one that carries a different amount is not really a repeat. */
function checkRepeat(S: State, re: RawEvent) {
  const first = S.rawByKey.get(re.key);
  if (!first) return;
  try {
    const a = normalize(first), b = normalize(re);
    if (a.type === 'payment' && b.type === 'payment' && a.amount !== b.amount) {
      conflict(S, { id: re.id, tid: b.tid, ch: re.ch, amount: b.amount, bid: S.txns.get(b.tid)?.borrowerId ?? null, reason: 'A repeat delivery of ' + b.tid + ' carried a different amount (' + fmtRs(b.amount) + ', first received as ' + fmtRs(a.amount) + ').' });
    }
  } catch { /* A malformed repeat has nothing to compare. */ }
}

function onRaw(S: State, re: RawEvent) {
  S.rawById.set(re.id, re);
  if (S.seenRaw.has(re.key)) { S.ignored.push(re); checkRepeat(S, re); return; }
  S.seenRaw.add(re.key);
  S.rawByKey.set(re.key, re);
  S.accepted++;
  let c;
  try { c = normalize(re); } catch (err) {
    const issues = (err as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
    S.quarantined.push({ re, error: issues ? issues.map(i => (i.path.length ? i.path.map(String).join('.') + ': ' : '') + i.message).join('; ') : err instanceof Error ? err.message : String(err) });
    return;
  }
  if (c.type === 'reversal') onReversal(S, c); else onPayment(S, c);
}

export function normName(s: string | null | undefined): string {
  return String(s || '').toUpperCase().replace(/[^A-Z ]/g, '').replace(/\s+/g, ' ').trim();
}
function bigrams(s: string): string[] {
  const x = s.replace(/ /g, ''); const out: string[] = [];
  for (let i = 0; i < x.length - 1; i++) out.push(x.slice(i, i + 2));
  return out;
}
function dice(a: string, b: string): number {
  const A = bigrams(a), Bg = bigrams(b);
  if (!A.length || !Bg.length) return 0;
  const m = new Map<string, number>();
  for (const g of A) m.set(g, (m.get(g) || 0) + 1);
  let hit = 0;
  for (const g of Bg) { const c = m.get(g); if (c) { hit++; m.set(g, c - 1); } }
  return (2 * hit) / (A.length + Bg.length);
}

type Ident =
  | { bid: string; rule: 'R1' | 'R2' | 'R3'; conf: number }
  | { conflict: { refBid: string; suggest: string; via: string } }
  | { bid: null; suggest: Suggest | null };

function identify(S: State, t: Txn): Ident {
  const m = /\bL(\d{2,})\b/i.exec(t.ref || '');
  const loan = m ? S.loanById.get('L' + m[1]) : undefined;
  const byRef = loan ? loan.bid : null;
  const byPhone = t.phone ? S.phoneIdx.get(normPhone(t.phone)) || null : null;
  const nn = normName(t.name);
  const byName = nn ? S.nameIdx.get(nn) || null : null;
  if (byRef) {
    const other = byPhone || byName;
    if (other && other !== byRef) return { conflict: { refBid: byRef, suggest: other, via: byPhone ? 'registered phone' : 'account name' } };
    return { bid: byRef, rule: 'R1', conf: 1 };
  }
  if (byPhone) return { bid: byPhone, rule: 'R2', conf: 0.97 };
  if (byName) return { bid: byName, rule: 'R3', conf: 0.9 };
  // No safe match: only suggestions from here, never an automatic decision.
  let best: Suggest | null = null;
  const toks = String(t.ref || '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (const b of S.borrowers) {
    const first = b.name.split(' ')[0].toLowerCase();
    if (toks.includes(first)) { best = { bid: b.id, why: 'Reference mentions “' + first + '”' }; break; }
  }
  if (!best && nn) {
    let top = 0;
    for (const b of S.borrowers) {
      const sc = dice(nn, normName(b.name));
      if (sc >= 0.75 && sc > top) { top = sc; best = { bid: b.id, why: 'Payer name is ' + Math.round(sc * 100) + '% similar to ' + b.name }; }
    }
  }
  return { bid: null, suggest: best };
}

function newTxn(o: Pick<Txn, 'tid' | 'ch' | 'day' | 'min' | 'amount' | 'phone' | 'name' | 'ref' | 'status' | 'failReason' | 'rawId'> & Partial<Txn>): Txn {
  return {
    borrowerId: null, rule: null, conf: 0, autoRule: null, autoBid: null, state: null, batchId: null, settled: false, settleDay: null,
    batchLate: false, exId: null, suggest: null, reversed: null, entries: [], heldOnce: false, ...o,
  };
}

/** Transaction IDs are only unique per channel. A second channel using the same one gets a suffixed ID here. */
function ownTid(S: State, tid: string, ch: PayCh): string {
  const other = S.txns.get(tid);
  // BK-… IDs belong to bank lines.
  return /^BK-\d+$/.test(tid) || (other && other.ch !== ch) ? tid + '~' + ch : tid;
}

function onPayment(S: State, c: Extract<ReturnType<typeof normalize>, { type: 'payment' }>) {
  const tid = ownTid(S, c.tid, c.ch);
  const prev = S.txns.get(tid);
  if (prev) {
    // A pending transfer that later succeeds or fails, or a failed one that later succeeds, is the same payment:
    // the new status replaces it. Anything else would overwrite money already in the books.
    const replaces = (prev.state === 'pending' && c.status !== 'pending') || (prev.state === 'failed' && c.status === 'success');
    if (!replaces) {
      conflict(S, { id: c.rawId, tid, ch: c.ch, amount: c.amount, bid: prev.borrowerId, reason: 'The channel reported ' + tid + ' as ' + c.status + ' after it was already recorded as ' + (prev.state ?? prev.status) + '. The earlier record stands.' });
      return;
    }
    S.txnList.splice(S.txnList.indexOf(prev), 1);
  }
  const t = newTxn({ tid, ch: c.ch, day: c.day, min: c.min, amount: c.amount, phone: c.phone, name: c.name || null, ref: c.ref || '', status: c.status, failReason: c.failReason, rawId: c.rawId });
  S.txns.set(t.tid, t);
  S.txnList.push(t);
  receive(S, t);
  if (t.status === 'success') applyWaitingReversal(S, c.ch, c.tid);
}

/** A reversal that reached us before its payment is applied as soon as the payment arrives. */
function applyWaitingReversal(S: State, ch: PayCh, tid: string) {
  const waiting = S.pendingReversals.get(ch + ':' + tid);
  if (!waiting) return;
  S.pendingReversals.delete(ch + ':' + tid);
  const ex = S.exById.get('EX-CNF-' + waiting.rawId);
  if (ex && ex.status !== 'resolved') { ex.status = 'resolved'; ex.resolution = { action: 'auto', je: null, note: 'The payment arrived and the reversal was applied to it', by: 'system', day: S.cur }; }
  onReversal(S, waiting.payload as Reversal);
}

function receive(S: State, t: Txn) {
  const id = identify(S, t);
  if ('rule' in id) { t.borrowerId = id.bid; t.rule = id.rule; t.conf = id.conf; t.autoRule = id.rule; t.autoBid = id.bid; }
  if (t.status === 'failed') { t.state = 'failed'; if (!t.borrowerId && 'conflict' in id) t.borrowerId = id.conflict.suggest; return; }
  if (t.status === 'pending') { t.state = 'pending'; return; }
  addToBatch(S, t);
  const debit = CLR[t.ch as PayCh];
  if ('conflict' in id) {
    t.suggest = { bid: id.conflict.suggest, why: 'the ' + id.conflict.via + ' belongs to ' + S.bById.get(id.conflict.suggest)!.name };
    return hold(S, t, debit, 'reference_conflict', { refBid: id.conflict.refBid });
  }
  if (!t.borrowerId) {
    t.suggest = 'suggest' in id ? id.suggest : null;
    return hold(S, t, debit, 'orphan_payment', {});
  }
  const dup = S.txnList.find(o => o !== t && o.borrowerId === t.borrowerId && o.ch === t.ch && o.amount === t.amount && o.day === t.day && Math.abs(o.min - t.min) <= 10 && o.state === 'applied');
  if (dup) {
    t.suggest = { bid: t.borrowerId, why: 'Same borrower, amount and channel as ' + dup.tid + ', ' + Math.abs(t.min - dup.min) + ' minutes apart' };
    return hold(S, t, debit, 'possible_duplicate', { dupOf: dup.tid });
  }
  applyPayment(S, t, t.borrowerId, debit, SYS, null, {});
  t.state = 'applied';
}

function addEx(S: State, ex: Omit<Exception, 'status'> & { status?: Exception['status'] }): Exception {
  const full: Exception = { ...ex, status: ex.status || 'open' };
  S.exceptions.push(full);
  S.exById.set(full.id, full);
  return full;
}
function hold(S: State, t: Txn, debit: AcctCode, kind: ExKind, extra: Partial<Exception>) {
  t.state = 'held';
  t.heldOnce = true;
  const e = S.ledger.post({ day: S.cur, reason: 'SUSPENSE_RECEIPT', params: { tid: t.tid, ch: t.ch, amount: t.amount, kind, payDay: t.day }, lines: [{ acct: debit, dr: t.amount }, { acct: '2100', cr: t.amount }], src: [t.tid, t.rawId], actor: SYS });
  t.entries.push(e.id);
  const ex = addEx(S, { id: 'EX-' + KCODE[kind] + '-' + t.tid, kind, key: t.tid, tid: t.tid, day: S.cur, amount: t.amount, bid: t.borrowerId, suggest: t.suggest, ch: t.ch, ...extra });
  t.exId = ex.id;
}
function waterfall(S: State, bid: string, amount: number, payDay: number, tid: string) {
  const open = S.insts.filter(i => i.bid === bid && i.paid < i.amount && i.due <= payDay + 3).sort((a, b) => a.due - b.due);
  let left = amount;
  const applied: { no: number; amt: number; left: number }[] = [];
  for (const i of open) {
    if (!left) break;
    const use = Math.min(left, i.amount - i.paid);
    i.paid += use;
    i.parts.push({ tid, amt: use, day: payDay });
    if (i.paid >= i.amount) i.fullDay = payDay;
    applied.push({ no: i.no, amt: use, left: i.amount - i.paid });
    left -= use;
  }
  return { applied, excess: left };
}
function applyPayment(S: State, t: Txn, bid: string, debitAcct: AcctCode, actor: string, reasonOverride: string | null, extra: EntryParams): Entry {
  const w = waterfall(S, bid, t.amount, t.day, t.tid);
  const appliedSum = t.amount - w.excess;
  const lines: { acct: AcctCode; sub?: string; dr?: number; cr?: number }[] = [{ acct: debitAcct, dr: t.amount }];
  if (appliedSum) lines.push({ acct: '1200', sub: bid, cr: appliedSum });
  if (w.excess) lines.push({ acct: '2000', sub: bid, cr: w.excess });
  const partial = w.applied.length > 0 && w.applied[w.applied.length - 1].left > 0;
  const reason = reasonOverride || (w.excess > 0 ? 'OVERPAYMENT_CREDIT' : partial ? 'PARTIAL_PAYMENT' : 'PAYMENT_APPLIED');
  const e = S.ledger.post({ day: S.cur, reason, params: { tid: t.tid, ch: t.ch, amount: t.amount, payDay: t.day, bid, applied: w.applied, excess: w.excess, phone: t.phone, ref: t.ref, ...extra }, lines, src: [t.tid, t.rawId], actor });
  t.entries.push(e.id);
  return e;
}
/** The open batch for a channel-day. If that day's batch already settled, late items go to <id>-2, -3, … */
function batchFor(S: State, ch: Ch, day: number, tid: string): Batch {
  const base = ch === 'RA' ? 'RA-' + tid : ch + '-SETL-' + iso(day);
  let id = base, b = S.batches.get(id);
  for (let k = 2; b && b.settled; k++) { id = base + '-' + k; b = S.batches.get(id); }
  if (!b) {
    b = { id, ch, day, txns: [], gross: 0, clawback: 0, claws: [], settled: false, settleDay: null, received: null, fee: null, expectedNet: null, diff: null, lineId: null, exId: null, late: false, entry: null };
    S.batches.set(id, b);
  }
  return b;
}
function addToBatch(S: State, t: Txn) {
  const b = batchFor(S, t.ch, t.day, t.tid);
  b.txns.push(t.tid);
  b.gross += t.amount;
  t.batchId = b.id;
  // A payment that joins a batch already flagged as missing is just as overdue as the rest of it.
  if (b.late) t.batchLate = true;
}

type Reversal = Extract<ReturnType<typeof normalize>, { type: 'reversal' }>;

function onReversal(S: State, c: Reversal) {
  // A channel can only reverse its own payment.
  const own = (x: Txn | undefined) => (x && x.ch === c.ch ? x : undefined);
  const t = own(S.txns.get(c.tid)) ?? own(S.txns.get(c.tid + '~' + c.ch));
  if (!t || t.state === 'pending') {
    S.pendingReversals.set(c.ch + ':' + c.tid, { rawId: c.rawId, payload: c });
    conflict(S, { id: c.rawId, tid: c.tid, ch: c.ch, amount: t?.amount ?? 0, bid: t?.borrowerId ?? null, reason: CH[c.ch].name + ' reversed ' + c.tid + ' before the payment arrived. It will be applied when the payment does.' });
    return;
  }
  if (t.state === 'refunded') {
    conflict(S, { id: c.rawId, tid: t.tid, ch: c.ch, amount: t.amount, bid: t.borrowerId, reason: CH[c.ch].name + ' reversed ' + t.tid + ' after it had already been refunded. The money may have gone out twice: check with the channel.' });
    return;
  }
  if (t.state === 'reversed' || t.state === 'failed') {
    S.notes.push({ day: S.cur, by: 'system', text: 'Reversal for ' + c.tid + ' logged; nothing to reverse' });
    return;
  }
  const origs = t.entries.map(id => S.ledger.entries.find(e => e.id === id)).filter((e): e is Entry => !!e && !e.reversedBy);
  const nos: number[] = [];
  for (const e of origs) for (const a of e.params.applied || []) nos.push(a.no);
  for (const e of origs) {
    const lines = e.lines.map(l => ({ acct: l.acct, sub: l.sub, dr: l.cr, cr: l.dr }));
    const r = S.ledger.post({ day: S.cur, reason: 'CHANNEL_REVERSAL', params: { tid: t.tid, ch: t.ch, amount: t.amount, payDay: t.day, reason: c.reason, bid: t.borrowerId, nos }, lines, src: [t.tid, c.rawId, e.id], actor: 'system: channel feed', reverses: e.id });
    e.reversedBy = r.id;
    t.entries.push(r.id);
  }
  for (const i of S.insts) {
    const keep = [];
    for (const p of i.parts) { if (p.tid === t.tid) i.paid -= p.amt; else keep.push(p); }
    i.parts = keep;
    if (i.paid < i.amount) i.fullDay = null;
  }
  t.state = 'reversed';
  t.reversed = { day: c.day, min: c.min, reason: c.reason, rawId: c.rawId };
  const b = batchFor(S, t.ch, c.day, t.tid);
  b.clawback += t.amount;
  b.claws.push(t.tid);
  if (t.exId) {
    const old = S.exById.get(t.exId);
    if (old && old.status !== 'resolved') { old.status = 'resolved'; old.resolution = { action: 'auto', je: null, note: 'Channel reversed the payment', by: 'system', day: S.cur }; }
  }
  // A refund not paid out yet is no longer owed: the channel took the money back itself.
  for (const pay of S.exceptions) {
    if (pay.kind === 'refund_payable' && pay.tid === t.tid && pay.status !== 'resolved') { pay.status = 'resolved'; pay.resolution = { action: 'auto', je: null, note: 'Channel reversed the payment, so there is nothing to refund', by: 'system', day: S.cur }; }
  }
  const ex = addEx(S, { id: 'EX-REV-' + t.tid, kind: 'reversal', key: t.tid, tid: t.tid, day: S.cur, amount: t.amount, bid: t.borrowerId, reason: c.reason, nos, ch: t.ch });
  t.exId = ex.id;
  if (t.borrowerId) {
    reinstateRebates(S, t, c.rawId);
    coverShortfall(S, t, t.borrowerId, c.rawId);
  }
}

/**
 * An interest saving was given for paying early. If the money that bought it is taken back, the same share of the
 * saving goes back onto the last installment still owing.
 */
function reinstateRebates(S: State, t: Txn, rawId: string) {
  const loan = S.loanByBid.get(t.borrowerId!);
  if (!loan) return;
  for (const ev of S.servicing) {
    if (ev.bid !== t.borrowerId || !ev.rebate || !ev.amount) continue;
    const share = ev.funding.filter(f => f.tid === t.tid).reduce((s, f) => s + f.amt, 0);
    const back = Math.min(ev.rebate, Math.round((ev.rebate * share) / ev.amount));
    const last = openRows(S.insts.filter(i => i.bid === ev.bid)).pop();
    if (!back || !last) continue;
    last.interest += back;
    last.amount += back;
    last.waived = Math.max(0, last.waived - back);
    last.fullDay = null;
    loan.total += back;
    S.ledger.post({ day: S.cur, reason: 'INTEREST_REINSTATED', params: { bid: ev.bid, amount: back, tid: t.tid, ch: t.ch }, lines: [{ acct: '1200', sub: ev.bid, dr: back }, { acct: '4000', cr: back }], src: [loan.id, t.tid, rawId], actor: 'system: channel feed' });
  }
}

/**
 * A reversed payment's extra may already have been used as credit. Credit can never go below zero, so the use is
 * undone: first a refund of credit not yet paid out, then installments that credit had paid, newest first. If the
 * money has already left the bank, it is added back to what the borrower owes.
 */
function coverShortfall(S: State, t: Txn, bid: string, rawId: string) {
  let short = S.ledger.balance('2000', bid);
  if (short <= 0) return;
  const src = [t.tid, rawId];
  const waiting = S.exceptions.filter(e => e.kind === 'refund_payable' && e.bid === bid && e.from === 'credit' && e.status !== 'resolved').reverse();
  for (const pay of waiting) {
    if (short <= 0) break;
    const e = S.ledger.post({ day: S.cur, reason: 'CREDIT_REFUND_CANCELLED', params: { bid, amount: pay.amount, tid: t.tid }, lines: [{ acct: '2200', sub: bid, dr: pay.amount }, { acct: '2000', sub: bid, cr: pay.amount }], src: [...src, pay.id], actor: 'system: channel feed' });
    pay.status = 'resolved';
    pay.resolution = { action: 'auto', je: e.id, note: 'The payment behind this credit was reversed', by: 'system', day: S.cur };
    short -= pay.amount;
  }
  if (short <= 0) return;
  const used = S.insts.filter(i => i.bid === bid).flatMap(i => i.parts.filter(p => p.tid === null).map(p => ({ i, p }))).sort((a, b) => b.p.day - a.p.day || b.i.due - a.i.due);
  let undone = 0;
  const nos: number[] = [];
  for (const { i, p } of used) {
    if (undone === short) break;
    const take = Math.min(p.amt, short - undone);
    p.amt -= take;
    i.paid -= take;
    undone += take;
    if (!p.amt) i.parts.splice(i.parts.indexOf(p), 1);
    if (i.paid < i.amount) i.fullDay = null;
    nos.push(i.no);
  }
  if (undone) {
    S.ledger.post({ day: S.cur, reason: 'CREDIT_UNAPPLIED', params: { bid, amount: undone, tid: t.tid, ch: t.ch, nos: nos.reverse() }, lines: [{ acct: '1200', sub: bid, dr: undone }, { acct: '2000', sub: bid, cr: undone }], src, actor: 'system: channel feed' });
    short -= undone;
  }
  const loan = S.loanByBid.get(bid);
  if (short <= 0 || !loan) return;
  const row = addRow(S, loan, 'recovery', { due: S.cur + 7, from: S.cur, principal: short });
  loan.total += short;
  S.ledger.post({ day: S.cur, reason: 'CREDIT_SHORTFALL_DUE', params: { bid, amount: short, tid: t.tid, ch: t.ch, payDay: row.due }, lines: [{ acct: '1200', sub: bid, dr: short }, { acct: '2000', sub: bid, cr: short }], src: [...src, row.id], actor: 'system: channel feed' });
}

export const bankKey = (bl: BankLine) => bl.key ?? bl.id;
function onBank(S: State, bl: BankLine) {
  S.bankById.set(bl.id, bl);
  if (S.seenBank.has(bankKey(bl))) { S.ignored.push(bl); return; }
  S.seenBank.add(bankKey(bl));
  S.accepted++;
  // A channel paying back a shortfall it was claimed for: reference CLAIM-<batch id>. More than is owed is not a claim payment.
  const cm = /^CLAIM-(.+)$/.exec(bl.ref || '');
  if (cm) {
    const claim = S.exById.get('EX-SHT-' + cm[1]);
    if (claim && claim.kind === 'settlement_short' && claim.status !== 'resolved' && bl.amount <= claimLeft(claim)) {
      recoverClaim(S, claim, bl.amount, '1000', { src: [bl.id], by: SYS, line: bl.id, ref: bl.id });
      return;
    }
  }
  let b: Batch | undefined;
  if (/^(EP|JC|CA)-SETL-\d{4}-\d{2}-\d{2}(-\d+)?$/.test(bl.ref)) b = S.batches.get(bl.ref);
  else {
    const m = /^RAAST-([A-Za-z0-9]+)(-\d+)?$/.exec(bl.ref || '');
    if (m) b = S.batches.get('RA-' + m[1] + (m[2] || ''));
  }
  // A batch that holds only clawbacks can't be settled by a bank credit; such a credit is held like any unknown deposit.
  if (b && !b.settled && b.gross - b.clawback > 0) return settleBatch(S, b, bl);
  const t = newTxn({ tid: bl.id, ch: 'BR', day: bl.day, min: bl.min, amount: bl.amount, phone: null, name: null, ref: bl.narration, status: 'success', failReason: null, rawId: bl.id, settled: true, settleDay: bl.day });
  S.txns.set(t.tid, t);
  S.txnList.push(t);
  hold(S, t, '1000', 'unexpected_deposit', { lineId: bl.id });
}
function settleBatch(S: State, b: Batch, bl: BankLine) {
  const fee = Math.round((b.gross * CH[b.ch].bps) / 10000);
  const expectedNet = b.gross - fee - b.clawback;
  const diff = expectedNet - bl.amount;
  const lines: { acct: AcctCode; dr?: number; cr?: number }[] = [{ acct: '1000', dr: bl.amount }];
  if (fee) lines.push({ acct: '5000', dr: fee });
  if (diff > 0) lines.push({ acct: '1300', dr: diff });
  lines.push({ acct: CLR[b.ch as PayCh], cr: b.gross - b.clawback });
  if (diff < 0) lines.push({ acct: '2100', cr: -diff });
  const reason = diff > 0 ? 'SETTLEMENT_SHORT' : diff < 0 ? 'SETTLEMENT_OVER' : 'SETTLEMENT';
  const e = S.ledger.post({ day: S.cur, reason, params: { batch: b.id, ch: b.ch, batchDay: b.day, count: b.txns.length, gross: b.gross, fee, bps: CH[b.ch].bps, clawback: b.clawback, net: bl.amount, expectedNet, diff, line: bl.id }, lines, src: [b.id, bl.id], actor: SYS });
  // A settlement that was flagged as missing closes that review item.
  const missing = b.exId ? S.exById.get(b.exId) : undefined;
  if (missing && missing.kind === 'missing_deposit' && missing.status !== 'resolved') {
    missing.status = 'resolved';
    missing.resolution = { action: 'auto', je: e.id, note: 'Settlement arrived late, in bank line ' + bl.id, by: 'system', day: S.cur };
  }
  Object.assign(b, { settled: true, settleDay: bl.day, received: bl.amount, fee, expectedNet, diff, lineId: bl.id, entry: e.id });
  for (const tid of b.txns) { const t = S.txns.get(tid)!; t.settled = true; t.settleDay = bl.day; }
  if (diff > 0) b.exId = addEx(S, { id: 'EX-SHT-' + b.id, kind: 'settlement_short', key: b.id, batch: b.id, day: S.cur, amount: diff, ch: b.ch }).id;
  if (diff < 0) b.exId = addEx(S, { id: 'EX-OVR-' + b.id, kind: 'settlement_over', key: b.id, batch: b.id, day: S.cur, amount: -diff, ch: b.ch }).id;
}
/** Flag channel batches with no deposit two days after the payment day. Safe to call repeatedly. */
function detectMissing(S: State, asOf: number = S.today) {
  for (const b of S.batches.values()) {
    if (b.settled || b.late || b.ch === 'RA' || b.day + 2 > asOf || b.gross - b.clawback <= 0) continue;
    const fee = Math.round((b.gross * CH[b.ch].bps) / 10000);
    b.late = true;
    b.expectedNet = b.gross - fee - b.clawback;
    b.fee = fee;
    b.exId = addEx(S, { id: 'EX-MIS-' + b.id, kind: 'missing_deposit', key: b.id, batch: b.id, day: b.day + 2, amount: b.expectedNet, ch: b.ch }).id;
    for (const tid of b.txns) S.txns.get(tid)!.batchLate = true;
  }
}

/** How much of a claimed shortfall the channel still owes. */
export const claimLeft = (ex: Exception) => Math.max(0, ex.amount - (ex.recovered || 0));
/** Entry params without undefined values, so stored params stay compact. */
const clean = (p: EntryParams): EntryParams => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as EntryParams;

/** A channel paying back a claim: Dr Bank (or Suspense, when the money was held first) / Cr Claims on channels. */
function recoverClaim(S: State, claim: Exception, amount: number, debit: AcctCode, o: { src: string[]; by: string; ref: string; line?: string; note?: string }): Entry {
  const b = S.batches.get(claim.batch!)!;
  const left = claimLeft(claim) - amount;
  const e = S.ledger.post({
    day: S.cur, reason: 'CLAIM_RECOVERED', params: clean({ batch: b.id, ch: b.ch, batchDay: b.day, amount, diff: claim.amount, left, line: o.line, claim: claim.id, note: o.note }),
    lines: [{ acct: debit, dr: amount }, { acct: '1300', cr: amount }], src: [b.id, ...o.src, claim.id], actor: o.by,
  });
  claim.recovered = (claim.recovered || 0) + amount;
  (claim.recoveredBy ??= []).push(o.ref);
  if (left === 0) resolveEx(S, claim, 'recovered', e.id, CH[b.ch].name + ' paid the whole shortfall back', o.by, S.cur);
  return e;
}
/** A refund, or money owed back to a channel, waiting to be paid out of the bank. */
function openPayable(S: State, o: { key: string; tid?: string; batch?: string; bid: string | null; amount: number; ch: Ch; from: string; day: number }) {
  // A refund cancelled and decided again gets its own item.
  let id = 'EX-PAY-' + o.key;
  for (let k = 2; S.exById.has(id); k++) {
    if (S.exById.get(id)!.status !== 'resolved') return;
    id = 'EX-PAY-' + o.key + '-' + k;
  }
  addEx(S, { id, kind: 'refund_payable', key: o.key, day: o.day, amount: o.amount, bid: o.bid, ch: o.ch, from: o.from, ...(o.tid ? { tid: o.tid } : {}), ...(o.batch ? { batch: o.batch } : {}) });
}

/** Withdraw a refund that hasn't been paid out. The money goes back to where it was before the decision. */
function cancelRefund(S: State, ex: Exception, day: number, by: string, reason?: string) {
  const original = ex.from && ex.from !== 'credit' ? S.exById.get(ex.from) : undefined;
  const t = ex.tid ? S.txns.get(ex.tid) : undefined;
  if (ex.from === 'credit') {
    const e = S.ledger.post({ day, reason: 'CREDIT_REFUND_CANCELLED', params: clean({ bid: ex.bid, amount: ex.amount, note: reason }), lines: [{ acct: '2200', sub: ex.bid, dr: ex.amount }, { acct: '2000', sub: ex.bid, cr: ex.amount }], src: [ex.id], actor: by });
    resolveEx(S, ex, 'cancel', e.id, 'Refund cancelled; the money is back in the borrower’s credit', by, day, reason);
    return;
  }
  if (!original || (t ? t.state !== 'refund_due' : original.kind !== 'settlement_over')) return;
  const e = S.ledger.post({
    day, reason: 'REFUND_CANCELLED', params: clean({ tid: t?.tid, batch: ex.batch, ch: ex.ch, amount: ex.amount, bid: ex.bid ?? null, payDay: t?.day, note: reason }),
    lines: [{ acct: '2200', sub: ex.bid ?? null, dr: ex.amount }, { acct: '2100', cr: ex.amount }], src: [t?.tid ?? ex.batch!, ex.id], actor: by,
  });
  resolveEx(S, ex, 'cancel', e.id, 'Refund cancelled; the money is back in suspense for review', by, day, reason);
  // The money is unexplained again, so it needs a review item again.
  let id = original.id + '-R';
  for (let k = 2; S.exById.has(id); k++) id = original.id + '-R' + k;
  const { resolution: _r, claim: _c, status: _s, ...rest } = original;
  void _r; void _c; void _s;
  addEx(S, { ...rest, id, day });
  if (t) { t.state = 'held'; t.exId = id; t.entries.push(e.id); }
  else { const b = S.batches.get(ex.batch!); if (b) b.exId = id; }
}

/* ---------------- Ops decisions and borrower reports ---------------- */
function applyAction(S: State, a: Action) {
  if (a.type === 'service') { serviceLoan(S, a); return; }
  const TODAY = a.at ?? S.today;
  const OPS_BY = a.by || OPS;
  const reason = typeof a.note === 'string' && a.note.trim() ? a.note.trim().slice(0, 200) : undefined;
  S.cur = TODAY;
  if (a.type === 'report') { addReport(S, a, TODAY); return; }
  const ex = S.exById.get(a.exId);
  if (!ex || ex.status === 'resolved') return;
  if (a.type === 'cancel_refund') {
    if (ex.kind === 'refund_payable') cancelRefund(S, ex, TODAY, OPS_BY, reason);
  } else if (a.type === 'apply') {
    const t = ex.tid ? S.txns.get(ex.tid) : undefined;
    if (!t || t.state !== 'held' || !S.bById.has(a.bid)) return;
    t.borrowerId = a.bid; t.rule = 'Ops review'; t.conf = 1;
    const e = applyPayment(S, t, a.bid, '2100', OPS_BY, 'SUSPENSE_APPLIED', clean({ kind: ex.kind, note: reason }));
    t.state = 'applied';
    resolveEx(S, ex, 'apply', e.id, 'Applied to ' + S.bById.get(a.bid)!.name, OPS_BY, TODAY, reason);
  } else if (a.type === 'refund') {
    const t = ex.tid ? S.txns.get(ex.tid) : undefined;
    if (!t || t.state !== 'held') return;
    const bid = t.borrowerId || null;
    const e = S.ledger.post({ day: TODAY, reason: 'REFUND_DUE', params: clean({ tid: t.tid, ch: t.ch, amount: t.amount, payDay: t.day, bid, note: reason }), lines: [{ acct: '2100', dr: t.amount }, { acct: '2200', sub: bid, cr: t.amount }], src: [t.tid, ex.id], actor: OPS_BY });
    t.entries.push(e.id);
    t.state = 'refund_due';
    resolveEx(S, ex, 'refund', e.id, 'Marked for refund to sender', OPS_BY, TODAY, reason);
    openPayable(S, { key: t.tid, tid: t.tid, bid, amount: t.amount, ch: t.ch, from: ex.id, day: TODAY });
  } else if (a.type === 'accept_fee') {
    const b = ex.batch ? S.batches.get(ex.batch) : undefined;
    const left = claimLeft(ex);
    if (!b || ex.kind !== 'settlement_short' || left <= 0) return;
    const e = S.ledger.post({ day: TODAY, reason: 'FEE_ACCEPTED', params: clean({ batch: b.id, ch: b.ch, batchDay: b.day, diff: left, note: reason }), lines: [{ acct: '5000', dr: left }, { acct: '1300', cr: left }], src: [b.id, ex.id], actor: OPS_BY });
    resolveEx(S, ex, 'accept_fee', e.id, 'Accepted as an extra channel fee', OPS_BY, TODAY, reason);
  } else if (a.type === 'claim') {
    if (ex.status === 'claimed') return;
    ex.status = 'claimed';
    ex.claim = { day: TODAY, by: OPS_BY, ...(reason ? { reason } : {}) };
    S.notes.push({ day: TODAY, by: OPS_BY, ex: ex.id, text: 'Claim raised with ' + (ex.ch ? CH[ex.ch].name : 'channel') + (reason ? ': ' + reason : '') });
  } else if (a.type === 'ack') {
    // A shortfall still claimed, or a refund still owed, can only be closed by moving the money.
    if (ex.kind === 'settlement_short' || ex.kind === 'refund_payable') return;
    resolveEx(S, ex, 'ack', null, ex.kind === 'reversal' ? 'Borrower notified by SMS' : 'Checked by ops', OPS_BY, TODAY, reason);
  } else if (a.type === 'return') {
    const b = ex.batch ? S.batches.get(ex.batch) : undefined;
    if (!b || ex.kind !== 'settlement_over') return;
    const e = S.ledger.post({ day: TODAY, reason: 'CHANNEL_RETURN_DUE', params: clean({ batch: b.id, ch: b.ch, batchDay: b.day, amount: ex.amount, note: reason }), lines: [{ acct: '2100', dr: ex.amount }, { acct: '2200', cr: ex.amount }], src: [b.id, ex.id], actor: OPS_BY });
    resolveEx(S, ex, 'return', e.id, 'Owed back to ' + CH[b.ch].name, OPS_BY, TODAY, reason);
    openPayable(S, { key: b.id, batch: b.id, bid: null, amount: ex.amount, ch: b.ch, from: ex.id, day: TODAY });
  } else if (a.type === 'recover') {
    const claim = S.exById.get(a.claim);
    if (!claim || claim.kind !== 'settlement_short' || claim.status === 'resolved') return;
    if (ex.kind === 'unexpected_deposit') {
      const t = ex.tid ? S.txns.get(ex.tid) : undefined;
      if (!t || t.state !== 'held' || t.amount > claimLeft(claim)) return;
      const e = recoverClaim(S, claim, t.amount, '2100', { src: [t.tid, ex.id], by: OPS_BY, line: t.tid, ref: t.tid, note: reason });
      t.entries.push(e.id);
      t.state = 'applied'; t.rule = 'Claim recovery'; t.conf = 1;
      resolveEx(S, ex, 'recover', e.id, CH[claim.ch ?? 'BR'].name + ' paying back claim ' + claim.id, OPS_BY, TODAY, reason);
    } else if (ex.kind === 'settlement_over' && ex.batch) {
      if (ex.ch !== claim.ch || ex.amount > claimLeft(claim)) return;
      const e = recoverClaim(S, claim, ex.amount, '2100', { src: [ex.batch, ex.id], by: OPS_BY, ref: ex.id, note: reason });
      resolveEx(S, ex, 'recover', e.id, 'Offset against claim ' + claim.id, OPS_BY, TODAY, reason);
    }
  } else if (a.type === 'paid') {
    if (ex.kind !== 'refund_payable') return;
    const t = ex.tid ? S.txns.get(ex.tid) : undefined;
    const b = ex.batch ? S.batches.get(ex.batch) : undefined;
    const ref = typeof a.ref === 'string' && a.ref.trim() ? a.ref.trim().slice(0, 60) : undefined;
    const e = S.ledger.post({
      day: TODAY, reason: 'REFUND_PAID',
      params: clean({ tid: t?.tid, ch: ex.ch, amount: ex.amount, bid: ex.bid ?? null, payDay: t?.day, batch: b?.id, batchDay: b?.day, payRef: ref, note: reason }),
      lines: [{ acct: '2200', sub: ex.bid ?? null, dr: ex.amount }, { acct: '1000', cr: ex.amount }], src: [t?.tid ?? b?.id, ex.id].filter((x): x is string => !!x), actor: OPS_BY,
    });
    if (t) { t.entries.push(e.id); t.state = 'refunded'; }
    resolveEx(S, ex, 'paid', e.id, 'Paid out' + (ref ? ', reference ' + ref : ''), OPS_BY, TODAY, reason);
  }
}
function resolveEx(S: State, ex: Exception, action: string, je: string | null, note: string, by: string, day: number, reason?: string) {
  ex.status = 'resolved';
  ex.resolution = { action, je, note, by, day, ...(reason ? { reason } : {}) };
  for (const r of S.exceptions) {
    if (r.kind === 'borrower_report' && r.linked === ex.id && r.status !== 'resolved') {
      r.status = 'resolved';
      r.resolution = { action: 'linked', je, note: 'Resolved with ' + ex.id, by, day };
    }
  }
}
function addReport(S: State, a: Extract<Action, { type: 'report' }>, TODAY: number) {
  const tid = String(a.tid || '').trim().toUpperCase();
  // Two reports filed at the same moment can carry the same number. Only a true repeat is dropped.
  let id = 'EX-RPT-' + String(a.n).padStart(3, '0');
  for (let n = a.n + 1; S.exById.has(id); n++) {
    const prior = S.exById.get(id)!;
    if (prior.bid === a.bid && prior.reportedTid === tid && prior.amount === a.amount) return;
    id = 'EX-RPT-' + String(n).padStart(3, '0');
  }
  const ex: Exception = { id, kind: 'borrower_report', key: id, day: TODAY, bid: a.bid, amount: a.amount, ch: a.ch, payDay: a.day, reportedTid: tid, tid: null, status: 'open' };
  const t = S.txns.get(tid);
  if (!t) ex.finding = 'not_found';
  else {
    ex.tid = t.tid;
    if (t.state === 'held') { ex.finding = 'held'; ex.linked = t.exId; }
    else if (t.state === 'applied' && t.borrowerId === a.bid) { ex.finding = 'already'; ex.status = 'resolved'; ex.resolution = { action: 'auto', je: null, note: 'Already applied to this borrower', by: 'system', day: TODAY }; }
    else if (t.state === 'applied') ex.finding = 'other';
    else if (t.state === 'failed') { ex.finding = 'failed'; ex.status = 'resolved'; ex.resolution = { action: 'auto', je: null, note: 'Failed at the channel; no money moved', by: 'system', day: TODAY }; }
    else if (t.state === 'pending') { ex.finding = 'pending'; ex.status = 'resolved'; ex.resolution = { action: 'auto', je: null, note: 'Still processing at the bank', by: 'system', day: TODAY }; }
    else ex.finding = t.state || 'unknown';
  }
  S.exceptions.push(ex);
  S.exById.set(id, ex);
  S.reports.push(ex);
}

/** Re-send every channel event and bank line through the same dedupe gates the pipeline uses. */
export function replayFiles(S: State) {
  const before = S.ledger.entries.length;
  let accepted = 0, rejected = 0;
  for (const re of S.raw) { if (S.seenRaw.has(re.key)) rejected++; else { accepted++; onRaw(S, re); } }
  for (const bl of S.bank) { if (S.seenBank.has(bankKey(bl))) rejected++; else { accepted++; onBank(S, bl); } }
  return { sent: S.raw.length + S.bank.length, accepted, rejected, newEntries: S.ledger.entries.length - before };
}
