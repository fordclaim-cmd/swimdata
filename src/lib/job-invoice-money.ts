import { toCents } from "@/lib/money";

/**
 * Money rules for Create Invoice (/invoices/new), kept out of the page so they
 * can be tested directly: src/test/edge-money/job-invoice-money.test.ts.
 */

/** An invoice already raised against the job, as the prefill reads it. */
export interface JobInvoiceStanding {
  status: string | null;
  amount_paid: number | null;
}

export interface JobPrefillDepositCreditInput {
  /** Lines the prefill puts on the form: the quote's billable lines, or the job's estimate. */
  prefilledLineCount: number;
  /** EVERY invoice on the job, whatever its status. */
  jobInvoices: readonly JobInvoiceStanding[] | null | undefined;
  /** quotes.deposit_paid_cents of the job's quote. */
  quoteDepositPaidCents: number | null | undefined;
}

/**
 * The "Less: Deposit already paid" credit Create Invoice prefills from a job,
 * in cents. 0 means no credit line.
 *
 * The credit has two sources, and each is right only in its own case.
 *
 * What earlier invoices on the job were paid (status 'paid'). A deposit
 * invoice is never among them: its writers set no job_id. The prefill bills
 * the quote's lines again on every invoice from the job, and this credit
 * cancels what was already paid for them. So it is credited only beside
 * prefilled lines. With no line prefilled it cancels nothing, and crediting it
 * billed a later invoice short by everything the customer had paid before.
 *
 * The deposit taken on the quote (the quote row is the deposit ledger, since
 * invoices carry no quote_id). Beside prefilled lines it is credited as it
 * always was. With no line prefilled (a quote of nothing but optional add-ons,
 * where a flat deposit can still be collected) it stands alone, but only while
 * the quote's deposit has not been billed against yet: while the job has no
 * invoice other than void ones. The first live invoice carried the deposit
 * whether or not it has been paid since, so a draft, sent, partial or refunded
 * invoice counts as much as a paid one. A void invoice billed nothing, so its
 * replacement carries the credit.
 */
export function jobPrefillDepositCreditCents({
  prefilledLineCount,
  jobInvoices,
  quoteDepositPaidCents,
}: JobPrefillDepositCreditInput): number {
  const invoices = jobInvoices ?? [];
  const paidOnJobCents = invoices
    .filter((inv) => inv.status === "paid")
    .reduce((sum, inv) => sum + (inv.amount_paid || 0), 0);
  if (paidOnJobCents > 0) return prefilledLineCount > 0 ? paidOnJobCents : 0;

  const quoteDepositCents = Number(quoteDepositPaidCents || 0);
  if (quoteDepositCents <= 0) return 0;
  if (prefilledLineCount > 0) return quoteDepositCents;

  const quoteDepositNotYetBilled = !invoices.some((inv) => inv.status !== "void");
  return quoteDepositNotYetBilled ? quoteDepositCents : 0;
}

/**
 * The amount_due manage-invoices writes for these form lines (unit_amount in
 * dollars, as the form holds it): the page sends each price as whole cents and
 * the function sums quantity * unit_amount.
 */
export function invoiceAmountDueCents(lines: readonly { quantity: number; unit_amount: number }[]): number {
  return lines.reduce((sum, li) => sum + li.quantity * toCents(li.unit_amount), 0);
}
