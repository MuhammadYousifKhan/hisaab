import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import CopySummary from '@/components/CopySummary';
import PageHeader from '@/components/PageHeader';
import PersonaSelect from '@/components/PersonaSelect';
import ReportForm, { type ReportStrings } from '@/components/ReportForm';
import { Money, Pill } from '@/components/ui';
import { getSession, loadView, requireBorrowerView } from '@/lib/auth/viewer';
import { CH, REASON_UR, appliedInfo, borrowerSummary, countsInRecord, explain, fmtDate, fmtNum, fmtRs, hhmm } from '@/lib/engine';
import { nominalRates } from '@/lib/loans/calculate';
import { settlementQuote } from '@/lib/loans/schedule';
import { listRefunds } from '@/lib/payments/history';
import type { BorrowerSummary, Ch, Entry, Exception, Lang, State, Txn } from '@/lib/engine';
import { CITY_UR, parseLang, tr, ts, type StrKey } from '@/lib/i18n';
import { recordCode } from '@/lib/record';
import { publicOrigin } from '@/lib/security/settings';
import { PAGE } from '@/lib/ui/pages';

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getSession())?.role === 'ops' ? PAGE.borrowerView : PAGE.myLoan };
}

type Tab = 'home' | 'pay' | 'rec' | 'help';
const TABS: [Tab, StrKey][] = [['home', 'tabHome'], ['pay', 'tabPay'], ['rec', 'tabRec'], ['help', 'tabHelp']];

