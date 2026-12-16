// The menu for each kind of viewer. Staff entries carry live counts of what is waiting for them.
import type { ShellGroup, ShellItem } from '@/components/shell/AppShell';
import type { Session } from '@/lib/auth/session';
import { pendingCount } from '@/lib/db/applications';
import { loadState } from '@/lib/db/store';
import { agingReport } from '@/lib/payments/collections';
import { simulatorEnabled } from '@/lib/security/settings';
import { PAGE } from './pages';

export interface Nav { groups: ShellGroup[]; tabs: ShellItem[] }

export async function navFor(session: Session | null): Promise<Nav> {
  const home: ShellItem = { href: '/', label: PAGE.home, icon: 'home' };
  if (!session) {
    const items: ShellItem[] = [home, { href: '/calculator', label: PAGE.calculator, icon: 'calculator' }, { href: '/apply', label: PAGE.apply, icon: 'apply' }];
    return { groups: [{ label: 'Menu', items }], tabs: [...items, { href: '/login', label: PAGE.signIn, icon: 'signin' }] };
  }
  if (session.role === 'borrower') {
    const items: ShellItem[] = [home, { href: '/borrower/' + session.bid, label: PAGE.myLoan, icon: 'wallet', also: ['/borrower'] }, { href: '/payments', label: PAGE.myPayments, icon: 'payments' }, { href: '/calculator', label: PAGE.calculator, icon: 'calculator' }];
    return { groups: [{ label: 'Menu', items }], tabs: items };
  }
  const { S, book, conn } = await loadState();
  const review = S.exceptions.filter(e => e.status !== 'resolved').length;
  const behind = agingReport(S).accounts.length;
  const applications = await pendingCount(conn, book.id);
  const dashboard: ShellItem = { href: '/console', label: PAGE.dashboard, icon: 'dashboard', badge: { count: review, what: 'items to review' } };
  const borrowers: ShellItem = { href: '/borrowers', label: PAGE.borrowers, icon: 'users', also: ['/borrower'], badge: { count: applications, what: 'applications waiting' } };
  const loans: ShellItem = { href: '/loans', label: PAGE.loans, icon: 'loans' };
  const payments: ShellItem = { href: '/payments', label: PAGE.payments, icon: 'payments', badge: { count: behind, what: 'accounts overdue' } };
  const groups: ShellGroup[] = [
    { label: 'Overview', items: [home, dashboard] },
    { label: 'Lending', items: [borrowers, loans, { href: '/calculator', label: PAGE.calculator, icon: 'calculator' }] },
    { label: 'Money', items: [payments] },
    {
      label: 'System',
      items: [{ href: '/proof', label: PAGE.audit, icon: 'audit' }, ...(simulatorEnabled() ? [{ href: '/simulate', label: PAGE.simulator, icon: 'simulator' } as ShellItem] : []), { href: '/settings', label: PAGE.settings, icon: 'settings' }],
    },
  ];
  return { groups, tabs: [home, dashboard, loans, payments] };
}
