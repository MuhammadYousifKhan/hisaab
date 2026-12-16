// Payment reminders by SMS or WhatsApp, only to borrowers who asked for them. The schedule thins out as a payment
// gets older so nobody is messaged every day, messages only go out in daytime, and each borrower gets at most one
// a day, claimed in the database before anything is sent.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Conn } from '@/lib/db/client';
import { loadState, type Loaded } from '@/lib/db/store';
import type { Lang, State } from '@/lib/engine/types';
import { fmtDate, fmtRs, iso, pktNow } from '@/lib/engine/util';

export type ReminderChannel = 'sms' | 'whatsapp';
export type ReminderKind = 'upcoming' | 'due' | 'overdue';
export interface Reminder { bid: string; kind: ReminderKind; amount: number; dueDay: number; daysLate: number }

/** Overdue reminders go 1, 3 and 7 days late, then weekly, and stop after this many days. */
export const LAST_OVERDUE_REMINDER = 60;
export const isOverdueReminderDay = (daysLate: number) => daysLate === 1 || daysLate === 3 || (daysLate >= 7 && daysLate <= LAST_OVERDUE_REMINDER && daysLate % 7 === 0);

/** The reminder a borrower should get today, if any. Credit already held is taken off the amount. */
export function reminderFor(S: State, bid: string, today = S.today): Reminder | null {
  const open = S.insts.filter(i => i.bid === bid && i.paid < i.amount);
  const credit = Math.max(0, -S.ledger.balance('2000', bid));
  const owedBy = (day: number) => Math.max(0, open.filter(i => i.due <= day).reduce((s, i) => s + i.amount - i.paid, 0) - credit);
  const make = (kind: ReminderKind, through: number, dueDay: number, daysLate = 0): Reminder | null => {
    const amount = owedBy(through);
    return amount > 0 ? { bid, kind, amount, dueDay, daysLate } : null;
  };
  const late = open.filter(i => i.due < today).map(i => i.due);
  if (late.length) {
    const oldest = Math.min(...late);
    if (isOverdueReminderDay(today - oldest)) return make('overdue', today, oldest, today - oldest);
  }
  if (open.some(i => i.due === today)) return make('due', today, today);
  if (open.some(i => i.due === today + 1)) return make('upcoming', today + 1, today + 1);
  return null;
}

export function reminderText(r: Reminder, lang: Lang): string {
  const amount = fmtRs(r.amount, lang), date = fmtDate(r.dueDay, lang, true);
  if (lang === 'ur') {
    const head = r.kind === 'overdue' ? `حساب: ${amount} کی ادائیگی ${date} سے باقی ہے۔` : r.kind === 'due' ? `حساب: ${amount} آج واجب ہیں۔` : `حساب: ${amount} ${date} کو واجب ہیں۔`;
    return head + ' اگر ادا کر چکے ہیں تو ایپ میں دیکھیں۔ یاد دہانیاں ایپ میں بند کی جا سکتی ہیں۔';
  }
  const head = r.kind === 'overdue' ? `${amount} has been overdue since ${date}.` : r.kind === 'due' ? `${amount} is due today.` : `${amount} is due on ${date}.`;
  return `Hisaab reminder: ${head} If you have already paid, check your account. You can turn reminders off in the app.`;
}

