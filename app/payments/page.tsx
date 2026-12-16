import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import Metric, { Metrics } from '@/components/Metric';
import PageHeader from '@/components/PageHeader';
import Icon from '@/components/shell/Icon';
import { PAGE, PAYMENT_TABS } from '@/lib/ui/pages';
import { getSession, loadView } from '@/lib/auth/viewer';
import { agingReport } from '@/lib/payments/collections';
import { lateFeeHistory, lateFeeProposals, lateFeeSettings } from '@/lib/loans/late-fees';
import { listRefunds } from '@/lib/payments/history';
import CountUp from '@/components/motion/CountUp';
import Fees from './Fees';
import History from './History';
import Overdue from './Overdue';
import Refunds from './Refunds';
import Reminders from './Reminders';

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getSession())?.role === 'borrower' ? PAGE.myPayments : PAGE.payments };
}

export type SP = Record<string, string | string[] | undefined>;
type Tab = keyof typeof PAYMENT_TABS;

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const session = await getSession();
  if (!session) redirect('/login?next=/payments');
  const L = await loadView(session), { S } = L;
  const staff = session.role === 'ops';
  const bid = session.role === 'borrower' ? session.bid : null;
  const sp = await searchParams;
  const tabs: [Tab, number | null][] = [['history', null]];
  const aging = agingReport(S, bid);
  const refunds = listRefunds(S, bid);
  const due = refunds.filter(r => r.status === 'due');
  const settings = lateFeeSettings();
  if (staff) tabs.push(['overdue', aging.accounts.length || null]);
  tabs.push(['refunds', due.length || null]);
  if (staff) tabs.push(['fees', lateFeeProposals(S, settings).length || null]);
  tabs.push(['reminders', null]);
  const tab: Tab = tabs.find(t => t[0] === sp.tab)?.[0] ?? 'history';
  const records = staff ? S.txnList.length : S.txnList.filter(t => t.borrowerId === bid).length;

  return (
    <div className="page workspace">
      <PageHeader title={staff ? PAGE.payments : PAGE.myPayments} icon="payments"
        description={staff ? 'Receipts, statements, overdue installments, refunds and reminders.' : 'Your payments, receipts, statements and reminder choices.'}
        actions={staff
          ? <Link className="btn" href="/console?tab=intake"><Icon name="upload" size={18} />Add payments</Link>
          : <><a className="btn" href={'/api/statements/' + bid}><Icon name="download" size={18} />Statement PDF</a><a className="btn ghost" href={'/api/statements/' + bid + '?format=csv'}>Payments CSV</a></>} />

      <Metrics>
        <Metric label="Payment records" icon="payments" value={<CountUp value={records} />} note={staff ? 'From every channel' : 'On your account'} />
        <Metric label="Overdue balance" icon="clock" tone={aging.total ? 'crit' : 'good'} value={<CountUp value={aging.total} format="money" />} note={aging.total ? 'Past its due date' : 'Nothing is past due'} />
        <Metric label="Refunds awaiting payout" icon="refund" tone={due.length ? 'warn' : 'neutral'} value={<CountUp value={due.reduce((t, r) => t + r.amount, 0)} format="money" />} note={due.length + ' to pay out'} />
        {staff && <Metric label="Late fees recorded" icon="alert" tone="neutral" value={<CountUp value={lateFeeHistory(S).reduce((t, f) => t + f.amount, 0)} format="money" />} note={settings.enabled ? 'Late fees are on' : 'Late fees are off'} />}
      </Metrics>

      <nav className="seg" aria-label="Payment sections">
        {tabs.map(([k, count]) => (
          <Link key={k} href={'/payments?tab=' + k} aria-current={tab === k ? 'page' : undefined} scroll={false}>
            {PAYMENT_TABS[k]}{count !== null && <span className="count">{count}</span>}
          </Link>
        ))}
      </nav>

      {tab === 'history' && <History L={L} bid={bid} sp={sp} aging={aging} />}
      {tab === 'overdue' && staff && <Overdue L={L} aging={aging} />}
      {tab === 'refunds' && <Refunds L={L} bid={bid} refunds={refunds} />}
      {tab === 'fees' && staff && <Fees L={L} settings={settings} />}
      {tab === 'reminders' && <Reminders L={L} bid={bid} />}
    </div>
  );
}
