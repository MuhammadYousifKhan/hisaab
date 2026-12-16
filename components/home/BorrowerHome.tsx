// Home for a borrower: the balance, the next date that matters, and where to go.
import Link from 'next/link';
import PageHeader from '@/components/PageHeader';
import Icon, { type IconName } from '@/components/shell/Icon';
import { Pill } from '@/components/ui';
import { loadView } from '@/lib/auth/viewer';
import type { Session } from '@/lib/auth/session';
import { CH } from '@/lib/engine/data';
import { fmtDate, fmtRs } from '@/lib/engine/util';
import { borrowerSummary, txState } from '@/lib/engine/views';
import { PAGE } from '@/lib/ui/pages';

export default async function BorrowerHome({ session }: { session: Extract<Session, { role: 'borrower' }> }) {
  const { S } = await loadView(session);
  const s = borrowerSummary(S, session.bid);
  const mine = '/borrower/' + session.bid;
  const late = s.overdue.reduce((t, i) => t + i.amount - i.paid, 0);
  const pct = s.loan && s.loan.total > 0 ? Math.round((s.paid / s.loan.total) * 100) : 0;
  const links: { href: string; icon: IconName; title: string; hint: string; download?: boolean }[] = [
    { href: mine, icon: 'wallet', title: PAGE.myLoan, hint: 'Balance, terms and schedule' },
    { href: '/payments', icon: 'payments', title: PAGE.myPayments, hint: 'Receipts, refunds and reminders' },
    { href: mine + '?tab=help', icon: 'help', title: 'Report a payment', hint: 'If one isn’t showing' },
    { href: mine + '?tab=rec', icon: 'audit', title: 'My Record', hint: 'Share proof that you repay' },
    ...(s.loan ? [{ href: '/api/statements/' + session.bid, icon: 'download' as IconName, title: 'Download statement', hint: 'A PDF of your account', download: true }] : []),
    { href: mine + '?lang=ur', icon: 'chat', title: 'اردو', hint: 'See your loan in Urdu' },
  ];

  return (
    <div className="page">
      <PageHeader title={PAGE.home} icon="home" description={'Salam, ' + s.b.name.split(' ')[0] + '. Here is where your account stands today.'} />

      <div className="home-columns">
        <div className="page">
          {!s.loan ? (
            <section className="panel empty-state"><h2>No loan yet</h2><p>Your account is open. When the lender issues your loan, your schedule and payments appear here.</p></section>
          ) : (
            <section className="balance" aria-label="Loan balance">
              <span className="balance-label">{s.owed > 0 ? 'You still owe' : 'Your loan is fully repaid'}</span>
              <strong>{fmtRs(s.owed)}</strong>
              <div className="progress" role="img" aria-label={pct + '% of your loan is paid'}><span className="bar-fill" style={{ width: pct + '%' }} /></div>
              <div className="balance-row">
                <span>Paid so far<b>{fmtRs(s.paid)}</b></span>
                {s.next && <span>Next installment, {fmtDate(s.next.due)}<b>{fmtRs(s.next.amount - s.next.paid)}</b></span>}
                {late > 0 && <span>Overdue<b>{fmtRs(late)}</b></span>}
                {s.credit > 0 && <span>Saved credit<b>{fmtRs(s.credit)}</b></span>}
              </div>
              <Link className="btn" href={mine}>Open My Loan<Icon name="arrow" size={17} /></Link>
            </section>
          )}

          <section className="panel">
            <div className="panel-head"><h2>Recent payments</h2>{s.pays.length > 0 && <Link className="btn ghost sm" href="/payments">See all</Link>}</div>
            {!s.pays.length ? <div className="empty-state">No payments yet.</div> : s.pays.slice(0, 4).map(t => {
              const state = txState(t);
              return (
                <div className="product-row" key={t.tid}>
                  <div><b>{fmtRs(t.amount)}</b><p>{CH[t.ch].name} · {fmtDate(t.day, 'en', true)}</p></div>
                  <Pill cls={state.cls} icon={state.icon}>{state.label}</Pill>
                </div>
              );
            })}
          </section>
        </div>

        <section className="panel">
          <h2>Where to next</h2>
          <div className="quick stagger">
            {links.map(l => {
              const inner = <><span><Icon name={l.icon} size={19} /></span>{l.title}<small>{l.hint}</small></>;
              return l.download ? <a key={l.href} href={l.href} download>{inner}</a> : <Link key={l.href} href={l.href}>{inner}</Link>;
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
