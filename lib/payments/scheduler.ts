// An in-process reminder timer for a single long-running server (set REMINDER_AUTORUN=true). Serverless hosts
// should call POST /api/reminders from their own scheduler instead.
import { sendDueReminders } from './reminders';

const g = globalThis as unknown as { __hisaabReminders?: ReturnType<typeof setInterval> };

export function startReminderScheduler(everyMinutes = 30) {
  if (g.__hisaabReminders) return;
  const run = () => {
    sendDueReminders(undefined, { enforceHours: true }).catch(err => console.error('Reminder run failed:', err instanceof Error ? err.message : 'unknown error'));
  };
  g.__hisaabReminders = setInterval(run, everyMinutes * 60_000);
  g.__hisaabReminders.unref?.();
}
