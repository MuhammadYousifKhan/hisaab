// Run by a scheduler, at least once a day during sending hours: POST with Authorization: Bearer <REMINDER_SECRET>.
// Running it more often is safe: each borrower is claimed once a day.
import { reminderTokenOk, sendDueReminders } from '@/lib/payments/reminders';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  if (!reminderTokenOk(req.headers.get('authorization'))) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const result = await sendDueReminders(undefined, { enforceHours: true });
  return Response.json(result, { status: result.configured ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
