// What staff did about an overdue account. Kept as a log: notes are added, never changed.
import { sql } from 'drizzle-orm';
import type { Conn } from '@/lib/db/client';

export const OUTCOMES = { called: 'Spoke with borrower', no_answer: 'No answer', promised: 'Promised to pay', visit: 'Visited', dispute: 'Borrower disputes it', other: 'Other' } as const;
export type Outcome = keyof typeof OUTCOMES;

export interface CollectionNote { bid: string; outcome: Outcome; note: string; promisedDay: number | null; by: string; at: Date }

export async function addCollectionNote(conn: Conn, bookId: number, n: Omit<CollectionNote, 'at'>): Promise<void> {
  await conn.db.execute(sql`INSERT INTO collection_notes (book_id, borrower_id, outcome, note, promised_day, created_by)
    VALUES (${bookId}, ${n.bid}, ${n.outcome}, ${n.note}, ${n.promisedDay}, ${n.by})`);
}

/** Newest first. */
export async function listCollectionNotes(conn: Conn, bookId: number, limit = 500): Promise<CollectionNote[]> {
  const r = await conn.db.execute(sql`SELECT borrower_id, outcome, note, promised_day, created_by, created_at FROM collection_notes WHERE book_id = ${bookId} ORDER BY id DESC LIMIT ${limit}`);
  return r.rows.map(x => ({ bid: String(x.borrower_id), outcome: String(x.outcome) as Outcome, note: String(x.note), promisedDay: x.promised_day === null ? null : Number(x.promised_day), by: String(x.created_by), at: new Date(String(x.created_at)) }));
}
