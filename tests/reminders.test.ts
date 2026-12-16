import { beforeAll, afterEach, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { memoryConn, type Conn } from '@/lib/db/client';
import { createLiveBook, appendBorrower, appendLoan, clockFor, loadState } from '@/lib/db/store';
import { hashSecret } from '@/lib/auth/password';
import { reminderTokenOk, sendDueReminders } from '@/lib/payments/reminders';

let conn: Conn;
beforeAll(async () => { conn = await memoryConn(); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('requires a strong independent scheduler secret', () => {
  vi.stubEnv('REMINDER_SECRET', 'short');
  expect(reminderTokenOk('Bearer short')).toBe(false);
  vi.stubEnv('REMINDER_SECRET', 'r'.repeat(32));
  expect(reminderTokenOk('Bearer ' + 'r'.repeat(32))).toBe(true);
  expect(reminderTokenOk('Bearer wrong')).toBe(false);
});

it('does not send anything when the provider is unconfigured', async () => {
  vi.stubEnv('TWILIO_ACCOUNT_SID', '');
  const send = vi.fn(); vi.stubGlobal('fetch', send);
  expect((await sendDueReminders()).configured).toBe(false);
  expect(send).not.toHaveBeenCalled();
});

it('claims reminder jobs uniquely and stores consent independently from the ledger', async () => {
  const book = await createLiveBook(conn), today = clockFor(book).day;
  await appendBorrower(conn, book.id, { name: 'Ali', nameUr: '', phone: '03001112222', work: '', workUr: '', city: '', ch: 'EP' }, await hashSecret('4321'), 'ops: Test');
  await appendLoan(conn, book.id, { bid: 'B001', principal: 1000000, fee: 0, n: 12, firstDue: today + 1 }, 'ops: Test');
  const before = await loadState({ conn, bookId: book.id });
  await conn.db.execute(sql`INSERT INTO reminder_preferences (book_id, borrower_id, channel, consent) VALUES (${book.id}, 'B001', 'sms', 'borrower self-service')`);
  const keys = await Promise.all(Array.from({ length: 5 }, () => conn.db.execute(sql`INSERT INTO reminder_deliveries (key, book_id, borrower_id, channel, status) VALUES ('unique-job', ${book.id}, 'B001', 'sms', 'sending') ON CONFLICT DO NOTHING RETURNING key`)));
  expect(keys.reduce((s, r) => s + r.rows.length, 0)).toBe(1);
  expect((await loadState({ conn, bookId: book.id })).S.ledger.entries).toEqual(before.S.ledger.entries);
  vi.stubEnv('TWILIO_ACCOUNT_SID', 'ACtest'); vi.stubEnv('TWILIO_AUTH_TOKEN', 'test');
  vi.stubEnv('TWILIO_SMS_FROM', '+15550000000'); vi.stubEnv('REMINDER_SECRET', 'r'.repeat(32));
  const send = vi.fn().mockResolvedValue(Response.json({ sid: 'SMtest' }, { status: 201 }));
  vi.stubGlobal('fetch', send);
  expect((await sendDueReminders(before)).accepted).toBe(1);
  expect((await sendDueReminders(before)).accepted).toBe(0);
  expect(send).toHaveBeenCalledTimes(1);
  expect(String(send.mock.calls[0][1].body)).toContain('To=%2B923001112222');
});
