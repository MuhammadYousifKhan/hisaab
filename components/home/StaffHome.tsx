// Home for lender staff: the day's figures, what is waiting for a person, and the common jobs.
import Link from 'next/link';
import Metric, { Metrics, type Tone } from '@/components/Metric';
import CountUp from '@/components/motion/CountUp';
import PageHeader from '@/components/PageHeader';
import Icon, { type IconName } from '@/components/shell/Icon';
import { Pill } from '@/components/ui';
import type { OpsSession } from '@/lib/auth/viewer';
import { pendingCount } from '@/lib/db/applications';
import { loadState } from '@/lib/db/store';
import { CH } from '@/lib/engine/data';
import { dayName, fmtDate, fmtRs, pktNow } from '@/lib/engine/util';
import { kpis, txState } from '@/lib/engine/views';
import { agingReport } from '@/lib/payments/collections';
import { listRefunds } from '@/lib/payments/history';
import { simulatorEnabled } from '@/lib/security/settings';
import { DASHBOARD_TABS, PAGE } from '@/lib/ui/pages';

const greeting = (minute: number) => (minute < 12 * 60 ? 'Good morning' : minute < 17 * 60 ? 'Good afternoon' : 'Good evening');
const plural = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's');

export default async function StaffHome({ session }: { session: OpsSession }) {
  const { S, book, conn } = await loadState();
  const k = kpis(S);
  const aging = agingReport(S);
  const refunds = listRefunds(S).filter(r => r.status === 'due');
  const applications = await pendingCount(conn, book.id);
  const review = S.exceptions.filter(e => e.status !== 'resolved').length;
  const recent = S.txnList.slice().sort((a, b) => b.day - a.day || b.min - a.min).slice(0, 6);
  const first = session.name.replace(/\(.*?\)/g, '').trim().split(/\s+/)[0] || 'there';

  const waiting: { href: string; icon: IconName; tone: Tone; title: string; detail: string; count: number }[] = [
    { href: '/console', icon: 'alert', tone: 'crit', title: DASHBOARD_TABS.queue, detail: review ? fmtRs(k.suspense) + ' held until someone decides' : 'Nothing is waiting for a decision', count: review },
    { href: '/payments?tab=overdue', icon: 'clock', tone: 'crit', title: 'Overdue accounts', detail: aging.accounts.length ? fmtRs(aging.total) + ' past due' : 'Every account is up to date', count: aging.accounts.length },
    { href: '/borrowers#applications', icon: 'apply', tone: 'warn', title: 'Loan applications', detail: applications ? 'Waiting to be approved or declined' : 'No applications waiting', count: applications },
    { href: '/payments?tab=refunds', icon: 'refund', tone: 'warn', title: 'Refunds to pay out', detail: refunds.length ? fmtRs(refunds.reduce((t, r) => t + r.amount, 0)) + ' still payable' : 'No refunds are owed', count: refunds.length },
  ];
  const actions: { href: string; icon: IconName; title: string; hint: string }[] = [
    { href: '/borrowers#add-borrower', icon: 'users', title: 'Add a borrower', hint: 'Open an account with a PIN' },
    { href: '/loans?tab=issue', icon: 'plus', title: 'Issue a loan', hint: 'On a saved product' },
    { href: '/console?tab=intake', icon: 'upload', title: 'Add payments', hint: 'Agent file or bank statement' },
    { href: '/payments?tab=reminders', icon: 'bell', title: 'Check reminders', hint: 'See what goes out today' },
    { href: '/proof', icon: 'audit', title: 'Run the audit', hint: 'Check the books balance' },
    ...(simulatorEnabled() ? [{ href: '/simulate', icon: 'simulator' as IconName, title: 'Try the simulator', hint: 'Send test payments' }] : []),
  ];

  return (
    <div className="page">
      <PageHeader title={PAGE.home} icon="home" description={greeting(pktNow().min) + ', ' + first + '. Here is ' + dayName(S.today) + ' ' + fmtDate(S.today, 'en', true) + '.'}
        actions={<><Link className="btn ghost" href="/console"><Icon name="dashboard" size={18} />Open dashboard</Link><Link className="btn" href="/loans?tab=issue"><Icon name="plus" size={18} />Issue a loan</Link></>} />

      <Metrics>
        <Metric label="Collected in bank" icon="bank" tone="good" value={<CountUp value={k.bank} format="money" />} note={'Confirmed, after ' + fmtRs(k.fees) + ' in channel fees'} href="/console?tab=set" />
        <Metric label="Owed on loans" icon="wallet" value={<CountUp value={S.ledger.balance('1200')} format="money" />} note={plural(S.loans.length, 'loan account')} href="/loans" />
        <Metric label="Overdue" icon="clock" tone={aging.total ? 'crit' : 'good'} value={<CountUp value={aging.total} format="money" />} note={aging.accounts.length ? plural(aging.accounts.length, 'account') + ' behind' : 'Nothing past due'} href="/payments?tab=overdue" />
        <Metric label="On the way" icon="arrow" tone="neutral" value={<CountUp value={k.transit} format="money" />} note={k.overdueTransit ? fmtRs(k.overdueTransit) + ' of it is late' : 'From channels, not yet in the bank'} href="/console?tab=set" />
      </Metrics>

      <div className="home-columns">
        <section className="panel">
          <h2>Needs your attention</h2>
          <ul className="todo stagger">
            {waiting.map(w => (
              <li key={w.title}>
                <Link href={w.href} className={w.count ? w.tone : 'clear'}>
                  <span className="todo-icon"><Icon name={w.count ? w.icon : 'check'} /></span>
                  <span><b>{w.title}</b><small>{w.detail}</small></span>
                  <strong>{w.count}</strong>
                  <Icon name="arrow" size={17} className="go" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
        <section className="panel">
          <h2>Quick actions</h2>
          <div className="quick stagger">
            {actions.map(a => (
              <Link key={a.href} href={a.href}><span><Icon name={a.icon} size={19} /></span>{a.title}<small>{a.hint}</small></Link>
            ))}
          </div>
        </section>
      </div>

      <section className="panel">
        <div className="panel-head"><h2>Recent payments</h2><Link className="btn ghost sm" href="/payments">All payments</Link></div>
        {!recent.length ? (
          <div className="empty-state"><p>No payments yet. They appear here as they arrive by webhook or file upload.</p><Link className="btn sm" href="/console?tab=intake">Add payments</Link></div>
        ) : (
          <div className="tbl-wrap">
            <table className="stack">
              <thead><tr><th>Date</th><th>Borrower</th><th>Channel</th><th className="n">Amount</th><th>State</th></tr></thead>
              <tbody>
                {recent.map(t => {
                  const state = txState(t);
                  return (
                    <tr key={t.tid}>
                      <td className="nw s-date">{fmtDate(t.day)}</td>
                      <td className="s-who">{t.borrowerId && S.bById.has(t.borrowerId) ? S.bById.get(t.borrowerId)!.name : <span className="muted">Not matched yet</span>}</td>
                      <td className="nw s-ch">{CH[t.ch].name}</td>
                      <td className="n s-amt">{fmtRs(t.amount)}</td>
                      <td className="s-state"><Pill cls={state.cls} icon={state.icon}>{state.label}</Pill></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
