/**
 * WHAT A QUOTE'S DEPOSIT ASKS FOR.
 *
 * QT-06. A quote stores its deposit as three columns: deposit_mode ("deposit"
 * when there is one), deposit_type ("percent", or a flat amount) and
 * deposit_value (a percentage, or DOLLARS for a flat amount). Ten places turned
 * those into cents, each with its own copy of the arithmetic:
 *
 *   collect-deposit/index.ts            the office charge and manual record
 *   client-portal/index.ts (3 copies)   get_quote, the deposit intent, the capture re-check
 *   stripe-webhook/index.ts (2 copies)  the checkout and payment-intent credits
 *   send-quote-email/index.ts           the amount named in the email
 *   src/pages/CollectDeposit.tsx        the office screen
 *   src/pages/QuoteDetail.tsx (2)       the quote page and its line editor
 *   src/components/ClientPreviewDialog  View as Client
 *
 * Not one of them compared the result with amount_total. The quote page's
 * editor accepted a $500 deposit on a $150 quote, and the portal intent and
 * Collect Deposit then asked the homeowner for $500.
 *
 * So there are two answers here, on purpose:
 *
 *   configuredDepositCents  what the office typed, NOT capped. The editors use
 *                           it to refuse a deposit above the total.
 *   requiredDepositCents    what a homeowner can be asked for. Never more than
 *                           the quote total, and never below zero.
 *
 * Both return null when the quote has no deposit (any mode but "deposit", or a
 * value that is not a positive number), and every caller keeps its own fallback
 * for that case: collect-deposit charges the whole quote, the portal asks for
 * nothing. A "schedule" mode has never been stored or honoured as a deposit, so
 * it is no deposit here as well.
 *
 * Same layout as deposit-matcher.ts: no imports, so the Deno functions and the
 * Vite screens load this one file and src/test/edge-money/quote-deposit.test.ts
 * tests it directly and holds every reader above to it.
 */

export interface QuoteDepositTerms {
  deposit_mode: string | null | undefined;
  deposit_type: string | null | undefined;
  deposit_value: number | string | null | undefined;
}

/**
 * The deposit as configured, in cents, against `totalCents`. A percent is that
 * share of the total; anything else is a flat amount stored in dollars. Not
 * capped: an editor needs to see a deposit above the total to refuse it.
 */
export function configuredDepositCents(terms: QuoteDepositTerms, totalCents: number): number | null {
  if (terms.deposit_mode !== "deposit") return null;
  const value = Number(terms.deposit_value);
  if (!Number.isFinite(value) || value <= 0) return null;
  return terms.deposit_type === "percent" ? Math.round((totalCents * value) / 100) : Math.round(value * 100);
}

/**
 * What the homeowner can be asked for as this quote's deposit, in cents: the
 * configured deposit, never more than the quote total and never below zero.
 */
export function requiredDepositCents(
  quote: QuoteDepositTerms & { amount_total: number | string | null | undefined },
): number | null {
  const totalCents = Math.max(0, Math.round(Number(quote.amount_total) || 0));
  const configured = configuredDepositCents(quote, totalCents);
  return configured === null ? null : Math.min(configured, totalCents);
}
