// Home for visitors: what Hisaab is, and the two things someone new can do.
import Link from 'next/link';
import FlowDiagram from '@/components/FlowDiagram';
import Icon, { type IconName } from '@/components/shell/Icon';

const FEATURES: { icon: IconName; title: string; text: string; wide?: boolean }[] = [
  { icon: 'link', title: 'Safe payment matching', text: 'Payments from JazzCash, Easypaisa, Raast and cash agents are matched by loan reference or phone number. When it isn’t certain, a person decides, and the reason is kept.', wide: true },
  { icon: 'loans', title: 'Loan terms you can read', text: 'Flat or declining-balance interest, shown per year, month and week, with every installment listed before anyone agrees.', wide: true },
  { icon: 'clock', title: 'Paying early', text: 'Where the loan’s terms allow it, interest not yet earned comes off when you pay early.' },
  { icon: 'apply', title: 'Receipts and statements', text: 'A receipt for each applied payment, and statements for any period, to download.' },
  { icon: 'bell', title: 'Reminders you choose', text: 'SMS or WhatsApp, in English or Urdu. Off until the borrower turns them on.' },
];

const STEPS = [
  ['It is kept as sent', 'Every message from a channel is stored exactly as received, repeats and broken ones included.'],
  ['It is matched safely', 'By loan reference, phone or name. Anything uncertain waits for review.'],
  ['It reaches the bank', 'Each settlement is tied to a bank line. A shortfall stays open until the money arrives.'],
  ['It is explained', 'Every change to a balance has a plain sentence, in English or Urdu.'],
];

export default function PublicHome() {
  return (
    <div className="landing">
      <div className="hero">
        <div>
          <span className="badge"><i aria-hidden="true" />Micro-lending, reconciled</span>
          <h1>Every rupee accounted for, <em>whichever way it arrives</em></h1>
          <p className="lede">Hisaab matches each repayment to an installment and to a bank deposit, and explains every change to a balance.</p>
          <div className="button-row" style={{ marginTop: 26 }}>
            <Link className="btn lg" href="/apply">Apply for a loan<Icon name="arrow" size={18} /></Link>
            <Link className="btn ghost lg" href="/calculator">Plan a repayment</Link>
          </div>
          <ul className="assurances">
            <li><Icon name="check" size={16} />No credit history needed</li>
            <li><Icon name="check" size={16} />English and <span lang="ur">اردو</span></li>
            <li><Icon name="check" size={16} />Every change explained</li>
          </ul>
        </div>
        <div className="hero-art"><FlowDiagram /></div>
      </div>

      <section aria-labelledby="features">
        <div className="section-head">
          <h2 id="features">Everything between the loan and the bank</h2>
          <p>For lenders who collect small repayments through many channels, and for the people paying them.</p>
        </div>
        <div className="bento">
          {FEATURES.map(f => (
            <article key={f.title} className={'tile' + (f.wide ? ' wide' : '')}>
              <span><Icon name={f.icon} size={22} /></span>
              <h3>{f.title}</h3>
              <p>{f.text}</p>
            </article>
          ))}
        </div>
      </section>

      <section aria-labelledby="how">
        <div className="section-head"><h2 id="how">What happens to a payment</h2></div>
        <ol className="how">
          {STEPS.map(([title, text]) => <li key={title}><h3>{title}</h3><p>{text}</p></li>)}
        </ol>
      </section>

      <section className="cta" aria-labelledby="start">
        <div>
          <h2 id="start">See what a loan would cost first</h2>
          <p>Compare flat and declining interest, and see each installment, before you apply.</p>
        </div>
        <div className="button-row">
          <Link className="btn lg" href="/calculator">Open the calculator</Link>
          <Link className="btn ghost lg" href="/login">Sign in</Link>
        </div>
      </section>
    </div>
  );
}
