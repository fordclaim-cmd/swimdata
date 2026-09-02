/**
 * WHICH QUOTE A REFUNDED DEPOSIT INVOICE BELONGS TO, AND WHAT ITS LEDGER
 * BECOMES -- as pure functions, so the webhook's decision can be pinned.
 *
 * stripe-webhook's charge.refunded handler has to un-credit
 * quotes.deposit_paid_cents when a deposit invoice is refunded, otherwise the
 * quote keeps reporting a refunded deposit as paid and the next screen that
 * reads it asks the customer for less than they owe. The description is the
 * only link from a deposit invoice back to its quote (see deposit-matcher.ts
 * for why matching it is not a substring test), and the rule the handler
 * lives by is: EXACTLY ONE quote matches, or nothing is written. Zero matches
 * means the link is broken; two means it is ambiguous, and decrementing the
 * wrong quote's ledger is worse than decrementing none.
 *
 * That gate, and the arithmetic under it, were inline in the handler and
 * executed by no runner. They are here now, Deno-free, so that
 * src/test/edge-money/deposit-refund.test.ts can import them.
 */
import { depositDescriptionMatcher } from "./deposit-matcher.ts";

export interface RefundableQuote {
  id: string;
  quote_number: number | null;
  deposit_paid_cents: number | null;
}

export type RefundedDepositPick =
  | { kind: "not_a_deposit" }
  | { kind: "no_match"; count: 0; quoteIds: [] }
  | { kind: "ambiguous"; count: number; quoteIds: string[] }
  | { kind: "match"; quote: RefundableQuote; nextDepositPaidCents: number };

/** Only deposit invoices carry a quote ledger; an ordinary refund must not go looking. */
export function isDepositInvoiceDescription(description: string | null | undefined): boolean {
  return typeof description === "string" && description.toUpperCase().includes("DEPOSIT FOR QUOTE");
}

/** The ledger after a refund: never below zero, never moved by a non-positive refund. */
export function nextDepositPaidCents(current: number | null | undefined, refundedCents: number): number {
  const paid = Math.round(Number(current) || 0);
  const refunded = Number.isFinite(refundedCents) ? Math.max(0, Math.round(refundedCents)) : 0;
  return Math.max(0, paid - refunded);
}

export function pickRefundedDepositQuote(
  quotes: readonly RefundableQuote[],
  description: string | null | undefined,
  refundedCents: number,
): RefundedDepositPick {
  if (!isDepositInvoiceDescription(description)) return { kind: "not_a_deposit" };
  const matches = quotes.filter((q) => depositDescriptionMatcher(q.id, q.quote_number)(description as string));
  if (matches.length === 0) return { kind: "no_match", count: 0, quoteIds: [] };
  if (matches.length > 1) {
    return { kind: "ambiguous", count: matches.length, quoteIds: matches.map((q) => q.id) };
  }
  const quote = matches[0];
  return {
    kind: "match",
    quote,
    nextDepositPaidCents: nextDepositPaidCents(quote.deposit_paid_cents, refundedCents),
  };
}
