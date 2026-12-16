import { beforeAll, describe, expect, it, vi } from 'vitest';
import { boundedJson } from '@/lib/ingest/body';
import { textPdf, csvCell } from '@/lib/documents/pdf';
import { signSession, verifySession } from '@/lib/auth/session';
import { safeNext } from '@/lib/auth/redirect';
import { allowAttempt } from '@/lib/auth/limit';
import { memoryConn, type Conn } from '@/lib/db/client';
import { createLiveBook, appendBorrower, appendLoan, loadState, clockFor, dbChecks } from '@/lib/db/store';
import { createApplication, approveApplication } from '@/lib/db/applications';
import { hashSecret } from '@/lib/auth/password';
import { sql } from 'drizzle-orm';

const viewer = vi.hoisted(() => ({ session: null as unknown, loaded: null as unknown }));
vi.mock('@/lib/auth/viewer', () => ({ getSession: async () => viewer.session, loadView: async () => viewer.loaded }));
import { GET } from '@/app/api/statements/[bid]/route';

let conn: Conn;
beforeAll(async () => { conn = await memoryConn(); });
describe('security boundaries', () => {
  it('rejects network-path and backslash redirects', () => {
    expect(safeNext('//example.com')).toBe('/');
    expect(safeNext('/\\example.com')).toBe('/');
    expect(safeNext('/console?tab=people')).toBe('/console?tab=people');
  });
  it('atomically limits concurrent attempts in the shared database', async () => {
    const attempts = await Promise.all(Array.from({ length: 12 }, () => allowAttempt(conn, 'concurrent', 5)));
    expect(attempts.filter(Boolean)).toHaveLength(5);
  });
  it('rejects tampered and expired sessions', () => {
    const s = { role: 'ops' as const, staffId: 1, username: 'staff', name: 'Staff', exp: 1000 };
    const token = signSession(s, 'secret');
    expect(verifySession(token, 'secret', 999)).toEqual(s);
    expect(verifySession(token, 'secret', 1000)).toBeNull();
    expect(verifySession(token + 'tampered', 'secret', 999)).toBeNull();
  });
  it('bounds streamed request bodies without trusting length headers', async () => {
    await expect(boundedJson(new Request('https://example.test', { method: 'POST', body: 'x'.repeat(500) }), 100)).rejects.toThrow('exceeds');
    expect(await boundedJson(new Request('https://example.test', { method: 'POST', body: '{"ok":true}' }))).toEqual({ ok: true });
  });
  it('requires authentication and borrower ownership for exports', async () => {
    viewer.session = null;
    expect((await GET(new Request('https://example.test'), { params: Promise.resolve({ bid: 'B001' }) })).status).toBe(401);
    viewer.session = { role: 'borrower', bid: 'B002', bookId: 1 };
    expect((await GET(new Request('https://example.test'), { params: Promise.resolve({ bid: 'B001' }) })).status).toBe(403);
  });
  it('escapes spreadsheet formula injection and paginates PDFs', () => {
    expect(csvCell('=HYPERLINK("bad")').startsWith('"\'=')).toBe(true);
    const pdf = Buffer.from(textPdf('Statement', Array.from({ length: 100 }, (_, i) => String(i)))).toString();
    expect(pdf).toContain('/Count 3');
    const offset = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(offset, offset + 4)).toBe('xref');
  });
});
describe('database changes', () => {
  it('stores interest terms and preserves all ledger checks on reload', async () => {
    const book = await createLiveBook(conn), firstDue = clockFor(book).day + 7;
    await appendBorrower(conn, book.id, { name: 'Ali', nameUr: '', phone: '03001234567', work: '', workUr: '', city: '', ch: 'EP' }, await hashSecret('4321'), 'ops: Test');
    await appendLoan(conn, book.id, { bid: 'B001', principal: 1000000, fee: 0, n: 12, firstDue, terms: { annualBps: 1200, method: 'declining', frequency: 'monthly' } }, 'ops: Test');
    const L = await loadState({ conn, bookId: book.id });
    expect(L.S.loans[0].terms?.frequency).toBe('monthly');
    expect((await dbChecks(L)).filter(c => !c.pass)).toEqual([]);
    viewer.session = { role: 'borrower', bid: 'B001', bookId: book.id }; viewer.loaded = L;
    const response = await GET(new Request('https://example.test'), { params: Promise.resolve({ bid: 'B001' }) });
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect((await response.text()).slice(0, 4)).toBe('%PDF');
  });
  it('rolls back the account if application approval cannot issue the loan', async () => {
    const book = await createLiveBook(conn);
    const application = await createApplication(conn, book.id, { name: 'Sara', phone: '03009998888', work: '', city: '', ch: 'EP', amount: 1000000, weeks: 12 }, await hashSecret('4321'));
    if ('error' in application) throw new Error(application.error);
    await expect(approveApplication(conn, book.id, application.id, { principal: 1000000, fee: 0, n: 12, firstDue: 0 }, 'ops: Test')).rejects.toThrow('rolled back');
    const r = await conn.db.execute(sql`SELECT count(*)::int AS n FROM borrowers WHERE book_id = ${book.id}`);
    expect(r.rows[0].n).toBe(0);
  });
});
