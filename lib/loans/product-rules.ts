// What a loan product allows. No database here, so the forms can show the same limits the server enforces.
import { z } from 'zod';
import { LateFeePolicy, type LoanTerms, type Terms } from './calculate';

const Config = z.object({
  description: z.string().max(200).default(''),
  /** Paisa. */
  minPrincipal: z.number().int().min(100_000).max(100_000_000).default(100_000),
  maxPrincipal: z.number().int().min(100_000).max(100_000_000).default(100_000_000),
  minN: z.number().int().min(1).max(104).default(1),
  maxN: z.number().int().min(1).max(104).default(104),
  /** Service charge as basis points of the amount lent. At most half of it. */
  feeBps: z.number().int().min(0).max(5000).default(0),
  lateFee: LateFeePolicy.nullable().default(null),
  /** Take unearned interest off when a borrower pays early. */
  rebate: z.boolean().default(true),
});
export const ProductConfig = Config.refine(c => c.minPrincipal <= c.maxPrincipal, 'The smallest amount is above the largest.')
  .refine(c => c.minN <= c.maxN, 'The shortest term is longer than the longest.');
export type ProductConfig = z.infer<typeof Config>;

export interface Product { id: number; name: string; terms: Terms; config: ProductConfig; active: boolean; version: number; createdBy: string }

export const productFee = (config: ProductConfig, principal: number) => Math.round((principal * config.feeBps) / 10000);

const rs = (p: number) => 'Rs ' + (p / 100).toLocaleString('en-US');
/** Why a loan can't be issued on this product, or null if it can. Amounts in paisa. */
export function checkAgainstProduct(p: Pick<Product, 'config'>, loan: { principal: number; fee: number; n: number }): string | null {
  const c = p.config;
  if (loan.principal < c.minPrincipal || loan.principal > c.maxPrincipal) return 'This product lends from ' + rs(c.minPrincipal) + ' to ' + rs(c.maxPrincipal) + '.';
  if (loan.n < c.minN || loan.n > c.maxN) return 'This product runs for ' + c.minN + ' to ' + c.maxN + ' installments.';
  // Staff may charge less than the product's service charge, never more.
  const most = productFee(c, loan.principal);
  if (loan.fee < 0 || loan.fee > most) return most ? 'The service charge on this product can be at most ' + rs(most) + ' for this amount.' : 'This product has no service charge.';
  return null;
}

export const termsFrom = (p: Product): LoanTerms => ({
  ...p.terms, rebate: p.config.rebate, lateFee: p.config.lateFee, productId: p.id, productName: p.name,
});

export function describeLateFee(policy: LateFeePolicy | null | undefined): string {
  if (!policy) return 'No late fee';
  const what = policy.kind === 'flat' ? rs(policy.value) : policy.value / 100 + '% of the overdue installment';
  return what + (policy.graceDays ? ' after ' + policy.graceDays + ' day' + (policy.graceDays === 1 ? '' : 's') + ' of grace' : ' once overdue');
}
