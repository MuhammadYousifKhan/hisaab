'use client';
// A form around a server action that reports back: shows the outcome, and stops double submission while it runs.
import { useActionState, type ReactNode } from 'react';

export type Outcome = { error?: string; ok?: string };

export function Feedback({ result }: { result: Outcome }) {
  if (result.error) return <p role="alert" className="notice error">{result.error}</p>;
  if (!result.ok) return null;
  return (
    <p role="status" className="notice success">
      <svg className="tick" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>
      <span>{result.ok}</span>
    </p>
  );
}

export default function ActionForm({ action, children, submit, working = 'Saving…', className = 'loan-form', ghost, small, disabled }: {
  action: (previous: Outcome, data: FormData) => Promise<Outcome>; children?: ReactNode; submit: ReactNode; working?: string;
  className?: string; ghost?: boolean; small?: boolean; disabled?: boolean;
}) {
  const [result, run, pending] = useActionState(action, {} as Outcome);
  return (
    <form action={run} className={className}>
      {children}
      {!pending && <Feedback result={result} />}
      <button type="submit" className={'btn' + (ghost ? ' ghost' : '') + (small ? ' sm' : '')} disabled={pending || disabled} aria-busy={pending}>
        {pending && <span className="spinner" aria-hidden="true" />}{pending ? working : submit}
      </button>
    </form>
  );
}
