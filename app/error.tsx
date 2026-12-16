'use client';
import Link from 'next/link';
import { useEffect } from 'react';

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <section className="panel empty-state" role="alert">
      <h1>We couldn’t load this view.</h1>
      <p>Your request may not have completed. Check the account before repeating anything that moves money.</p>
      <div className="button-row">
        <button type="button" className="btn" onClick={() => retry()}>Try again</button>
        <Link className="btn ghost" href="/">Go home</Link>
      </div>
    </section>
  );
}
