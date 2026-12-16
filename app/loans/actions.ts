'use server';
// Loan products, issuing and servicing. Staff only. Every figure is recalculated here: nothing a form sends about
// a price, a payoff or a limit is trusted.
import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { actorName, requireOps } from '@/lib/auth/viewer';
import { getConn } from '@/lib/db/client';
import { appendAction, appendLoan, loadState } from '@/lib/db/store';
import { dayFromIso, fmtRs } from '@/lib/engine/util';
import type { Action } from '@/lib/engine/types';
import { calculateLoan, toAnnualBps } from '@/lib/loans/calculate';
import { lateFeeProposals, lateFeeRefusal, lateFeeSettings, overdueRows } from '@/lib/loans/late-fees';
import { checkAgainstProduct, ProductConfig, termsFrom } from '@/lib/loans/product-rules';
import { createProduct, listProducts, reviseProduct, setProductActive } from '@/lib/loans/products';
import { planPrepayment, planRestructure, settlementQuote, unpaidOf, type PrepayError, type RestructureError } from '@/lib/loans/schedule';

export type Result = { error?: string; ok?: string };

const Bid = z.string().regex(/^B\d{2,4}$/);
const Id = z.coerce.number().int().positive();
/** A field that must be filled in: an empty box is not zero. */
const Num = (message: string, min: number, max: number) =>
  z.string(message).trim().min(1, message).transform(v => Number(v.replace(/,/g, ''))).pipe(z.number(message).min(min, message).max(max, message));
const Int = (message: string, min: number, max: number) => Num(message, min, max).pipe(z.number().int(message));
const paisa = (rupees: number) => Math.round(rupees * 100);

const ProductForm = z.object({
  replaces: z.string().optional(),
  name: z.string().trim().min(2, 'Give the product a name of at least 2 characters.').max(60),
  description: z.string().trim().max(200).default(''),
  rate: Num('Enter the interest rate. Enter 0 for an interest-free product.', 0, 100),
  basis: z.enum(['year', 'month', 'week']),
  method: z.enum(['flat', 'declining']),
  frequency: z.enum(['weekly', 'monthly']),
  minPrincipal: Num('The smallest loan is Rs 1,000 to Rs 1,000,000.', 1000, 1_000_000),
  maxPrincipal: Num('The largest loan is Rs 1,000 to Rs 1,000,000.', 1000, 1_000_000),
  minN: Int('Installments run from 1 to 104.', 1, 104),
  maxN: Int('Installments run from 1 to 104.', 1, 104),
  feePct: Num('The service charge is 0% to 50% of the amount lent.', 0, 50),
  rebate: z.string().optional(),
  lateKind: z.enum(['none', 'flat', 'percent']),
  lateValue: z.string().optional(),
  graceDays: Int('Grace is 0 to 60 days.', 0, 60),
});

export async function saveProduct(_: Result, fd: FormData): Promise<Result> {
  const staff = await requireOps('/loans');
  const p = ProductForm.safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Check the form.' };
  const d = p.data;
  const annualBps = toAnnualBps(d.rate, d.basis);
  if (annualBps > 10000) return { error: 'That rate is above 100% a year.' };
  let lateFee: ProductConfig['lateFee'] = null;
  if (d.lateKind !== 'none') {
    const value = Number(d.lateValue);
    if (!(value > 0) || (d.lateKind === 'percent' && value > 25) || (d.lateKind === 'flat' && value > 100_000)) return { error: 'Enter the late fee: up to Rs 100,000, or up to 25% of the overdue installment.' };
    lateFee = { kind: d.lateKind, value: paisa(value), graceDays: d.graceDays };
  }
  const config = ProductConfig.safeParse({
    description: d.description, minPrincipal: paisa(d.minPrincipal), maxPrincipal: paisa(d.maxPrincipal), minN: d.minN, maxN: d.maxN,
    feeBps: Math.round(d.feePct * 100), lateFee, rebate: d.rebate === 'on',
  });
  if (!config.success) return { error: config.error.issues[0]?.message ?? 'Check the limits.' };
  const input = { name: d.name, terms: { annualBps, method: d.method, frequency: d.frequency }, config: config.data };
  const conn = await getConn();
  if (d.replaces) {
    const id = Id.safeParse(d.replaces);
    if (!id.success) return { error: 'Choose the product to change.' };
    const r = await reviseProduct(conn, id.data, input, actorName(staff));
    if ('error' in r) return { error: 'That version was already replaced or archived. Refresh to see the current one.' };
    revalidatePath('/loans');
    return { ok: 'Version ' + r.version + ' saved. Loans already issued keep the terms they were agreed on.' };
  }
  await createProduct(conn, input, actorName(staff));
  revalidatePath('/loans');
  return { ok: 'Product saved. Its terms will be copied into each new loan.' };
}

export async function toggleProduct(fd: FormData) {
  await requireOps('/loans');
  const p = z.object({ id: Id, active: z.enum(['true', 'false']) }).parse(Object.fromEntries(fd));
  await setProductActive(await getConn(), p.id, p.active === 'true');
  revalidatePath('/loans');
}

