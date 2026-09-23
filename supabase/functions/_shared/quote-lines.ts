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
