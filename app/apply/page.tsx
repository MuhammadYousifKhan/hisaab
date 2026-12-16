import type { Metadata } from 'next';
import Link from 'next/link';
import ApplyForm from '@/components/ApplyForm';
import { ft } from '@/lib/content/forms';
import { parseLang } from '@/lib/i18n';
import { PAGE } from '@/lib/ui/pages';

export const metadata: Metadata = { title: PAGE.apply };

export default async function ApplyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const lang = parseLang((await searchParams).lang);
  const ur = lang === 'ur';
  return (
    <div className="apply-layout" dir={ur ? 'rtl' : 'ltr'} lang={lang}>
      <section className="panel apply-card">
        <div className="row">
          <h1>{ft(lang, 'applyTitle')}</h1>
          <div className="lang" role="group" aria-label="Language">
            <Link href="/apply" lang="en" aria-current={!ur ? 'true' : undefined}>EN</Link>
            <Link href="/apply?lang=ur" lang="ur" aria-current={ur ? 'true' : undefined}>اردو</Link>
          </div>
        </div>
        <p className="muted">{ft(lang, 'applyLead')}</p>
        <ApplyForm key={lang} lang={lang} />
        <p className="muted small">{ft(lang, 'have')} <Link href={'/login' + (ur ? '?lang=ur' : '')}>{ft(lang, 'signIn')}</Link></p>
      </section>
      <aside className="panel next-steps">
        <h2>{ft(lang, 'nextTitle')}</h2>
        <ol>{(['next1', 'next2', 'next3'] as const).map(k => <li key={k}><span>{ft(lang, k)}</span></li>)}</ol>
      </aside>
    </div>
  );
}
