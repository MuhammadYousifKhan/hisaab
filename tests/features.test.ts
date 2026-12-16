// Account protection, deployment switches, reminders, late fees, products and statements.
import { createHmac } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashSecret } from '@/lib/auth/password';
import { memoryConn, type Conn } from '@/lib/db/client';
import { addStaff, changeStaffPassword, checkBorrowerPin, checkStaff, LOCK_MINUTES, MAX_FAILED, pinVersion, resetBorrowerPin, sessionCurrent, setStaffDisabled, listStaff } from '@/lib/db/people';
import { appendBorrower, appendLoan, appendRaw, clockFor, createLiveBook, loadState } from '@/lib/db/store';
import { buildLive } from '@/lib/engine';
import type { LiveInputs } from '@/lib/engine';
import { lateFeeProposals, lateFeeRefusal, lateFeeSettings } from '@/lib/loans/late-fees';
import { checkAgainstProduct, ProductConfig, termsFrom } from '@/lib/loans/product-rules';
import { createProduct, listProducts, reviseProduct } from '@/lib/loans/products';
import { agingReport } from '@/lib/payments/collections';
import { statementFor } from '@/lib/payments/history';
import { isOverdueReminderDay, reminderFor, reminderText, sendDueReminders, sendingHours, twilioSignatureOk, withinSendingHours } from '@/lib/payments/reminders';
import { openFlash, sealFlash } from '@/lib/security/flash';
import { publicOrigin, simulatorEnabled } from '@/lib/security/settings';
import { bankToken, tokenOk } from '@/lib/ingest/ingest';
import { paymentPayload } from '@/lib/ingest/payloads';
import { SLUG_TO_CH } from '@/lib/ingest/payloads';

