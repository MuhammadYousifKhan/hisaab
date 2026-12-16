'use client';
// The frame around every page. Staff get a sidebar (a slide-in menu on phones); borrowers and visitors get a top
// bar. Phones also get a tab bar along the bottom, within reach of a thumb.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import LogoMark from '@/components/Logo';
import ThemeToggle, { type Theme } from '@/components/ThemeToggle';
import TopNav from '@/components/TopNav';
import { PAGE } from '@/lib/ui/pages';
import Icon, { type IconName } from './Icon';

export interface ShellItem {
  href: string; label: string; icon: IconName;
  /** Other paths that belong to this item. */
  also?: string[];
  /** A count that needs attention, with what it counts for screen readers. */
  badge?: { count: number; what: string };
}
export interface ShellGroup { label: string; items: ShellItem[] }
export interface ShellProps {
  role: 'ops' | 'borrower' | 'public';
  groups: ShellGroup[];
  /** Items for the phone tab bar. */
  tabs: ShellItem[];
  user: { name: string; role: string } | null;
  signOut?: () => Promise<void>;
  theme: Theme;
  simulatedDate: string | null;
  children: ReactNode;
}

const within = (path: string, base: string) => (base === '/' ? path === '/' : path === base || path.startsWith(base + '/'));
export const isCurrent = (path: string, item: Pick<ShellItem, 'href' | 'also'>) => [item.href, ...(item.also ?? [])].some(base => within(path, base));
const initials = (name: string) => name.replace(/\(.*?\)/g, '').split(/\s+/).filter(Boolean).map(s => s[0]).slice(0, 2).join('').toUpperCase() || 'H';

function Brand() {
  return (
    <Link href="/" className="brand">
      <LogoMark size={32} className="brand-mark" />
      <span className="wordmark">Hisaab</span>
      <span className="wordmark-ur" lang="ur">حساب</span>
    </Link>
  );
}

function Account({ user, signOut }: { user: NonNullable<ShellProps['user']>; signOut: () => Promise<void> }) {
  return (
    <div className="account">
      <span className="account-avatar" aria-hidden="true">{initials(user.name)}</span>
      <span className="account-who"><b title={user.name}>{user.name}</b><small>{user.role}</small></span>
      <form action={signOut}>
        <button type="submit" className="icon-btn" aria-label="Sign out" title="Sign out"><Icon name="signout" size={18} /></button>
      </form>
    </div>
  );
}

function TabBar({ path, tabs, more }: { path: string; tabs: ShellItem[]; more?: ReactNode }) {
  return (
    <nav className="tabbar" aria-label="Quick links">
      {tabs.map(t => (
        <Link key={t.href} href={t.href} aria-current={isCurrent(path, t) ? 'page' : undefined}>
          <span className="tabbar-icon"><Icon name={t.icon} size={21} />{!!t.badge?.count && <i aria-hidden="true" />}</span>
          <span>{t.label}</span>
        </Link>
      ))}
      {more}
    </nav>
  );
}

export default function AppShell({ role, groups, tabs, user, signOut, theme, simulatedDate, children }: ShellProps) {
  const path = usePathname() || '/';
  const [open, setOpen] = useState(false);
  // Following a link closes the slide-in menu.
  const [seen, setSeen] = useState(path);
  if (seen !== path) { setSeen(path); setOpen(false); }
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); menuButton.current?.focus(); } };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);

  const date = simulatedDate && <span className="date-chip" title="The simulator has moved this book’s date forward"><Icon name="clock" size={14} />{simulatedDate} (simulated)</span>;

  if (role === 'ops' && user && signOut) {
    return (
      <div className="shell shell-side">
        <header className="mobile-bar">
          <button type="button" ref={menuButton} className="icon-btn" aria-label="Open menu" aria-expanded={open} aria-controls="side-menu" onClick={() => setOpen(true)}><Icon name="menu" /></button>
          <Brand />
        </header>
        {open && <div className="scrim" onClick={() => setOpen(false)} />}
        <aside className="side" id="side-menu" data-open={open}>
          <div className="side-top">
            <Brand />
            <button type="button" className="icon-btn side-close" aria-label="Close menu" onClick={() => setOpen(false)}><Icon name="close" size={18} /></button>
          </div>
          <nav aria-label="Main" className="side-nav">
            {groups.map(g => (
              <div key={g.label} className="side-group">
                <p>{g.label}</p>
                {g.items.map(i => (
                  <Link key={i.href} href={i.href} aria-current={isCurrent(path, i) ? 'page' : undefined} onClick={() => setOpen(false)}>
                    <Icon name={i.icon} size={19} />
                    <span>{i.label}</span>
                    {!!i.badge?.count && <em><span aria-hidden="true">{i.badge.count > 99 ? '99+' : i.badge.count}</span><span className="sr-only">, {i.badge.count} {i.badge.what}</span></em>}
                  </Link>
                ))}
              </div>
            ))}
          </nav>
          <div className="side-foot">
            {date}
            <div className="side-theme"><span>Appearance</span><ThemeToggle initial={theme} /></div>
            <Account user={user} signOut={signOut} />
          </div>
        </aside>
        <div className="shell-body">
          <main className="wrap" id="main-content">{children}</main>
        </div>
        <TabBar path={path} tabs={tabs} more={
          <button type="button" onClick={() => setOpen(true)}><span className="tabbar-icon"><Icon name="menu" size={21} /></span><span>Menu</span></button>
        } />
      </div>
    );
  }

  return (
    <div className="shell shell-top">
      <header className="topbar">
        <div className="topbar-in">
          <Brand />
          <TopNav items={groups.flatMap(g => g.items).map(i => ({ href: i.href, label: i.label, match: i.href, current: isCurrent(path, i) }))} />
          {date}
          <ThemeToggle initial={theme} />
          {user && signOut ? <Account user={user} signOut={signOut} /> : <Link className="btn sm top-signin" href="/login">{PAGE.signIn}</Link>}
        </div>
      </header>
      <main className="wrap" id="main-content">{children}</main>
      {role === 'public' && (
        <footer className="site-foot">
          <div>
            <Brand />
            <p>Repayments from every channel, matched to installments and bank deposits.</p>
          </div>
          <nav aria-label="Footer">
            <Link href="/">{PAGE.home}</Link><Link href="/calculator">{PAGE.calculator}</Link><Link href="/apply">{PAGE.apply}</Link><Link href="/login">{PAGE.signIn}</Link>
          </nav>
        </footer>
      )}
      <TabBar path={path} tabs={tabs} />
    </div>
  );
}
