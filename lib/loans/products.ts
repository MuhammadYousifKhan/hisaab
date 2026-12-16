// The loan product library. Terms are never edited in place: a change saves a new version and archives the old
// one, and every issued loan keeps its own copy of the terms it was agreed on.
import { sql } from 'drizzle-orm';
import { getConn, type Conn } from '@/lib/db/client';
import { Terms } from './calculate';
import { ProductConfig, type Product } from './product-rules';

export type { Product };
export type ProductInput = Pick<Product, 'name' | 'terms' | 'config'>;

const toProduct = (p: Record<string, unknown>): Product => ({
  id: Number(p.id), name: String(p.name), terms: Terms.parse(p.terms), config: ProductConfig.parse(p.config ?? {}),
  active: Boolean(p.active), version: Number(p.version ?? 1), createdBy: String(p.created_by ?? ''),
});

export async function listProducts(conn?: Conn): Promise<Product[]> {
  const c = conn ?? (await getConn());
  const r = await c.db.execute(sql`SELECT id, name, terms, config, active, version, created_by FROM loan_products ORDER BY active DESC, id DESC`);
  return r.rows.map(toProduct);
}

export async function createProduct(conn: Conn, input: ProductInput, by: string): Promise<number> {
  const r = await conn.db.execute(sql`INSERT INTO loan_products (name, terms, config, created_by)
    VALUES (${input.name}, ${JSON.stringify(Terms.parse(input.terms))}::jsonb, ${JSON.stringify(ProductConfig.parse(input.config))}::jsonb, ${by}) RETURNING id`);
  return Number(r.rows[0].id);
}

/** Save a new version of an active product and archive the one it replaces, together or not at all. */
export async function reviseProduct(conn: Conn, oldId: number, input: ProductInput, by: string): Promise<{ id: number; version: number } | { error: 'gone' }> {
  return conn.db.transaction(async tx => {
    // Archiving first locks the row, so two edits of the same version can't both succeed.
    const old = await tx.execute(sql`UPDATE loan_products SET active = false WHERE id = ${oldId} AND active RETURNING version`);
    if (!old.rows.length) return { error: 'gone' as const };
    const version = Number(old.rows[0].version) + 1;
    const r = await tx.execute(sql`INSERT INTO loan_products (name, terms, config, version, replaces, created_by)
      VALUES (${input.name}, ${JSON.stringify(Terms.parse(input.terms))}::jsonb, ${JSON.stringify(ProductConfig.parse(input.config))}::jsonb, ${version}, ${oldId}, ${by}) RETURNING id`);
    return { id: Number(r.rows[0].id), version };
  });
}

export async function setProductActive(conn: Conn, id: number, active: boolean): Promise<void> {
  await conn.db.execute(sql`UPDATE loan_products SET active = ${active} WHERE id = ${id}`);
}