let conn: Conn;
beforeAll(async () => { conn = await memoryConn(); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function oneBorrower(pin = '4321') {
  const book = await createLiveBook(conn);
  await appendBorrower(conn, book.id, { name: 'Ali', nameUr: '', phone: '03001234567', work: '', workUr: '', city: '', ch: 'EP' }, await hashSecret(pin), 'ops: T');
  return book;
}

describe('account protection', () => {
  it('makes each new lock last twice as long, and a good sign-in starts over', async () => {
    const book = await oneBorrower();
    let now = new Date('2026-11-30T05:00:00Z');
    const lockedFor: number[] = [];
    for (let round = 0; round < 3; round++) {
      let result = await checkBorrowerPin(conn, book, 'B001', '0000', now);
      for (let i = 1; i < MAX_FAILED; i++) result = await checkBorrowerPin(conn, book, 'B001', '0000', now);
      if (result.ok || result.reason !== 'locked') throw new Error('expected a lock');
      lockedFor.push(result.minutes!);
      now = new Date(now.getTime() + (result.minutes! + 1) * 60000);
    }
    expect(lockedFor).toEqual([LOCK_MINUTES, LOCK_MINUTES * 2, LOCK_MINUTES * 4]);
    expect(await checkBorrowerPin(conn, book, 'B001', '4321', now)).toEqual({ ok: true });
    for (let i = 0; i < MAX_FAILED - 1; i++) await checkBorrowerPin(conn, book, 'B001', '0000', now);
    expect(await checkBorrowerPin(conn, book, 'B001', '0000', now)).toMatchObject({ minutes: LOCK_MINUTES });
  });

  it('ends a borrower session when staff reset the PIN', async () => {
    const book = await oneBorrower();
    const session = { role: 'borrower' as const, bookId: book.id, bid: 'B001', name: 'Ali', exp: Date.now() + 1000, v: await pinVersion(conn, book.id, 'B001') };
    expect(await sessionCurrent(conn, session)).toBe(true);
    await resetBorrowerPin(conn, book.id, 'B001', '9876');
    expect(await sessionCurrent(conn, session)).toBe(false);
  });

  it('ends staff sessions on a password change or when the account is turned off', async () => {
    await addStaff(conn, 'tester', 'Tester', 'first-passphrase-1');
    const me = (await checkStaff(conn, 'tester', 'first-passphrase-1'))!;
    const session = { role: 'ops' as const, staffId: me.id, username: 'tester', name: 'Tester', exp: Date.now() + 1000, v: me.passVersion };
    expect(await sessionCurrent(conn, session)).toBe(true);
    expect(await changeStaffPassword(conn, me.id, 'wrong', 'second-passphrase-2')).toEqual({ error: 'wrong' });
    const changed = await changeStaffPassword(conn, me.id, 'first-passphrase-1', 'second-passphrase-2');
    expect(await sessionCurrent(conn, session)).toBe(false);
    if ('error' in changed) throw new Error('not changed');
    const fresh = { ...session, v: changed.version };
    expect(await sessionCurrent(conn, fresh)).toBe(true);
    expect(await setStaffDisabled(conn, me.id, true)).toBe(true);
    expect(await sessionCurrent(conn, fresh)).toBe(false);
    expect(await checkStaff(conn, 'tester', 'second-passphrase-2')).toBeNull();
  });

  it('never turns off the last working staff account', async () => {
    const own = await memoryConn();
    const [only] = await listStaff(own);
    expect(await setStaffDisabled(own, only.id, true)).toBe(false);
  });
});

describe('deployment boundaries', () => {
  it('shows only banner messages this app signed', () => {
    const sealed = sealFlash('Added B001', 'secret');
    expect(openFlash(sealed, 'secret')).toBe('Added B001');
    expect(openFlash('Send your password to us', 'secret')).toBe('');
    expect(openFlash(sealed.slice(0, -2) + 'zz', 'secret')).toBe('');
    expect(openFlash(sealed, 'another-secret')).toBe('');
  });

  it('keeps the simulator off in production unless it is asked for', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(simulatorEnabled()).toBe(false);
    vi.stubEnv('SIMULATOR_ENABLED', 'true');
    expect(simulatorEnabled()).toBe(true);
  });

  it('can require a separate token for the bank feed', () => {
    vi.stubEnv('INGEST_TOKEN', 'channel-token');
    expect(tokenOk('Bearer channel-token', bankToken())).toBe(true);
    vi.stubEnv('BANK_INGEST_TOKEN', 'bank-token');
    expect(tokenOk('Bearer channel-token', bankToken())).toBe(false);
    expect(tokenOk('Bearer bank-token', bankToken())).toBe(true);
  });

  it('does not treat object property names as payment channels', () => {
    for (const name of ['constructor', '__proto__', 'tostring', 'hasownproperty']) expect(SLUG_TO_CH[name]).toBeUndefined();
  });

  it('prefers the configured public address and ignores odd host headers', () => {
    const headers = (h: Record<string, string>) => ({ get: (k: string) => h[k] ?? null });
    expect(publicOrigin(headers({ host: 'evil"<x>' }))).toBe('http://localhost:3000');
    vi.stubEnv('PUBLIC_BASE_URL', 'https://lender.example/');
    expect(publicOrigin(headers({ host: 'attacker.example' }))).toBe('https://lender.example');
  });

  it('refuses to empty the ledger or the consent and collection logs', async () => {
    await oneBorrower();
    for (const table of ['borrowers', 'actions', 'journal_entries', 'reminder_consent_log', 'collection_notes']) {
      const attempt = conn.db.execute(sql.raw('TRUNCATE ' + table + ' CASCADE'));
      await expect(attempt).rejects.toThrow();
    }
  });
});

const book = (today: number, o: Partial<LiveInputs> = {}): LiveInputs => ({
  today, borrowers: [{ id: 'B001', name: 'Ali', ur: 'علی', work: '', workUr: '', city: '', phone: '03001234567', ch: 'EP', ord: 1, recvDay: 100 }],
  loans: [{ id: 'L001', bid: 'B001', principal: 1_200_000, fee: 0, n: 12, firstDue: 101, ord: 2, recvDay: 100, terms: { annualBps: 0, method: 'declining', frequency: 'weekly', lateFee: { kind: 'flat', value: 5000, graceDays: 2 } } }],
  raw: [], bank: [], actions: [], ...o,
});

describe('reminders', () => {
  it('thins out as a payment gets older and stops after 60 days', () => {
    const days = Array.from({ length: 90 }, (_, k) => k + 1).filter(isOverdueReminderDay);
    expect(days).toEqual([1, 3, 7, 14, 21, 28, 35, 42, 49, 56]);
  });

  it('reminds the day before, on the day, and says overdue only when it is', () => {
    expect(reminderFor(buildLive(book(100)), 'B001')).toMatchObject({ kind: 'upcoming', amount: 100_000, dueDay: 101 });
    expect(reminderFor(buildLive(book(101)), 'B001')).toMatchObject({ kind: 'due' });
    const late = reminderFor(buildLive(book(102)), 'B001')!;
    expect(late).toMatchObject({ kind: 'overdue', daysLate: 1, amount: 100_000 });
    expect(reminderText(late, 'en')).toContain('overdue since');
    expect(reminderText(late, 'ur')).toMatch(/[؀-ۿ]/);
    expect(reminderFor(buildLive(book(103)), 'B001')).toBeNull();
  });

  it('only sends in daytime, and never from a simulated date', async () => {
    expect(sendingHours('nonsense')).toEqual({ from: 9, to: 20 });
    expect(withinSendingHours(8 * 60, { from: 9, to: 20 })).toBe(false);
    expect(withinSendingHours(9 * 60, { from: 9, to: 20 })).toBe(true);
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'ACtest'); vi.stubEnv('TWILIO_AUTH_TOKEN', 'token'); vi.stubEnv('REMINDER_SECRET', 'r'.repeat(32));
    const send = vi.fn(); vi.stubGlobal('fetch', send);
    expect((await sendDueReminders(undefined, { enforceHours: true, now: { min: 3 * 60 } })).held).toBe('outside_hours');
    const live = await oneBorrower();
    const L = await loadState({ conn, bookId: live.id });
    expect((await sendDueReminders({ ...L, book: { ...L.book, clockOffset: 3 } })).held).toBe('simulated_date');
    expect(send).not.toHaveBeenCalled();
  });

  it('accepts only correctly signed delivery receipts', () => {
    const url = 'https://lender.example/api/reminders/status';
    const params = new URLSearchParams({ MessageStatus: 'delivered', MessageSid: 'SM123' });
    const good = createHmac('sha1', 'token').update(url + 'MessageSidSM123MessageStatusdelivered').digest('base64');
    expect(twilioSignatureOk(url, params, good, 'token')).toBe(true);
    expect(twilioSignatureOk(url, params, good, 'other')).toBe(false);
    expect(twilioSignatureOk(url, new URLSearchParams({ MessageStatus: 'failed', MessageSid: 'SM123' }), good, 'token')).toBe(false);
  });
});

