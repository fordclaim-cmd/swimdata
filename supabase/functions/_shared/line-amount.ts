/**
 * WHAT A LINE WITH A FRACTIONAL QUANTITY COMES TO, IN WHOLE CENTS.
 *
 * Quote lines take decimal quantities (1.5 hours of labour, 0.5 of a bag), and
 * the quote is invoiced later with each line's stored quantity unchanged
 * (InvoiceCreate prefills them). manage-invoices refuses a line unless
 * `Number.isSafeInteger(quantity * unit_amount)`, with no tolerance
 * (supabase/functions/_shared/invoice-lines.ts, checkInvoiceLines). So the
 * quote forms refuse by exactly that rule: a quote that saves is a quote that
 * can be invoiced.
 *
 * That rule is strict about float noise: 1.1 x $1.00 is 110.00000000000001
 * and 2.3 x $1.00 is 229.99999999999997, so both are refused today, while
 * 1.1 x $100.00, 1.5 x $10.00 and 2.5 x $40.00 come out exact and are fine.
 * Loosening it to an epsilon with Math.round is a follow-up in which
 * invoice-lines.ts imports this helper and manage-invoices is redeployed in the
 * same change. The quote side may only loosen together with the invoice side,
 * never before it.
 *
 * It sits under supabase/functions/_shared/ with no imports so that both the
 * Vite app and a Deno function can load it, and
 * src/test/edge-money/line-amount.test.ts can test it directly.
 */

/**
 * The line's amount in cents, or null when the line cannot be billed: the
 * quantity is not a finite number above 0, the unit price is not whole cents,
 * or quantity times price does not come to a whole number of cents.
 */
export function wholeCentLineAmount(quantity: number, unitCents: number): number | null {
  if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0) return null;
  if (typeof unitCents !== "number" || !Number.isSafeInteger(unitCents)) return null;
  const amount = quantity * unitCents;
  return Number.isSafeInteger(amount) ? amount : null;
}

/** The invoice rule's own words, so the quote and the invoice say the same thing. */
export function lineAmountProblem(lineNumber: number): string {
  return `Line ${lineNumber}: quantity times price must come to a whole number of cents.`;
}
