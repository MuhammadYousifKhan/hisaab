// Runs once when the server starts.
export async function register() {
  // The Node check must wrap the import so the database code is never bundled for another runtime.
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.REMINDER_AUTORUN === 'true') {
    const { startReminderScheduler } = await import('./lib/payments/scheduler');
    startReminderScheduler();
  }
}
