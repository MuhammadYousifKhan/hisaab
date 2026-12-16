// One headline figure. Every summary row in the app is built from these.
import Link from 'next/link';
import type { ReactNode } from 'react';
import Icon, { type IconName } from './shell/Icon';

export type Tone = 'accent' | 'good' | 'warn' | 'crit' | 'neutral';

export default function Metric({ label, value, note, icon, tone = 'accent', href }: { label: string; value: ReactNode; note?: ReactNode; icon: IconName; tone?: Tone; href?: string }) {
  const body = (
    <>
      <div className="metric-top"><span className="metric-label">{label}</span><span className="metric-icon"><Icon name={icon} size={18} /></span></div>
      <strong className="metric-value">{value}</strong>
      {note && <div className="metric-note">{note}</div>}
    </>
  );
  return href ? <Link href={href} className={'metric ' + tone}>{body}</Link> : <section className={'metric ' + tone}>{body}</section>;
}

export const Metrics = ({ children }: { children: ReactNode }) => <div className="metrics">{children}</div>;
