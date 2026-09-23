/**
 * WHICH QUOTE LINES THE CUSTOMER ACTUALLY BOUGHT.
 *
 * A quote line has no "optional" column. QuoteCreate and QuoteDetail mark an
 * add-on by writing "[OPTIONAL] " in front of its description, and leave that
 * line out of quotes.amount_total. Nothing records a customer taking one up:
 * the portal has no control for it, and the office accepts an add-on by
 * unticking "Mark as optional", which removes the prefix and adds the line to
 * amount_total. So a line that still carries the prefix was never ordered and
 * is not billable.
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
  let text = raw ?? "";
  const optional = isOptionalQuoteLine(text);
  if (optional) text = text.slice(OPTIONAL_QUOTE_LINE_PREFIX.length);
  const idx = text.indexOf(": ");
  if (idx < 0) return { name: text, description: "", optional };
  return { name: text.slice(0, idx), description: text.slice(idx + 2), optional };
}