export default async function BorrowerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const lang = parseLang(sp.lang);
  const tab: Tab = (['home', 'pay', 'rec', 'help'] as const).find(x => x === sp.tab) ?? 'home';
  const bid = id.toUpperCase();
  const session = await requireBorrowerView(bid, '/borrower/' + bid);
  const { S, book } = await loadView(session);
  if (!S.bById.has(bid)) redirect(session.role === 'ops' ? '/borrower' : '/login');
  const staff = session.role === 'ops';
  const sum = borrowerSummary(S, bid);
  const b = sum.b, ur = lang === 'ur';
  const href = (o: { tab?: Tab; lang?: Lang; bid?: string }) => {
    const q = new URLSearchParams();
    const l = o.lang ?? lang, t = o.tab ?? tab;
    if (l === 'ur') q.set('lang', 'ur');
    if (t !== 'home') q.set('tab', t);
    const s = q.toString();
    return '/borrower/' + (o.bid ?? bid) + (s ? '?' + s : '');
  };
  const origin = publicOrigin(await headers());
  const ctx: Ctx = { S, sum, lang, href, bookId: book.id, verifyUrl: origin + '/verify/' + recordCode(book.id, bid) };

  return (
    <div className="page">
      <div className="b-head" dir={ur && !staff ? 'rtl' : 'ltr'} lang={ur && !staff ? 'ur' : 'en'}>
        <PageHeader title={staff ? PAGE.borrowerView : ur ? 'میرا قرض' : PAGE.myLoan}
          back={staff ? { href: '/borrowers', label: PAGE.borrowers } : undefined}
          description={staff ? 'What ' + b.name + ' sees after signing in.' : undefined} />
      </div>
      <div className="b-grid">
        <div className="phone-col">
          {staff && <PersonaSelect current={bid} lang={lang} options={S.borrowers.map(x => ({ id: x.id, label: x.name + ' · ' + x.id }))} />}
          <div className="phone">
            <div className="app" dir={ur ? 'rtl' : 'ltr'} lang={ur ? 'ur' : 'en'}>
              <div className="app-head">
                <span className="avatar" aria-hidden="true">{initials(b.name)}</span>
                <div className="who">
                  <div className="hi">{ts(lang, 'greet', { name: ur ? b.ur : b.name.split(' ')[0] })}</div>
                  <div className="work">{[ur ? b.workUr : b.work, ur ? CITY_UR[b.city] || b.city : b.city].filter(Boolean).join(' · ')}</div>
                </div>
                <div className="lang" role="group" aria-label="Language">
                  <Link href={href({ lang: 'en' })} lang="en" aria-current={!ur ? 'true' : undefined} scroll={false}>EN</Link>
                  <Link href={href({ lang: 'ur' })} lang="ur" aria-current={ur ? 'true' : undefined} scroll={false}>اردو</Link>
                </div>
              </div>
              <nav className="app-tabs" aria-label={ur ? 'حصے' : 'Sections'}>
                {TABS.map(([k, l]) => <Link key={k} href={href({ tab: k })} aria-current={tab === k ? 'page' : undefined} scroll={false}>{ts(lang, l)}</Link>)}
              </nav>
              <div className="app-body">
                {tab === 'home' && <Home c={ctx} showAll={sp.all === '1'} />}
                {tab === 'pay' && <Payments c={ctx} />}
                {tab === 'rec' && <Record c={ctx} />}
                {tab === 'help' && <Help c={ctx} />}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

interface Ctx { S: State; sum: BorrowerSummary; lang: Lang; href: (o: { tab?: Tab; lang?: Lang; bid?: string }) => string; bookId: number; verifyUrl: string }
const initials = (n: string) => n.split(' ').filter(Boolean).map(s => s[0]).slice(0, 2).join('').toUpperCase();
const nosText = (list: number[], lang: Lang) => {
  const xs = Array.from(new Set(list));
  if (!xs.length) return '';
  if (lang === 'ur') return xs.join(' اور ');
  return xs.length === 1 ? '#' + xs[0] : xs.slice(0, -1).map(n => '#' + n).join(', ') + ' and #' + xs[xs.length - 1];
};
const chName = (ch: Ch, lang: Lang) => (lang === 'ur' ? CH[ch].ur : CH[ch].name);

function Home({ c, showAll }: { c: Ctx; showAll: boolean }) {
  const { sum, lang } = c;
  const ur = lang === 'ur';
  if (!sum.loan) return <section className="card"><h3>{ts(lang, 'noLoanTitle')}</h3><p className="muted">{ts(lang, 'noLoanLead')}</p></section>;
  const loan = sum.loan;
  const pct = Math.round((sum.paid / loan.total) * 100);
  const list = showAll ? sum.changes : sum.changes.slice(0, 4);
  const n = sum.next;
  return (
    <>
      <section className="owe" aria-label={ts(lang, 'owe')}>
        <div className="owe-lbl">{ts(lang, 'owe')}</div>
        <div className="big">{ur ? <><span className="num">{fmtNum(sum.owed)}</span> <small style={{ fontSize: 18 }}>روپے</small></> : <span className="num">Rs {fmtNum(sum.owed)}</span>}</div>
        <div className="meter" role="img" aria-label={ts(lang, 'meter', { pct })}><span style={{ width: pct + '%' }} /></div>
        <div className="owe-row"><span>{ts(lang, 'paidSoFar')}</span><b><Money v={sum.paid} lang={lang} /></b></div>
        <div className="owe-row"><span>{ts(lang, 'loanTotal')}</span><b><Money v={loan.total} lang={lang} /></b></div>
        {sum.onWay > 0 && <p className="owe-note">{tr(lang, 'onWayNote', { amt: <Money v={sum.onWay} lang={lang} /> })}</p>}
      </section>
      {sum.overdue.length > 0 && (
        <section className="card alert">
          <h3><Pill cls="crit" icon="!">{ts(lang, 'overdueTitle')}</Pill></h3>
          <ul className="plain">
            {sum.overdue.map(i => <li key={i.id}>{tr(lang, 'overdueRow', { no: i.no, date: fmtDate(i.due, lang), amt: <Money v={i.amount - i.paid} lang={lang} /> })}</li>)}
          </ul>
          <Link className="linkbtn" href={c.href({ tab: 'help' })} scroll={false}>{ts(lang, 'overdueHelp')} {ur ? '←' : '→'}</Link>
        </section>
      )}
      {n && (() => {
        const rem = n.amount - n.paid, use = Math.min(sum.credit, rem), pay = rem - use;
        return (
          <section className="card">
            <div className="row">
              <h3>{ts(lang, 'next')}</h3>
              {n.due === c.S.today ? <Pill cls="warn" icon="!">{ts(lang, 'dueToday')}</Pill> : <Pill cls="neutral" icon="◷">{ts(lang, 'dueOn', { date: fmtDate(n.due, lang) })}</Pill>}
            </div>
            <div className="next-amt"><Money v={pay} lang={lang} /></div>
            {use > 0 && <p className="muted">{tr(lang, 'creditUse', { credit: <Money v={use} lang={lang} />, pay: <Money v={pay} lang={lang} /> })}</p>}
            {n.paid > 0 && use === 0 && <p className="muted">{tr(lang, 'partPaid', { amt: <Money v={rem} lang={lang} /> })}</p>}
            <p className="muted">{ts(lang, 'instOf', { no: n.no, n: loan.n })}</p>
          </section>
        );
      })()}
      <Payoff c={c} />
      <Refunds c={c} />
      {sum.est ? (
        <section className="card est">
          <span className="est-tag"><span aria-hidden="true">≈</span> {ts(lang, 'estTag')}</span>
          <h3>{ts(lang, 'estTitle')}</h3>
          <p className="est-val">{ts(lang, 'estVal', { a: fmtDate(sum.est.a, lang, true), b: fmtDate(sum.est.b, lang, true) })}</p>
          <p className="est-note">{ts(lang, 'estNote')}</p>
        </section>
      ) : (
        <section className="card"><Pill cls="good" icon="✓">{ts(lang, 'doneTitle')}</Pill></section>
      )}
      <section className="card">
        <h3>{ts(lang, 'whyTitle')}</h3>
        <ul className="changes">{list.map(e => <Change key={e.id} e={e} bid={sum.b.id} lang={lang} />)}</ul>
        {sum.changes.length > 4 && (
          <Link className="linkbtn" href={showAll ? c.href({}) : c.href({}) + (c.href({}).includes('?') ? '&' : '?') + 'all=1'} scroll={false}>{showAll ? ts(lang, 'seeLess') : ts(lang, 'seeAll')}</Link>
        )}
      </section>
      <PlanChanges c={c} />
      <Terms c={c} />
    </>
  );
}

/** What it would take to close the loan today, with any interest saving. */
function Payoff({ c }: { c: Ctx }) {
  const { S, sum, lang } = c;
  if (!sum.loan || sum.owed <= 0) return null;
  const q = settlementQuote(sum.loan, sum.insts, S.today);
  const more = q.payoff - Math.max(0, sum.credit);
  return (
    <section className="card">
      <h3>{ts(lang, 'payoffTitle')}</h3>
      <div className="row"><span>{ts(lang, 'payoffAmount')}</span><b className="next-amt"><Money v={q.payoff} lang={lang} /></b></div>
      <p className="muted">{q.rebate ? tr(lang, 'payoffSave', { amt: <Money v={q.rebate} lang={lang} /> }) : ts(lang, 'payoffFull')}</p>
      <p>{more > 0 ? tr(lang, 'payoffMore', { amt: <Money v={more} lang={lang} /> }) : ts(lang, 'payoffReady')}</p>
      <p className="est-note">{ts(lang, 'payoffNote')}</p>
    </section>
  );
}

function Refunds({ c }: { c: Ctx }) {
  const { S, sum, lang } = c;
  const list = listRefunds(S, sum.b.id).filter(r => r.status === 'due' || r.status === 'paid');
  if (!list.length) return null;
  return (
    <section className="card">
      <h3>{ts(lang, 'refundsTitle')}</h3>
      <ul className="plain">
        {list.slice(0, 5).map(r => (
          <li key={r.id}>
            <Pill cls={r.status === 'paid' ? 'good' : 'warn'} icon={r.status === 'paid' ? '✓' : '↩'}>
              {r.status === 'paid' ? tr(lang, 'refundDone', { amt: <Money v={r.amount} lang={lang} />, date: fmtDate(r.paidDay ?? r.day, lang) }) : tr(lang, 'refundWaiting', { amt: <Money v={r.amount} lang={lang} /> })}
            </Pill>
            {r.status === 'paid' && <> <a className="linkbtn" href={'/api/statements/' + sum.b.id + '?voucher=' + encodeURIComponent(r.id)}>{ts(lang, 'voucher')}</a></>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function PlanChanges({ c }: { c: Ctx }) {
  const { S, sum, lang } = c;
  const list = S.servicing.filter(e => e.bid === sum.b.id && (e.op === 'restructure' || e.op === 'prepay' || e.op === 'settle' || e.op === 'waive')).slice().reverse();
  if (!list.length) return null;
  const money = (v: number) => <Money v={v} lang={lang} />;
  return (
    <section className="card">
      <h3>{ts(lang, 'planTitle')}</h3>
      <ol className="timeline">
        {list.map(e => (
          <li key={e.id}>
            <span className="when">{fmtDate(e.day, lang, true)}</span>
            <p>
              {e.op === 'restructure' ? tr(lang, 'planRestructure', { n: e.after?.remaining ?? 0, date: fmtDate(e.after?.nextDue ?? e.day, lang, true) })
                : tr(lang, e.op === 'settle' ? 'planSettle' : e.op === 'waive' ? 'planWaive' : 'planPrepay', { amt: money(e.amount) })}
              {e.rebate > 0 && <> {tr(lang, 'planSaved', { amt: money(e.rebate) })}</>}
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The agreed terms, including the rate stated per year, month and week. */
function Terms({ c }: { c: Ctx }) {
  const { sum, lang } = c;
  const loan = sum.loan!;
  const t = loan.terms, r = t ? nominalRates(t.annualBps) : null, fee = t?.lateFee;
  const stat = (v: string, k: StrKey) => <div className="stat"><b className="num">{v}</b><span>{ts(lang, k)}</span></div>;
  return (
    <section className="card terms">
      <h3>{ts(lang, 'termsTitle')}</h3>
      {r && <div className="stats rates">{stat(r.annual.toFixed(2) + '%', 'rateYear')}{stat(r.monthly.toFixed(3) + '%', 'rateMonth')}{stat(r.weekly.toFixed(3) + '%', 'rateWeek')}</div>}
      <p>{ts(lang, !t ? 'methodNone' : t.method === 'flat' ? 'methodFlat' : 'methodDeclining')} {t && ts(lang, t.frequency === 'monthly' ? 'freqMonthly' : 'freqWeekly')}</p>
      <div className="owe-row"><span>{ts(lang, 'amountLent')}</span><b><Money v={loan.principal} lang={lang} /></b></div>
      {!t && <div className="owe-row"><span>{ts(lang, 'serviceCharge')}</span><b><Money v={loan.fee} lang={lang} /></b></div>}
      <p className="muted small">
        {!fee ? ts(lang, 'lfNone') : fee.kind === 'flat' ? tr(lang, 'lfFlat', { amt: <Money v={fee.value} lang={lang} />, days: fee.graceDays }) : tr(lang, 'lfPercent', { pct: fee.value / 100, days: fee.graceDays })}
      </p>
    </section>
  );
}

function Change({ e, bid, lang }: { e: Entry; bid: string; lang: Lang }) {
  let loan = 0, credit = 0, refund = 0;
  for (const l of e.lines) {
    if (l.sub !== bid) continue;
    if (l.acct === '1200') loan += l.dr - l.cr;
    if (l.acct === '2000') credit += l.cr - l.dr;
    if (l.acct === '2200') refund += l.cr - l.dr;
  }
  const extras: ReactNode[] = [];
  if (credit) extras.push(tr(lang, 'creditDelta', { amt: <>{credit > 0 ? '+' : '−'}<Money v={Math.abs(credit)} lang={lang} /></> }));
  if (refund > 0) extras.push(tr(lang, 'refundDelta', { amt: <Money v={refund} lang={lang} /> }));
  if (refund < 0) extras.push(tr(lang, 'refundPaidDelta', { amt: <Money v={-refund} lang={lang} /> }));
  let delta: ReactNode = null;
  if (loan) delta = <span className={'delta ' + (loan < 0 ? 'down' : 'up')}>{loan < 0 ? '−' : '+'}<Money v={Math.abs(loan)} lang={lang} /></span>;
  else if (extras.length) delta = <span className="delta cr">{extras.shift()}</span>;
  return (
    <li>
      <span className="when">{fmtDate(e.day, lang)}</span>
      <span className="what">{explain(e, lang)}{e.params.note && ['LATE_FEE', 'CHARGE_WAIVED', 'RESTRUCTURE_INTEREST'].includes(e.reason) && <><br /><span className="reason">{ts(lang, 'reasonLine', { note: e.params.note })}</span></>}{extras.length > 0 && <><br /><span className="muted">{extras.map((x, i) => <span key={i}>{i ? ' · ' : ''}{x}</span>)}</span></>}</span>
      {delta}
    </li>
  );
}

function payState(p: Txn): [string, string, StrKey, string] {
  if (p.state === 'failed') return ['crit', '✕', 'st_failed', 'failed'];
  if (p.state === 'pending') return ['neutral', '…', 'st_processing', 'processing'];
  if (p.state === 'reversed') return ['crit', '↺', 'st_reversed', 'reversed'];
  if (p.state === 'refund_due') return ['warn', '↩', 'st_refund', 'refund'];
  if (p.state === 'refunded') return ['neutral', '↩', 'st_refunded', 'refunded'];
  if (p.state === 'held') return ['warn', '?', 'st_check', 'check'];
  if (p.settled) return ['good', '✓', 'st_confirmed', 'confirmed'];
  return ['info', '→', 'st_onway', 'onway'];
}
function Step({ cls, icon, children }: { cls: string; icon: string; children: ReactNode }) {
  return <li><span className={'dot ' + cls} aria-hidden="true">{icon}</span><span>{children}</span></li>;
}

function Payments({ c }: { c: Ctx }) {
  const { S, sum, lang } = c;
  if (!sum.pays.length) return <section className="card"><p>{ts(lang, 'payNone')}</p></section>;
  return (
    <>
      {sum.pays.map(p => {
        const [cls, icon, key, code] = payState(p);
        const sent = p.ch === 'BR' ? ts(lang, 's1br', { date: fmtDate(p.day, lang) }) : tr(lang, 's1', { ch: chName(p.ch, lang), date: fmtDate(p.day, lang), time: <span className="num">{hhmm(p.min)}</span> });
        const steps: ReactNode[] = [];
        if (p.state === 'failed') {
          const reason = lang === 'ur' ? REASON_UR[p.failReason || ''] || p.failReason : p.failReason;
          steps.push(<Step key="1" cls="bad" icon="✕">{sent}</Step>, <Step key="2" cls="bad" icon="!">{ts(lang, 'sFail', { reason: reason || '' })}</Step>);
        } else if (p.state === 'pending') {
          steps.push(<Step key="1" cls="done" icon="✓">{sent}</Step>, <Step key="2" cls="idle" icon="…">{ts(lang, 'sPend')}</Step>);
        } else {
          steps.push(<Step key="1" cls="done" icon="✓">{sent}</Step>);
          if (p.settled) steps.push(<Step key="2" cls="done" icon="✓">{ts(lang, 's2ok', { date: fmtDate(p.settleDay ?? p.day, lang) })}</Step>);
          else if (p.batchLate) steps.push(<Step key="2" cls="hold" icon="!">{ts(lang, 's2late', { ch: chName(p.ch, lang) })}</Step>);
          else steps.push(<Step key="2" cls="wait" icon="→">{ts(lang, 's2wait', { ch: chName(p.ch, lang) })}</Step>);
          if (p.state === 'applied') {
            const ai = appliedInfo(S, p);
            if (ai && ai.nos.length) steps.push(<Step key="3" cls="done" icon="✓">{ts(lang, 's3', { nos: nosText(ai.nos, lang) })}</Step>);
            if (ai && ai.excess) steps.push(<Step key="4" cls="done" icon="✓">{tr(lang, 's3credit', { amt: <Money v={ai.excess} lang={lang} /> })}</Step>);
          } else if (p.state === 'held') steps.push(<Step key="3" cls="hold" icon="?">{ts(lang, 's3hold')}</Step>);
          else if (p.state === 'reversed') steps.push(<Step key="3" cls="bad" icon="↺">{ts(lang, 'sRev', { ch: chName(p.ch, lang), date: fmtDate(p.reversed?.day ?? p.day, lang) })}</Step>);
          else if (p.state === 'refund_due') steps.push(<Step key="3" cls="hold" icon="↩">{ts(lang, 'sRefund')}</Step>);
          else if (p.state === 'refunded') steps.push(<Step key="3" cls="done" icon="↩">{ts(lang, 'sRefunded')}</Step>);
        }
        return (
          <article key={p.tid} className="card pay">
            {code === 'confirmed' && <span className="stamp" aria-hidden="true">{ts(lang, 'stamp')}</span>}
            <div className="pay-top">
              <div>
                <div className="pay-amt"><Money v={p.amount} lang={lang} /></div>
                <div className="pay-meta">{chName(p.ch, lang)} · <span className="mono num">{p.tid}</span></div>
              </div>
              <Pill cls={cls} icon={icon}>{ts(lang, key)}</Pill>
            </div>
            <ol className="journey">{steps}</ol>
            {p.state === 'applied' && p.borrowerId === sum.b.id && <a className="linkbtn" href={'/api/statements/' + sum.b.id + '?receipt=' + encodeURIComponent(p.tid)}>{ts(lang, 'receipt')}</a>}
          </article>
        );
      })}
    </>
  );
}

function summaryText(sum: BorrowerSummary, lang: Lang, today: number, url: string) {
  const r = sum.record, b = sum.b, loanId = sum.loan?.id ?? '—';
  if (lang === 'ur') return ['حساب: ادائیگی کا ریکارڈ', b.ur + ' · قرض ' + loanId,
    'اب تک واجب اقساط: ' + r.due + ' · ادا شدہ: ' + r.paid + ' · وقت پر: ' + r.onTime,
    'مسلسل وقت پر: ' + r.streak + ' · کل واپس ادا: ' + fmtRs(r.repaid, 'ur'),
    fmtDate(today, 'ur', true) + ' کو ادارے کے بینک ریکارڈ سے جانچا گیا۔', ts(lang, 'verifyLine', { url })].join('\n');
  return ['Hisaab repayment record', b.name + ' · loan ' + loanId,
    'Installments due so far: ' + r.due + ' · paid: ' + r.paid + ' · on time: ' + r.onTime,
    'On time in a row: ' + r.streak + ' · total repaid: ' + fmtRs(r.repaid),
    'Checked against lender bank records on ' + fmtDate(today, 'en', true) + '.', ts(lang, 'verifyLine', { url })].join('\n');
}

function Record({ c }: { c: Ctx }) {
  const { sum, lang } = c;
  const r = sum.record;
  const stat = (v: ReactNode, k: StrKey) => <div className="stat"><b className="num">{v}</b><span>{ts(lang, k)}</span></div>;
  const SQ = { ontime: 'on', late: 'late', overdue: 'open', today: 'future', upcoming: 'future' } as const;
  const LBL = { on: 'lgOn', late: 'lgLate', open: 'lgOpen', future: 'lgFuture' } as const;
  return (
    <>
      <section className="card">
        <h3>{ts(lang, 'recTitle')}</h3>
        <p className="muted">{ts(lang, 'recLead')}</p>
        <div className="stats">{stat(r.paid + ' / ' + r.due, 'recPaid')}{stat(r.onTime, 'recOnTime')}{stat(r.streak, 'recStreak')}{stat(r.months, 'recMonths')}</div>
        <div className="owe-row"><span>{ts(lang, 'recTotal')}</span><b><Money v={r.repaid} lang={lang} /></b></div>
      </section>
      <section className="card">
        <h3>{ts(lang, 'recGrid')}</h3>
        <div className="sq-grid">
          {sum.insts.filter(countsInRecord).map(i => {
            const cls = SQ[i.status];
            return <span key={i.id} className={'sq ' + cls} title={'#' + i.no + ' · ' + fmtDate(i.due, lang) + ' · ' + ts(lang, LBL[cls])}><span className="num">{i.no}</span></span>;
          })}
        </div>
        <div className="legend">
          <span><i className="on" />{ts(lang, 'lgOn')}</span><span><i className="late" />{ts(lang, 'lgLate')}</span>
          <span><i className="open" />{ts(lang, 'lgOpen')}</span><span><i className="future" />{ts(lang, 'lgFuture')}</span>
        </div>
        <p className="est-note">{ts(lang, 'recNote')}</p>
        {r.restructures > 0 && <p className="est-note">{ts(lang, 'recChanged', { n: r.restructures, m: r.rescheduledPastDue })}</p>}
      </section>
      {sum.insts.length > 0 && (
        <section className="card">
          <h3>{ts(lang, 'schTitle')}</h3>
          <div className="tbl-wrap">
            <table className="sched">
              <thead><tr><th>#</th><th>{ts(lang, 'schDue')}</th><th className="n">{ts(lang, 'schAmt')}</th><th className="n">{ts(lang, 'schLeft')}</th><th /></tr></thead>
              <tbody>
                {sum.insts.map(i => {
                  const cls = SQ[i.status];
                  const pill = i.status === 'ontime' ? 'good' : i.status === 'late' ? 'warn' : i.status === 'overdue' ? 'crit' : 'neutral';
                  return (
                    <tr key={i.id}>
                      <td className="num">{i.kind ? ts(lang, i.kind === 'prepayment' ? 'rowEarly' : 'rowBack') : i.no}</td>
                      <td className="nw">{fmtDate(i.due, lang)}</td>
                      <td className="n"><Money v={i.amount} lang={lang} /><br /><span className="muted small">{ts(lang, 'schParts', { p: fmtRs(i.principal, lang), c: fmtRs(i.amount - i.principal, lang) })}</span></td>
                      <td className="n">{i.paid >= i.amount ? '—' : <Money v={i.amount - i.paid} lang={lang} />}</td>
                      <td><Pill cls={i.closed ? 'neutral' : pill} icon={i.closed ? '↻' : i.paid >= i.amount ? '✓' : i.status === 'overdue' ? '!' : '◷'}>{i.closed ? ts(lang, 'lgClosed') : i.status === 'today' ? ts(lang, 'dueToday') : ts(lang, LBL[cls])}</Pill></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {sum.loan && (
        <section className="card">
          <h3>{ts(lang, 'docsTitle')}</h3>
          <a className="btn ghost" href={'/api/statements/' + sum.b.id}>{ts(lang, 'docStatement')}</a>
          <a className="btn ghost" href={'/api/statements/' + sum.b.id + '?format=schedule'}>{ts(lang, 'docSchedule')}</a>
        </section>
      )}
      <section className="card">
        <CopySummary text={summaryText(sum, lang, c.S.today, c.verifyUrl)} label={ts(lang, 'copy')} copied={ts(lang, 'copied')} fallback={ts(lang, 'copyFail')} />
      </section>
      {sum.loan && (
        <section className="card">
          <h3>{ts(lang, 'shareTitle')}</h3>
          <p className="muted">{ts(lang, 'shareLead')}</p>
          <p className="mono small share-url" dir="ltr"><a href={c.verifyUrl}>{c.verifyUrl}</a></p>
          <CopySummary text={c.verifyUrl} label={ts(lang, 'shareCopy')} copied={ts(lang, 'shareCopied')} fallback={ts(lang, 'copyFail')} />
        </section>
      )}
    </>
  );
}

function reportState(S: State, r: Exception, lang: Lang): [string, string, string] {
  const ch = chName(r.ch ?? 'JC', lang);
  if (r.status === 'resolved') {
    if (r.finding === 'already') return ['good', '✓', ts(lang, 'repAlready')];
    if (r.finding === 'failed') return ['crit', '✕', ts(lang, 'repFailed', { ch })];
    if (r.finding === 'pending') return ['neutral', '…', ts(lang, 'repPending')];
    const l = r.linked ? S.exById.get(r.linked) : undefined;
    if (l?.resolution?.action === 'refund') return ['warn', '↩', ts(lang, 'repRefund')];
    return ['good', '✓', ts(lang, 'repDone')];
  }
  if (r.finding === 'held') return ['warn', '?', ts(lang, 'repHeld')];
  if (r.finding === 'other') return ['warn', '?', ts(lang, 'repOther')];
  if (r.status === 'claimed') return ['info', '→', ts(lang, 'repClaimed', { ch })];
  return ['info', '…', ts(lang, 'repNotFound', { ch })];
}

function Help({ c }: { c: Ctx }) {
  const { S, sum, lang } = c;
  const ur = lang === 'ur';
  const strings: ReportStrings = {
    fCh: ts(lang, 'fCh'), fAmt: ts(lang, 'fAmt'), fDate: ts(lang, 'fDate'), fTid: ts(lang, 'fTid'), fTidHint: ts(lang, 'fTidHint'),
    fSend: ts(lang, 'fSend'), eTid: ts(lang, 'eTid'), eAmt: ts(lang, 'eAmt'), eMany: ts(lang, 'eMany'), eDup: ts(lang, 'eDup'), sent: ts(lang, 'sent'),
    eOther: ur ? 'کچھ غلط ہو گیا۔ دوبارہ کوشش کریں۔' : 'Something went wrong. Please try again.', sending: ur ? 'بھیجا جا رہا ہے…' : 'Sending…',
  };
  const days = Array.from({ length: 14 }, (_, k) => S.today - k).map(d => ({ v: d, label: fmtDate(d, lang) + (d === S.today ? ' · ' + ts(lang, 'today') : '') }));
  return (
    <>
      <section className="card">
        <h3>{ts(lang, 'helpTitle')}</h3>
        <p className="muted">{ts(lang, 'helpLead')}</p>
        <ReportForm
          key={sum.b.id + lang}
          bid={sum.b.id}
          bookId={c.bookId}
          strings={strings}
          channels={(['JC', 'EP', 'RA', 'CA', 'BR'] as Ch[]).map(v => ({ v, label: chName(v, lang) }))}
          days={days}
        />
      </section>
      {sum.reports.length > 0 && (
        <section className="card">
          <h3>{ts(lang, 'repTitle')}</h3>
          {sum.reports.map(r => {
            const [cls, icon, msg] = reportState(S, r, lang);
            return (
              <div key={r.id} className="report">
                <div className="row"><b><Money v={r.amount} lang={lang} /> · {chName(r.ch ?? 'JC', lang)}</b><Pill cls={cls} icon={icon}><span className="mono num">{r.reportedTid}</span></Pill></div>
                <span>{msg}</span>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
