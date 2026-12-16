import ActionForm from '@/components/ActionForm';
import { SendNow } from '@/components/ReminderControls';
import { Pill } from '@/components/ui';
import type { Loaded } from '@/lib/db/store';
import { listDeliveries, listPreferences, previewReminders, remindersConfigured, sendingHours, LAST_OVERDUE_REMINDER } from '@/lib/payments/reminders';
import { reminderPreference, retryDelivery } from './actions';

const KIND = { upcoming: 'Due tomorrow', due: 'Due today', overdue: 'Overdue' };
const STATUS: Record<string, [string, string, string]> = {
  accepted: ['info', '→', 'Accepted by provider'], delivered: ['good', '✓', 'Delivered'], undelivered: ['crit', '✕', 'Not delivered'],
  failed: ['crit', '✕', 'Refused by provider'], unknown: ['warn', '?', 'Uncertain'], sending: ['warn', '…', 'Interrupted'], cancelled: ['neutral', '–', 'Cancelled'],
};

function ScheduleNote() {
  const h = sendingHours();
  return <p className="muted small">A reminder goes the day before an installment is due and on the day. If it is missed: 1, 3 and 7 days late, then weekly, ending after {LAST_OVERDUE_REMINDER} days. At most one a day, between {h.from}:00 and {h.to}:00 Pakistan time.</p>;
}

export default async function Reminders({ L, bid }: { L: Loaded; bid: string | null }) {
  const configured = remindersConfigured();
  if (bid) {
    const [pref] = await listPreferences(L.conn, L.book.id, bid);
    return (
      <section className="panel">
        <ActionForm action={reminderPreference} submit="Save preference">
          <h2>Payment reminders</h2>
          <p className="muted">Choose reminders for your registered mobile number. You can turn them off at any time.</p>
          <ScheduleNote />
          <div className="form-grid">
            <label>Send reminders by<select key={pref?.channel ?? 'off'} aria-label="Send reminders by" name="channel" defaultValue={pref?.channel ?? 'off'}><option value="off">Off</option><option value="sms">SMS</option><option value="whatsapp">WhatsApp</option></select></label>
            <label>Language<select key={pref?.lang ?? 'en'} name="lang" defaultValue={pref?.lang ?? 'en'}><option value="en">English</option><option value="ur">اردو</option></select></label>
          </div>
          <label className="check-label"><input key={pref?.channel ?? 'off'} name="consent" type="checkbox" defaultChecked={!!pref && pref.channel !== 'off'} /> I agree to receive payment reminders on my registered number.</label>
        </ActionForm>
        {!configured && <p className="notice">Your choice is saved, but nothing can be sent until the lender sets up a messaging provider.</p>}
      </section>
    );
  }

  const planned = await previewReminders(L);
  const prefs = await listPreferences(L.conn, L.book.id);
  const deliveries = await listDeliveries(L.conn, L.book.id);
  const opted = prefs.filter(p => p.channel !== 'off');
  const name = (id: string) => L.S.bById.get(id)?.name ?? id;
  return (
    <>
      <section className="panel">
        <h2>Automated reminders</h2>
        <p className={'notice' + (configured ? ' success' : '')}>{configured ? 'Provider set up. Reminders go out when your scheduler calls POST /api/reminders, or from the in-app timer if REMINDER_AUTORUN is on.' : 'Provider setup required. No messages are being sent.'} Only borrowers who opted in receive reminders.</p>
        <ScheduleNote />
        <p className="small">{opted.length} of {L.S.borrowers.length} borrowers opted in ({opted.filter(p => p.channel === 'sms').length} SMS, {opted.filter(p => p.channel === 'whatsapp').length} WhatsApp).</p>
      </section>

      <section className="panel">
        <h2>Due to go out today</h2>
        <p className="muted small">A preview worked out from the books. Looking at it sends nothing.</p>
        {!planned.length ? <div className="empty-state">No opted-in borrower is due a reminder today.</div> : planned.map(p => (
          <article className="product-row" key={p.bid} style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <div><h3>{p.name}</h3><p>{KIND[p.kind]}{p.daysLate ? ' · ' + p.daysLate + ' days late' : ''} · {p.channel === 'sms' ? 'SMS' : 'WhatsApp'} · {p.lang === 'ur' ? 'Urdu' : 'English'}</p></div>
            <p className="message-preview" dir={p.lang === 'ur' ? 'rtl' : 'ltr'} lang={p.lang}>{p.channel === 'whatsapp' ? 'Sent with your approved WhatsApp template.' : p.text}</p>
          </article>
        ))}
        {configured && planned.length > 0 && <SendNow count={planned.length} />}
      </section>

      <section className="panel">
        <h2>Delivery log</h2>
        <p className="muted small">“Accepted” means the provider took the request, not that it arrived. Delivery receipts need PUBLIC_BASE_URL set to your HTTPS address. Uncertain sends are never repeated automatically: check the provider’s logs first.</p>
        {!deliveries.length ? <div className="empty-state">Nothing has been sent yet.</div> : deliveries.map(d => {
          const [cls, icon, label] = STATUS[d.status] ?? ['neutral', '·', d.status];
          return (
            <article className="product-row" key={d.key} style={{ flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 240px' }}><b>{name(d.bid)}</b><p>{d.at.toISOString().slice(0, 16).replace('T', ' ')} UTC · {d.channel === 'sms' ? 'SMS' : 'WhatsApp'}{d.kind ? ' · ' + (KIND[d.kind as keyof typeof KIND] ?? d.kind) : ''}</p>{d.error && <p className="err">{d.error}</p>}</div>
              <Pill cls={cls} icon={icon}>{label}</Pill>
              {d.status === 'failed' && configured && <ActionForm action={retryDelivery} submit="Try again" ghost small className="row-actions"><input type="hidden" name="key" value={d.key} /></ActionForm>}
            </article>
          );
        })}
      </section>
    </>
  );
}