export function remindersConfigured() {
  return !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && (process.env.REMINDER_SECRET?.length ?? 0) >= 32);
}
export function reminderTokenOk(header: string | null) {
  const secret = process.env.REMINDER_SECRET;
  if (!secret || secret.length < 32 || !header?.startsWith('Bearer ')) return false;
  const a = Buffer.from(header.slice(7)), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Sending hours in Pakistan time, from REMINDER_HOURS such as "9-20". Anything unreadable means the default. */
export function sendingHours(value = process.env.REMINDER_HOURS): { from: number; to: number } {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec((value ?? '').trim());
  const from = m ? Number(m[1]) : NaN, to = m ? Number(m[2]) : NaN;
  return from >= 0 && to <= 24 && from < to ? { from, to } : { from: 9, to: 20 };
}
export const withinSendingHours = (minute: number, hours = sendingHours()) => minute >= hours.from * 60 && minute < hours.to * 60;

/* ---------------- Consent ---------------- */
export interface Preference { bid: string; channel: ReminderChannel | 'off'; lang: Lang }

export async function listPreferences(conn: Conn, bookId: number, bid?: string): Promise<Preference[]> {
  const r = await conn.db.execute(bid
    ? sql`SELECT borrower_id, channel, lang FROM reminder_preferences WHERE book_id = ${bookId} AND borrower_id = ${bid}`
    : sql`SELECT borrower_id, channel, lang FROM reminder_preferences WHERE book_id = ${bookId} ORDER BY borrower_id`);
  return r.rows.map(x => ({ bid: String(x.borrower_id), channel: String(x.channel) as Preference['channel'], lang: x.lang === 'ur' ? 'ur' : 'en' }));
}

/** The borrower's current choice, plus a permanent record of every change they made. */
export async function savePreference(conn: Conn, bookId: number, p: Preference, source: string): Promise<void> {
  await conn.db.transaction(async tx => {
    await tx.execute(sql`INSERT INTO reminder_preferences (book_id, borrower_id, channel, lang, consent) VALUES (${bookId}, ${p.bid}, ${p.channel}, ${p.lang}, ${source})
      ON CONFLICT (book_id, borrower_id) DO UPDATE SET channel = EXCLUDED.channel, lang = EXCLUDED.lang, consent = EXCLUDED.consent, updated_at = now()`);
    await tx.execute(sql`INSERT INTO reminder_consent_log (book_id, borrower_id, channel, lang, source) VALUES (${bookId}, ${p.bid}, ${p.channel}, ${p.lang}, ${source})`);
  });
}

/* ---------------- Preview and delivery ---------------- */
export interface PlannedReminder extends Reminder { name: string; channel: ReminderChannel; lang: Lang; text: string }

/** What would go out today. Reads only: nothing is claimed or sent, so it works with no provider set up. */
export async function previewReminders(L: Loaded): Promise<PlannedReminder[]> {
  const out: PlannedReminder[] = [];
  for (const p of await listPreferences(L.conn, L.book.id)) {
    const b = L.S.bById.get(p.bid), r = p.channel !== 'off' ? reminderFor(L.S, p.bid) : null;
    if (b && r && p.channel !== 'off') out.push({ ...r, name: b.name, channel: p.channel, lang: p.lang, text: reminderText(r, p.lang) });
  }
  return out;
}

const senderFor = (channel: ReminderChannel) => (channel === 'whatsapp' ? (process.env.TWILIO_WHATSAPP_CONTENT_SID ? process.env.TWILIO_WHATSAPP_FROM : undefined) : process.env.TWILIO_SMS_FROM);

async function deliver(L: Loaded, key: string, plan: PlannedReminder, from: string): Promise<'accepted' | 'failed' | 'unknown'> {
  const update = (status: string, providerId: string | null, error: string | null) =>
    L.conn.db.execute(sql`UPDATE reminder_deliveries SET status = ${status}, provider_id = ${providerId}, error = ${error}, kind = ${plan.kind}, body = ${plan.text}, updated_at = now() WHERE key = ${key}`);
  const phone = '+92' + L.S.bById.get(plan.bid)!.phone.replace(/^0/, '');
  const form = new URLSearchParams({ To: (plan.channel === 'whatsapp' ? 'whatsapp:' : '') + phone, From: from });
  if (plan.channel === 'whatsapp') {
    // WhatsApp sends only approved templates. A separate overdue template can word late payments properly.
    form.set('ContentSid', (plan.kind === 'overdue' && process.env.TWILIO_WHATSAPP_OVERDUE_CONTENT_SID) || process.env.TWILIO_WHATSAPP_CONTENT_SID!);
    form.set('ContentVariables', JSON.stringify({ '1': fmtRs(plan.amount), '2': iso(plan.dueDay) }));
  } else form.set('Body', plan.text);
  const base = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
  if (base?.startsWith('https://')) form.set('StatusCallback', base + '/api/reminders/status');
  try {
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(process.env.TWILIO_ACCOUNT_SID!)}/Messages.json`, {
      method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(process.env.TWILIO_ACCOUNT_SID + ':' + process.env.TWILIO_AUTH_TOKEN).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form, signal: AbortSignal.timeout(15000),
    });
    const data = (await response.json()) as { sid?: string; code?: number };
    const ok = response.ok && typeof data.sid === 'string';
    await update(ok ? 'accepted' : 'failed', data.sid ?? null, ok ? null : 'Provider refused the message (' + response.status + (data.code ? ', code ' + data.code : '') + ')');
    return ok ? 'accepted' : 'failed';
  } catch {
    // The request may or may not have reached the provider, so it is never retried by itself.
    await update('unknown', null, 'No clear answer from the provider. Check its logs before sending again.');
    return 'unknown';
  }
}

export interface SendSummary { configured: boolean; accepted: number; skipped: number; failed: number; unknown: number; held?: 'outside_hours' | 'simulated_date' }

/** One reminder per borrower per day. Claim before sending; uncertain sends are never retried automatically. */
export async function sendDueReminders(loaded?: Loaded, options: { enforceHours?: boolean; now?: { min: number } } = {}): Promise<SendSummary> {
  const none = { accepted: 0, skipped: 0, failed: 0, unknown: 0 };
  if (!remindersConfigured()) return { configured: false, ...none };
  if (options.enforceHours && !withinSendingHours((options.now ?? pktNow()).min)) return { configured: true, ...none, held: 'outside_hours' };
  const L = loaded ?? (await loadState());
  // A book whose date the simulator moved would remind people about days that haven't happened.
  if (L.book.clockOffset !== 0) return { configured: true, ...none, held: 'simulated_date' };
  const sum: SendSummary = { configured: true, ...none };
  for (const plan of await previewReminders(L)) {
    const from = senderFor(plan.channel);
    if (!from) { sum.skipped++; continue; }
    const key = `${L.book.id}:${plan.bid}:${L.S.today}`;
    const claim = await L.conn.db.execute(sql`INSERT INTO reminder_deliveries (key, book_id, borrower_id, channel, status, kind, body) VALUES (${key}, ${L.book.id}, ${plan.bid}, ${plan.channel}, 'sending', ${plan.kind}, ${plan.text}) ON CONFLICT DO NOTHING RETURNING key`);
    if (!claim.rows.length) { sum.skipped++; continue; }
    // Recheck consent immediately before contacting the provider.
    const [consent] = await listPreferences(L.conn, L.book.id, plan.bid);
    if (consent?.channel !== plan.channel) {
      await L.conn.db.execute(sql`UPDATE reminder_deliveries SET status = 'cancelled', updated_at = now() WHERE key = ${key}`);
      sum.skipped++; continue;
    }
    sum[await deliver(L, key, plan, from)]++;
  }
  return sum;
}

/** Send again a reminder the provider clearly refused. Uncertain ones are never offered for retry. */
export async function retryReminder(L: Loaded, key: string): Promise<'accepted' | 'failed' | 'unknown' | 'not_retryable'> {
  if (!remindersConfigured() || L.book.clockOffset !== 0) return 'not_retryable';
  const claim = await L.conn.db.execute(sql`UPDATE reminder_deliveries SET status = 'sending', updated_at = now() WHERE key = ${key} AND book_id = ${L.book.id} AND status = 'failed' RETURNING borrower_id`);
  if (!claim.rows.length) return 'not_retryable';
  // The amount and consent are worked out again: either may have changed since the first try.
  const plan = (await previewReminders(L)).find(p => p.bid === String(claim.rows[0].borrower_id));
  const from = plan && senderFor(plan.channel);
  if (!plan || !from || !key.endsWith(':' + L.S.today)) {
    await L.conn.db.execute(sql`UPDATE reminder_deliveries SET status = 'cancelled', updated_at = now() WHERE key = ${key}`);
    return 'not_retryable';
  }
  return deliver(L, key, plan, from);
}

export interface Delivery { key: string; bid: string; channel: string; status: string; kind: string | null; body: string | null; error: string | null; at: Date }
export async function listDeliveries(conn: Conn, bookId: number, limit = 50): Promise<Delivery[]> {
  const r = await conn.db.execute(sql`SELECT key, borrower_id, channel, status, kind, body, error, created_at FROM reminder_deliveries WHERE book_id = ${bookId} ORDER BY created_at DESC LIMIT ${limit}`);
  return r.rows.map(x => ({ key: String(x.key), bid: String(x.borrower_id), channel: String(x.channel), status: String(x.status), kind: x.kind === null ? null : String(x.kind), body: x.body === null ? null : String(x.body), error: x.error === null ? null : String(x.error), at: new Date(String(x.created_at)) }));
}

/* ---------------- Delivery receipts from the provider ---------------- */
/** Twilio signs each callback: HMAC-SHA1 over the address it called plus every field in name order. */
export function twilioSignatureOk(url: string, params: URLSearchParams, signature: string | null, token = process.env.TWILIO_AUTH_TOKEN): boolean {
  if (!token || !signature) return false;
  const data = url + [...params.keys()].sort().map(k => k + params.getAll(k).join('')).join('');
  const want = Buffer.from(createHmac('sha1', token).update(data).digest('base64')), got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}

export async function recordDeliveryStatus(conn: Conn, providerId: string, status: string): Promise<boolean> {
  const next = status === 'delivered' || status === 'read' ? 'delivered' : status === 'failed' || status === 'undelivered' ? 'undelivered' : null;
  if (!next || !/^[A-Za-z0-9]{2,64}$/.test(providerId)) return false;
  // Callbacks can arrive out of order; once delivered, it stays delivered.
  const r = await conn.db.execute(sql`UPDATE reminder_deliveries SET status = ${next}, updated_at = now() WHERE provider_id = ${providerId} AND status IN ('accepted', 'undelivered') RETURNING key`);
  return r.rows.length > 0;
}
