import type { Metadata } from 'next';
import { toggleStaff } from '@/app/console/people-actions';
import PageHeader from '@/components/PageHeader';
import { AddStaffForm, ChangePasswordForm } from '@/components/PeopleForms';
import SubmitButton from '@/components/SubmitButton';
import { Pill } from '@/components/ui';
import { requireOps } from '@/lib/auth/viewer';
import { getConn } from '@/lib/db/client';
import { listStaff } from '@/lib/db/people';
import { lateFeeSettings } from '@/lib/loans/late-fees';
import { remindersConfigured } from '@/lib/payments/reminders';
import { openFlash } from '@/lib/security/flash';
import { simulatorEnabled } from '@/lib/security/settings';
import { PAGE } from '@/lib/ui/pages';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: PAGE.settings };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireOps('/settings');
  const sp = await searchParams;
  const staff = await listStaff(await getConn());
  const fees = lateFeeSettings();
  const done = openFlash(sp.done), err = openFlash(sp.err);
  // What is switched on, never the secrets themselves.
  const status: [string, boolean, string][] = [
    ['Payment reminders', remindersConfigured(), remindersConfigured() ? 'A messaging provider is set up.' : 'No messaging provider is set up, so nothing is sent.'],
    ['Late fees', fees.enabled, fees.enabled ? 'On, under policy ' + fees.reference + '.' : 'Off. They need an approved policy and a ceiling.'],
    ['Separate bank-feed token', !!process.env.BANK_INGEST_TOKEN, process.env.BANK_INGEST_TOKEN ? 'The bank feed has its own token.' : 'The bank feed shares the channel token. Set BANK_INGEST_TOKEN to separate them.'],
    ['Public address', !!process.env.PUBLIC_BASE_URL, process.env.PUBLIC_BASE_URL ? 'Shared links use the configured address.' : 'Not set. Shared links use the address of each request.'],
    ['Simulator', simulatorEnabled(), simulatorEnabled() ? 'On: it writes made-up payments into this ledger.' : 'Off.'],
  ];

  return (
    <div className="page">
      <PageHeader title={PAGE.settings} icon="settings" description="Your password, your team, and what is switched on here." />
      {done && <div className="banner" role="status">{done}</div>}
      {err && <div className="banner crit" role="alert">{err}</div>}
      <div className="home-columns">
        <div className="page">
          <section className="panel" id="my-password">
            <h2>My password</h2>
            <p className="muted small">Changing it signs out every other device using your account.</p>
            <ChangePasswordForm />
          </section>
          <section className="panel">
            <h2>Staff accounts</h2>
            <div className="pin-list">
              {staff.map(s => (
                <div className="pin-row" key={s.id}>
                  <span><b>{s.name}</b> <span className="muted mono">{s.username}</span> {s.id === session.staffId && <span className="tag">you</span>} {s.disabled && <Pill cls="neutral" icon="–">Turned off</Pill>}</span>
                  {s.id !== session.staffId && (
                    <form action={toggleStaff} className="inline-form">
                      <input type="hidden" name="staffId" value={s.id} />
                      <input type="hidden" name="disabled" value={s.disabled ? 'false' : 'true'} />
                      <SubmitButton ghost>{s.disabled ? 'Turn back on' : 'Turn off'}</SubmitButton>
                    </form>
                  )}
                </div>
              ))}
            </div>
            <details className="drawer"><summary>Add a staff member</summary><AddStaffForm /></details>
          </section>
        </div>
        <section className="panel">
          <h2>System status</h2>
          <p className="muted small">Changed in the server’s configuration, not here.</p>
          {status.map(([name, on, detail]) => (
            <div className="product-row" key={name}>
              <div><b>{name}</b><p>{detail}</p></div>
              <Pill cls={on ? 'good' : 'neutral'} icon={on ? '✓' : '–'}>{on ? 'On' : 'Off'}</Pill>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