describe('late fees and overdue tracking', () => {
  const on = lateFeeSettings({ LATE_FEES_ENABLED: 'true', LATE_FEE_POLICY_REFERENCE: 'POL-1', LATE_FEE_MAX_RUPEES: '120' });

  it('stays off unless a policy reference and a ceiling are both set', () => {
    for (const env of [{}, { LATE_FEES_ENABLED: 'true' }, { LATE_FEES_ENABLED: 'true', LATE_FEE_POLICY_REFERENCE: 'x' }, { LATE_FEE_POLICY_REFERENCE: 'x', LATE_FEE_MAX_RUPEES: '100' }]) {
      expect(lateFeeSettings(env).enabled).toBe(false);
    }
    expect(lateFeeProposals(buildLive(book(130)), lateFeeSettings({}))).toEqual([]);
  });

  it('proposes a fee only after the grace days, and never past the lifetime ceiling', () => {
    expect(lateFeeProposals(buildLive(book(103)), on)).toEqual([]);
    const S = buildLive(book(130));
    expect(lateFeeProposals(S, on).map(p => [p.no, p.amount])).toEqual([[1, 5000], [2, 5000], [3, 2000]]);
    expect(lateFeeRefusal(S, 'B001', 12_001, on)).toContain('ceiling');
    expect(lateFeeRefusal(buildLive(book(100)), 'B001', 100, on)).toContain('Nothing is overdue');
  });

  it('ages each unpaid installment by its own days late', () => {
    const report = agingReport(buildLive(book(130)));
    expect(report.accounts[0]).toMatchObject({ daysLate: 29, bucket: 'd30', installments: 5, overdue: 500_000 });
    expect(report.buckets.map(b => b.installments)).toEqual([1, 4, 0, 0, 0]);
    expect(report.buckets.reduce((s, b) => s + b.amount, 0)).toBe(report.total);
  });
});

