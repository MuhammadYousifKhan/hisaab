// Local demo sign-ins, so both panels open without any setup: "Usman" for the lender console and "mehwish" for a
// borrower account, both with 1234.
//
// They work only under `npm run dev` on the built-in database. Never on a hosted one: a staff account written there
// from a developer's machine would also open the deployed console.
import { hashSecret } from '@/lib/auth/password';
import type { Conn } from './client';
import { addStaff } from './people';
import { appendBorrower, currentBook, type NewBorrower } from './store';

const SECRET = '1234';
const STAFF = { username: 'usman', name: 'Usman' };
const BORROWER_USERNAME = 'mehwish';
/** Borrowers sign in by mobile number, so the demo username stands for this made-up one. */
const BORROWER: NewBorrower = { name: 'Mehwish', nameUr: 'مہوش', phone: '03000000001', work: 'Demo borrower', workUr: '', city: 'Karachi', ch: 'JC' };

const enabled = () => process.env.NODE_ENV === 'development' && !process.env.DATABASE_URL;

/** The mobile number the demo borrower username stands for. Anything else comes back unchanged. */
export function demoLoginId(typed: string): string {
  return enabled() && typed.toLowerCase() === BORROWER_USERNAME ? BORROWER.phone : typed;
}

/** Create a demo account the first time someone signs in with it. One that already exists is left as it is. */
export async function ensureDemoAccount(conn: Conn, identity: string): Promise<void> {
  if (!enabled()) return;
  if (identity === STAFF.username) await addStaff(conn, STAFF.username, STAFF.name, SECRET);
  if (identity === BORROWER.phone) await appendBorrower(conn, (await currentBook(conn)).id, BORROWER, await hashSecret(SECRET), 'demo setup');
}