const Origination = z.object({
  bid: z.string('Choose a borrower.').regex(/^B\d{2,4}$/, 'Choose a borrower.'),
  productId: Id, principal: Num('Enter the amount to lend.', 1000, 1_000_000), fee: Num('Enter the service charge, or 0.', 0, 500_000),
  n: Int('Installments run from 1 to 104.', 1, 104), firstDue: z.string(), confirm: z.literal('on', 'Confirm that you reviewed the terms with the borrower.'),
});

export async function originate(_: Result, fd: FormData): Promise<Result> {
  const staff = await requireOps('/loans');
  const p = Origination.safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Check the borrower, product, amount and term.' };
  const L = await loadState();
  const product = (await listProducts(L.conn)).find(x => x.id === p.data.productId && x.active);
  if (!product) return { error: 'This product is no longer available.' };
  const firstDue = dayFromIso(p.data.firstDue);
  if (firstDue === null || firstDue <= L.S.today || firstDue > L.S.today + 60) return { error: 'The first payment must fall due between tomorrow and 60 days from today.' };
  const loan = { bid: p.data.bid, principal: paisa(p.data.principal), fee: paisa(p.data.fee), n: p.data.n, firstDue, terms: termsFrom(product) };
  const refused = checkAgainstProduct(product, loan);
  if (refused) return { error: refused };
  calculateLoan({ ...loan, ...product.terms });
  const result = await appendLoan(L.conn, L.book.id, loan, actorName(staff));
  if ('error' in result) return { error: { borrower: 'That borrower is not in this book.', has_loan: 'That borrower already has a loan.', due: 'The first installment must fall due after today.' }[result.error] };
  revalidatePath('/', 'layout');
  return { ok: 'Loan ' + result.id + ' issued with the selected product terms.' };
}

const PREPAY_REFUSAL: Record<PrepayError, string> = {
  no_terms: 'This is a service-charge loan with no interest to save, so the payment can only go to the next installments.',
  dues_only: 'This amount only covers what is already due. Choose “pay upcoming installments”, or enter more.',
  use_settlement: 'This is enough to clear the principal. Use early settlement instead.',
  nothing_ahead: 'There are no future installments left to reduce.',
};
const RESTRUCTURE_REFUSAL: Record<RestructureError, string> = {
  nothing_owed: 'Nothing is owed on this loan.', bad_count: 'Choose 1 to 104 installments.', bad_date: 'Choose a first due date within the next year.',
  no_rate: 'Enter a rate from 0% to 100%. A service-charge loan has no interest rate to change.', too_many: 'That many installments would make each one less than Rs 1.',
};

const Servicing = z.object({
  bid: Bid, requestId: z.string().uuid(),
  operation: z.enum(['prepay', 'settle', 'restructure', 'penalty', 'waive', 'refund_credit']),
  expectedOwed: z.coerce.number().int(), expectedCredit: z.coerce.number().int(),
  note: z.string().trim().min(5, 'Enter a reason of at least 5 characters.').max(200),
  amount: z.string().optional(), mode: z.enum(['advance', 'reduce_term', 'reduce_installment']).optional(), expectedPayoff: z.string().optional(),
  n: z.string().optional(), firstDue: z.string().optional(), frequency: z.enum(['weekly', 'monthly']).optional(), rate: z.string().optional(),
  no: z.string().optional(), target: z.enum(['charges', 'late_fee']).optional(),
});

