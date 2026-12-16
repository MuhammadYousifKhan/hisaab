import type { Metadata, Viewport } from 'next';
import { Inter, JetBrains_Mono, Noto_Nastaliq_Urdu, Plus_Jakarta_Sans } from 'next/font/google';
import { cookies } from 'next/headers';
import Link from 'next/link';
import AppShell from '@/components/shell/AppShell';
import type { Theme } from '@/components/ThemeToggle';
import { getSession, viewBook } from '@/lib/auth/viewer';
import { clockFor } from '@/lib/db/store';
import { fmtDate } from '@/lib/engine';
import { navFor } from '@/lib/ui/nav';
import { signOut } from './login/actions';
import './globals.css';
import './ui.css';
import './theme.css';

const body = Inter({ subsets: ['latin'], variable: '--font-body', display: 'swap' });
const display = Plus_Jakarta_Sans({ subsets: ['latin'], variable: '--font-display', display: 'swap' });
const mono = JetBrains_Mono({ weight: ['400', '600'], subsets: ['latin'], variable: '--font-mono', display: 'swap' });
const urdu = Noto_Nastaliq_Urdu({ weight: ['400', '700'], subsets: ['arabic'], variable: '--font-urdu', display: 'swap', preload: false });

export const metadata: Metadata = {
  title: { default: 'Hisaab', template: '%s · Hisaab' },
  description: 'Repayments from every channel, matched to installments and bank deposits.',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const session = await getSession();
  const book = await viewBook(session);
  const stored = (await cookies()).get('hisaab_theme')?.value;
  const theme: Theme = stored === 'light' || stored === 'dark' ? stored : 'system';
  const nav = await navFor(session);
  const user = session ? { name: session.name, role: session.role === 'ops' ? 'Lender staff' : 'Borrower' } : null;
  return (
    <html lang="en" data-scroll-behavior="smooth" data-theme={theme === 'system' ? undefined : theme} className={[body.variable, display.variable, mono.variable, urdu.variable].join(' ')} suppressHydrationWarning>
      {/* Browser extensions (e.g. ColorZilla's cz-shortcut-listen) add attributes to <body> before React hydrates. */}
      <body suppressHydrationWarning>
        <a className="skip-link" href="#main-content">Skip to content</a>
        <AppShell role={session?.role ?? 'public'} groups={nav.groups} tabs={nav.tabs} user={user} signOut={session ? signOut : undefined} theme={theme}
          simulatedDate={book.clockOffset > 0 ? fmtDate(clockFor(book).day, 'en') : null}>
          {session?.role === 'ops' && session.weak && (
            <div className="banner warn" role="status">You’re signed in with the published starting password. <Link href="/settings#my-password">Change it</Link> before real use.</div>
          )}
          {children}
        </AppShell>
      </body>
    </html>
  );
}
