/**
 * WHICH QUOTE LINES THE CUSTOMER ACTUALLY BOUGHT.
 *
 * A quote line has no "optional" column. QuoteCreate and QuoteDetail mark an
 * add-on by writing "[OPTIONAL] " in front of its description, and leave that
 * line out of quotes.amount_total. Nothing records a customer taking one up:
 * the portal has no control for it, and "Mark as optional" can be unticked
 * (removing the prefix and adding the line to amount_total) only while the
 * quote is a draft. So a line that still carries the prefix is not billed by
 * default. An add-on the customer accepts after the quote was sent is billed
 * from the invoice form, which lists the quote's add-ons (optionalQuoteLines)
 * for the office to add one by one (IP-56).
 *
 * Create Invoice from a job used to copy every quote line onto the invoice and
 * billed declined add-ons at full price. That filter was written once, inline,
 * and lost in a merge; this module is where the rule lives now.
 *
 * The prefix is matched exactly, trailing space included, with no trimming or
 * case-folding. That is what the writers produce and what QuoteDetail parses
 * back when it recomputes amount_total, so the billable lines always add up to
 * the total the customer approved.
 *
 * It sits under supabase/functions/_shared/ with no imports so that both the
 * Vite app and a Deno function can load it, and
 * src/test/edge-money/quote-lines.test.ts can test it directly.
 */

export const OPTIONAL_QUOTE_LINE_PREFIX = "[OPTIONAL] ";

export function isOptionalQuoteLine(description: string | null | undefined): boolean {
  return typeof description === "string" && description.startsWith(OPTIONAL_QUOTE_LINE_PREFIX);
}

/** The quote lines to bill, in their original order and as the same rows. */
export function billableQuoteLines<T extends { description: string | null }>(
  lines: readonly T[] | null | undefined,
): T[] {
  return (lines ?? []).filter((line) => !isOptionalQuoteLine(line.description));
}

/**
 * A quote line as the portal shows it (QT-23). The portal printed the stored
 * description raw, so the homeowner read "[OPTIONAL] Heater: upgrade" and took
 * the add-on's price for part of the total. The writers store "Name: detail",
 * so this splits on the first ": " (a bare colon, as in "2:1", is part of the
 * name) and removes only the leading storage prefix, by position rather than
 * by replace(), so text the office typed later in the line is left alone.
 */
export function quoteLineParts(description: string | null | undefined): { name: string; detail: string; optional: boolean } {
  const raw = typeof description === "string" ? description : "";
  const optional = isOptionalQuoteLine(raw);
  const text = optional ? raw.slice(OPTIONAL_QUOTE_LINE_PREFIX.length) : raw;
  const at = text.indexOf(": ");
  if (at < 0) return { name: text, detail: "", optional };
  return { name: text.slice(0, at), detail: text.slice(at + 2), optional };
}

/**
 * The number a homeowner sees on a quote: the office's quote_number padded to
 * three digits, as QuoteDetail and the quote email show it. An id prefix is the
 * fallback only for a row with no number, so the portal never names a quote
 * differently from the email that linked to it.
 */
export function quoteDisplayNumber(quoteNumber: unknown, id: string): string {
  const n = typeof quoteNumber === "number" ? quoteNumber : typeof quoteNumber === "string" && quoteNumber.trim() !== "" ? Number(quoteNumber) : NaN;
  if (Number.isFinite(n)) return String(n).padStart(3, "0");
  return id.slice(0, 8).toUpperCase();
}

const cents = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

/**
 * The totals block under a quote's lines, rebuilt with the writers' formula
 * (QuoteCreate and QuoteDetail): the subtotal is the billable lines, tax is on
 * what is left after the discount, and the total is subtotal - discount + tax.
 * Integer cents throughout, and a missing or unreadable figure counts as 0.
 *
 * totalCents is always the stored amount_total, which is what the customer is
 * asked to approve. `reconciles` says whether the rebuilt figures add up to it;
 * when they do not (an old or hand-edited row), the page leaves the Subtotal
 * out rather than show a breakdown that does not sum to the Total.
 */
export function quoteTotalsBreakdown(input: {
  lines: readonly { description: string | null; amount?: unknown }[] | null | undefined;
  amountTotalCents: unknown;
  discountCents: unknown;
  taxRate: unknown;
}): { subtotalCents: number; discountCents: number; taxRate: number; taxCents: number; totalCents: number; reconciles: boolean } {
  const subtotalCents = billableQuoteLines(input.lines).reduce((sum, l) => sum + cents(l.amount), 0);
  const discountCents = cents(input.discountCents);
  const rate = Number(input.taxRate);
  const taxRate = Number.isFinite(rate) ? rate : 0;
  const taxCents = taxRate > 0 ? Math.round(((subtotalCents - discountCents) * taxRate) / 100) : 0;
  const totalCents = cents(input.amountTotalCents);
  return {
    subtotalCents,
    discountCents,
    taxRate,
    taxCents,
    totalCents,
    reconciles: subtotalCents - discountCents + taxCents === totalCents,
  };
}

/**
 * A quote line's stored description, `${optional ? "[OPTIONAL] " : ""}${name}: ${description}`,
 * back as its parts. The prefix is removed with slice(), never replace(), so a
 * second "[OPTIONAL] " inside the description body survives, and the split is
 * on the first ": " so a name like "Pump 2:1 Ratio" stays whole. This is the
 * rule JobDetail's parseLineDescription already follows; the printed quote
 * (QT-31) reads it from here.
 */
export function splitQuoteLineDescription(raw: string | null | undefined): {
  name: string;
  description: string;
  optional: boolean;
} {
  // Same rule as quoteLineParts (the portal's reader, QT-23); one implementation.
  const { name, detail, optional } = quoteLineParts(raw);
  return { name, description: detail, optional };
}

/** The quote's add-ons: every line billableQuoteLines leaves out, in order and as the same rows. */
export function optionalQuoteLines<T extends { description: string | null }>(
  lines: readonly T[] | null | undefined,
): T[] {
  return (lines ?? []).filter((line) => isOptionalQuoteLine(line.description));
}

/**
 * An add-on's name without the prefix, for the line the invoice bills. Only the
 * one leading prefix goes: slice, not replace, so a body that mentions
 * "[OPTIONAL] " again keeps it, as JobDetail's parser does.
 */
export function quoteAddOnDescription(description: string | null | undefined): string {
  const text = description ?? "";
  return isOptionalQuoteLine(text) ? text.slice(OPTIONAL_QUOTE_LINE_PREFIX.length) : text;
}
