import type { Metadata } from 'next';
import Link from 'next/link';
import Metric, { Metrics } from '@/components/Metric';
import CountUp from '@/components/motion/CountUp';
import PageHeader from '@/components/PageHeader';
import Icon from '@/components/shell/Icon';
import { loadView, requireOps } from '@/lib/auth/viewer';
import { pendingCount } from '@/lib/db/applications';
import { agingReport } from '@/lib/payments/collections';
import { PAGE } from '@/lib/ui/pages';
import People from './People';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: PAGE.borrowers };

export default async function BorrowersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireOps('/borrowers');
  const L = await loadView(session);
  const sp = await searchParams;
  const applications = await pendingCount(L.conn, L.book.id);
  const behind = agingReport(L.S).accounts.length;

  return (
    <div className="page">
      <PageHeader title={PAGE.borrowers} icon="users" description="Applications, accounts and sign-in PINs."
        actions={<><a className="btn ghost" href="#add-borrower"><Icon name="plus" size={18} />Add a borrower</a><Link className="btn" href="/loans?tab=issue"><Icon name="loans" size={18} />Issue a loan</Link></>} />
      <Metrics>
        <Metric label="Borrowers" icon="users" value={<CountUp value={L.S.borrowers.length} />} note="Accounts in this book" />
        <Metric label="With a loan" icon="wallet" tone="neutral" value={<CountUp value={L.S.loans.length} />} note={L.S.borrowers.length - L.S.loans.length + ' without one'} />
        <Metric label="Behind" icon="clock" tone={behind ? 'crit' : 'good'} value={<CountUp value={behind} />} note={behind ? 'Have a past-due installment' : 'Everyone is up to date'} />
        <Metric label="Applications" icon="apply" tone={applications ? 'warn' : 'neutral'} value={<CountUp value={applications} />} note="Waiting for a decision" />
      </Metrics>
      <div><People L={L} sp={sp} /></div>
    </div>
  );
}