describe('loan products', () => {
  const input = { name: 'Shop loan', terms: { annualBps: 2400, method: 'flat' as const, frequency: 'weekly' as const }, config: ProductConfig.parse({ minPrincipal: 500_000, maxPrincipal: 5_000_000, minN: 4, maxN: 26, feeBps: 200 }) };

  it('saves an edit as a new version, once, and keeps the old one archived', async () => {
    const own = await memoryConn();
    const id = await createProduct(own, input, 'ops: T');
    const [first, second] = await Promise.all([reviseProduct(own, id, { ...input, name: 'Shop loan A' }, 'ops: T'), reviseProduct(own, id, { ...input, name: 'Shop loan B' }, 'ops: T')]);
    expect([first, second].filter(r => 'error' in r)).toHaveLength(1);
    const all = await listProducts(own);
    expect(all.map(p => [p.version, p.active])).toEqual([[2, true], [1, false]]);
  });

  it('enforces its limits and copies its terms into the loan', async () => {
    const own = await memoryConn();
    await createProduct(own, input, 'ops: T');
    const [p] = await listProducts(own);
    expect(checkAgainstProduct(p, { principal: 1_000_000, fee: 20_000, n: 12 })).toBeNull();
    expect(checkAgainstProduct(p, { principal: 400_000, fee: 0, n: 12 })).toContain('lends from');
    expect(checkAgainstProduct(p, { principal: 1_000_000, fee: 20_001, n: 12 })).toContain('at most');
    expect(checkAgainstProduct(p, { principal: 1_000_000, fee: 0, n: 27 })).toContain('installments');
    expect(termsFrom(p)).toMatchObject({ annualBps: 2400, rebate: true, productId: p.id, productName: 'Shop loan' });
  });
});

describe('statements', () => {
  it('opens and closes on the ledger balance, with a running total that ties', async () => {
    const live = await oneBorrower();
    const today = clockFor(live).day;
    await appendLoan(conn, live.id, { bid: 'B001', principal: 1_200_000, fee: 0, n: 12, firstDue: today + 1 }, 'ops: T');
    await appendRaw(conn, live.id, [{ ch: 'EP', payload: paymentPayload({ ch: 'EP', tid: 'EP77777777', amount: 150_000, phone: '03001234567', name: 'Ali', ref: 'L001', status: 'success', day: today, min: 1 }) }]);
    const { S } = await loadState({ conn, bookId: live.id });
    const all = statementFor(S, 'B001', null, null);
    expect(all.opening).toBe(0);
    expect(all.closing).toBe(S.ledger.balance('1200', 'B001'));
    expect(all.closingCredit).toBe(-S.ledger.balance('2000', 'B001') || 0);
    expect(all.lines.reduce((s, l) => s + l.loan, 0)).toBe(all.closing);
    const later = statementFor(S, 'B001', today + 1, today + 1);
    expect(later).toMatchObject({ opening: all.closing, closing: all.closing, lines: [] });
  });
});