export async function service(_: Result, fd: FormData): Promise<Result> {
  const staff = await requireOps('/loans');
  const p = Servicing.safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Check the form.' };
  const d = p.data;
  const L = await loadState();
  const { S } = L;
  if (!S.bById.has(d.bid)) return { error: 'Borrower not found.' };
  const loan = S.loanByBid.get(d.bid);
  const owed = S.ledger.balance('1200', d.bid), credit = -S.ledger.balance('2000', d.bid);
  if (owed !== d.expectedOwed || credit !== d.expectedCredit) return { error: 'The balance changed. Refresh and review the new amount.' };
  if (d.operation !== 'refund_credit' && (!loan || owed <= 0)) return { error: 'There is no open loan balance to change.' };
  const amount = d.amount ? paisa(Number(d.amount)) : 0;
  const needsAmount = d.operation === 'prepay' || d.operation === 'penalty' || d.operation === 'waive' || d.operation === 'refund_credit';
  if (needsAmount && !(Number.isSafeInteger(amount) && amount > 0)) return { error: 'Enter an amount above zero.' };
  const rows = S.insts.filter(i => i.bid === d.bid);
  const action: Extract<Action, { type: 'service' }> = {
    type: 'service', bid: d.bid, operation: d.operation, requestId: d.requestId, expectedOwed: owed, expectedCredit: credit, amount, note: d.note, by: actorName(staff),
  };

  if (d.operation === 'prepay') {
    if (amount > Math.min(owed, credit)) return { error: 'Record the payment under Add Payments first. Only credit already received can be applied: ' + fmtRs(Math.max(0, credit)) + ' is available.' };
    action.mode = d.mode ?? 'advance';
    if (action.mode !== 'advance') {
      const plan = planPrepayment(loan!, rows, S.today, amount, action.mode);
      if (!plan.ok) return { error: PREPAY_REFUSAL[plan.error] };
    }
  } else if (d.operation === 'settle') {
    const quote = settlementQuote(loan!, rows, S.today);
    if (Number(d.expectedPayoff) !== quote.payoff) return { error: 'The settlement figure changed. Refresh and review it again.' };
    if (credit < quote.payoff) return { error: 'Settling takes ' + fmtRs(quote.payoff) + ' and ' + fmtRs(Math.max(0, credit)) + ' of credit is available. Record ' + fmtRs(quote.payoff - Math.max(0, credit)) + ' more under Add Payments first.' };
    action.amount = quote.payoff;
    action.rebate = quote.rebate;
  } else if (d.operation === 'restructure') {
    const input = {
      n: Number(d.n), firstDue: dayFromIso(d.firstDue ?? '') ?? -1, frequency: d.frequency ?? loan!.terms?.frequency ?? 'weekly',
      annualBps: loan!.terms && d.rate?.trim() ? Math.round(Number(d.rate) * 100) : undefined,
    };
    const plan = planRestructure(loan!, rows, S.today, input);
    if (!plan.ok) return { error: RESTRUCTURE_REFUSAL[plan.error] };
    Object.assign(action, { amount: 0, n: input.n, firstDue: input.firstDue, frequency: input.frequency, ...(input.annualBps === undefined ? {} : { annualBps: input.annualBps }) });
  } else if (d.operation === 'penalty') {
    const refused = lateFeeRefusal(S, d.bid, amount, lateFeeSettings());
    if (refused) return { error: refused };
    const overdue = overdueRows(S, d.bid).sort((a, b) => a.due - b.due);
    const row = d.no ? overdue.find(i => i.no === Number(d.no)) : overdue[0];
    if (!row) return { error: 'Choose an overdue installment.' };
    action.no = row.no;
  } else if (d.operation === 'waive') {
    action.target = d.target ?? 'charges';
    const waivable = rows.reduce((s, i) => { const u = unpaidOf(i); return s + u.lateFee + (action.target === 'charges' ? u.fee + u.interest : 0); }, 0);
    if (amount > waivable) return { error: waivable ? 'At most ' + fmtRs(waivable) + ' of unpaid ' + (action.target === 'late_fee' ? 'late fees' : 'charges and interest') + ' can be waived. Principal is never waived here.' : 'There are no unpaid ' + (action.target === 'late_fee' ? 'late fees' : 'charges') + ' to waive.' };
  } else if (amount > credit) {
    return { error: 'Only ' + fmtRs(Math.max(0, credit)) + ' of credit can be refunded.' };
  }

  await appendAction(L.conn, L.book.id, action);
  const after = await loadState({ conn: L.conn, bookId: L.book.id });
  revalidatePath('/', 'layout');
  return after.S.servicing.some(e => e.id === d.requestId)
    ? { ok: d.operation === 'refund_credit' ? 'Refund decided. It stays payable until you record the payout.' : 'Loan updated. The decision is recorded in its history.' }
    : { error: 'Another update changed this loan first, so nothing was applied. Refresh and review before retrying.' };
}

/** Record the late fees staff ticked, each one checked again against the books as they are at that moment. */
export async function assessLateFees(_: Result, fd: FormData): Promise<Result> {
  const staff = await requireOps('/payments?tab=fees');
  const note = z.string().trim().min(5).max(200).safeParse(fd.get('note'));
  if (!note.success) return { error: 'Record the policy basis for these fees (at least 5 characters).' };
  const picked = Array.from(new Set(fd.getAll('fee').map(String).filter(v => /^B\d{2,4}:\d{1,4}$/.test(v)))).slice(0, 200);
  if (!picked.length) return { error: 'Tick at least one fee to record.' };
  const settings = lateFeeSettings();
  if (!settings.enabled) return { error: 'Late fees are turned off.' };
  let recorded = 0;
  for (const key of picked) {
    const L = await loadState();
    const [bid, no] = key.split(':');
    const proposal = lateFeeProposals(L.S, settings).find(x => x.bid === bid && x.no === Number(no));
    if (!proposal) continue;
    const requestId = randomUUID();
    await appendAction(L.conn, L.book.id, {
      type: 'service', operation: 'penalty', auto: true, bid, no: proposal.no, amount: proposal.amount, requestId, note: note.data, by: actorName(staff),
      expectedOwed: L.S.ledger.balance('1200', bid), expectedCredit: -L.S.ledger.balance('2000', bid),
    });
    if ((await loadState({ conn: L.conn, bookId: L.book.id })).S.servicing.some(e => e.id === requestId)) recorded++;
  }
  revalidatePath('/', 'layout');
  const skipped = picked.length - recorded;
  return recorded ? { ok: 'Recorded ' + recorded + ' late fee' + (recorded === 1 ? '' : 's') + (skipped ? '. ' + skipped + ' no longer applied and were skipped.' : '.') } : { error: 'None of those fees still applied. Refresh the list.' };
}
