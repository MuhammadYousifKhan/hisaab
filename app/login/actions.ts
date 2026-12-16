'use server';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { allowAttempt, clearAttempts } from '@/lib/auth/limit';
import { expiresIn } from '@/lib/auth/session';
import type { FormKey } from '@/lib/content/forms';
import { clearSession, safeNext, setSession } from '@/lib/auth/viewer';
import { applicationFor } from '@/lib/db/applications';
import { DEFAULT_OPS, getConn } from '@/lib/db/client';
import { demoLoginId, ensureDemoAccount } from '@/lib/db/demo';
import { checkBorrowerPin, checkStaff, pinVersion } from '@/lib/db/people';
import { loadState } from '@/lib/db/store';
import { isMobile, normPhone } from '@/lib/engine';
import { clientIp } from '@/lib/security/settings';

/** error is a message key (shown in the viewer's language); m is minutes left on a lock. */
export type LoginState = { error?: FormKey; m?: number };

const wrong: LoginState = { error: 'lWrong' };
const Form = z.object({ id: z.string().trim().min(1).max(60), secret: z.string().min(1).max(200), next: z.string().max(300).optional(), lang: z.string().optional() });

/** One form for everyone: a mobile number and PIN opens a borrower's account; a username and password opens the console. */
export async function signIn(_prev: LoginState, fd: FormData): Promise<LoginState> {
  const p = Form.safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: 'lEmpty' };
  const id = demoLoginId(p.data.id);
  const phone = normPhone(id), borrower = isMobile(phone);
  const identity = borrower ? phone : id.toLowerCase();
  // Throttle before doing any work for the caller.
  const conn = await getConn();
  const ip = clientIp(await headers());
  if (ip && !(await allowAttempt(conn, 'login-ip:' + ip, 30, 900))) return { error: 'lStaffLocked', m: 15 };
  if (!(await allowAttempt(conn, 'login:' + identity))) return { error: 'lStaffLocked', m: 5 };
  // Borrower locks get longer each time; staff accounts get a daily ceiling instead.
  if (!borrower && !(await allowAttempt(conn, 'login-day:' + identity, 60, 86400))) return { error: 'lDayLocked' };
  await ensureDemoAccount(conn, identity);
  const L = await loadState({ conn });

  if (borrower) {
    const secret = p.data.secret.trim();
    if (!/^\d{4,6}$/.test(secret)) return wrong;
    const b = L.S.borrowers.find(x => normPhone(x.phone) === phone);
    if (!b) {
      // Not a borrower yet: an applicant with the right PIN learns where their application stands.
      const a = await applicationFor(conn, L.book.id, phone, secret);
      if (a?.status === 'pending') return { error: 'lPending' };
      if (a?.status === 'declined') return { error: 'lDeclined' };
      return wrong;
    }
    const r = await checkBorrowerPin(conn, L.book, b.id, secret);
    if (!r.ok) {
      if (r.reason === 'locked') return { error: 'lLocked', m: r.minutes };
      return wrong;
    }
    await clearAttempts(conn, 'login:' + identity);
    await setSession({ role: 'borrower', bookId: L.book.id, bid: b.id, name: b.name, exp: expiresIn(), v: await pinVersion(conn, L.book.id, b.id) });
    redirect('/borrower/' + b.id + (p.data.lang === 'ur' ? '?lang=ur' : ''));
  }

  const s = await checkStaff(conn, identity, p.data.secret);
  if (!s) return wrong;
  await clearAttempts(conn, 'login:' + identity);
  await clearAttempts(conn, 'login-day:' + identity);
  await setSession({ role: 'ops', staffId: s.id, username: s.username, name: s.name, exp: expiresIn(), v: s.passVersion, ...(p.data.secret === DEFAULT_OPS.password ? { weak: true } : {}) });
  const next = safeNext(p.data.next);
  redirect(next === '/' ? '/console' : next);
}

export async function signOut(): Promise<void> {
  await clearSession();
  redirect('/login');
}
