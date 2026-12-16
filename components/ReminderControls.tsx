'use client';
import ActionForm from '@/components/ActionForm';
import { sendRemindersNow } from '@/app/payments/actions';

export function SendNow({ count }: { count: number }) {
  return <ActionForm action={() => sendRemindersNow()} submit={'Send today’s ' + count + ' now'} working="Sending…" disabled={!count} />;
}
