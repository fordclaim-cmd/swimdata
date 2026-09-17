/**
 * THE CANONICAL "is this invoice a deposit against THIS quote?" rule.
 *
 * ── Why this file exists ─────────────────────────────────────────────────────
 *
 * The entire defence against collecting a deposit twice is that all three
 * routes that can take one recognise each other's invoice descriptions. A
 * description is not a key; it is free text, and four different call sites
 * write four different spellings of it:
 *
 *   office  (src/pages/CollectDeposit.tsx:408,478,490)
 *       `Deposit for Quote #<first 8 of the quote id>`
 *   portal  (client-portal/index.ts:944, the ACH/Elements path)
 *       `Deposit for Quote <first 8 of the quote id>`
 *   portal  (client-portal/index.ts:899, the card path)
 *       `Deposit for Quote #<first 8 of the quote id>`
 *   webhook (stripe-webhook/index.ts:573-575)
 *       `Deposit for Quote #<quote_number> (<first 8 of the quote id>)`
 *       falling back to `Deposit for Quote <first 8 of the quote id>` when the
 *       quote carries no number.
 *
 * Until this file existed the rule that reads those four spellings lived in
 * THREE independent copies -- src/pages/CollectDeposit.tsx, client-portal, and
 * an inline copy in collect-deposit -- plus a fourth hand-written mirror in
 * collect-deposit/index.test.ts, with nothing anywhere asserting they agree. A
 * one-line edit to any one of them silently reopened the defect, and the way
 * you would find out is a customer being charged their deposit twice.
 *
 * All of them are gone. This module is the only implementation.
 *
 * ── Why it is under supabase/functions/_shared/ ──────────────────────────────
 *
 * Because that is the one directory both build systems can reach.
 *
 *   Deno side: `supabase functions deploy` bundles a function together with the
 *     files it imports from `../_shared/`. That is a proven pattern in this
 *     repo -- collect-deposit already imports ../_shared/tenant.ts and
 *     ../_shared/stripe-connect.ts. Files OUTSIDE supabase/functions/ are not
 *     bundled, so a module under src/ could not have worked.
 *   Vite side: this is a plain .ts file inside the project root with ZERO
 *     imports and no Deno globals, so Vite bundles it and `tsc -b` typechecks
 *     it like any other module (tsconfig.app.json sets
 *     allowImportingTsExtensions, so the Deno-style `.ts` specifier is legal
 *     from src/ as well). Proven: src/test/edge-money/deposit-matcher-copies.test.ts
 *     imports this file from the browser side and runs under vitest.
 *
 * So it must import nothing, ever. The moment this file grows an import of
 * `Deno`, of an https:// URL, or of anything under src/, one of the two sides
 * stops being able to load it.
 *
 * ── Who imports this ─────────────────────────────────────────────────────────
 *
 *   src/pages/CollectDeposit.tsx              the office screen (Vite)
 *   supabase/functions/client-portal          the homeowner portal (Deno)
 *   supabase/functions/collect-deposit        the office checkout (Deno)
 *   supabase/functions/stripe-webhook         the settlement path (Deno)
 *
 * src/test/edge-money/deposit-matcher-copies.test.ts is the guard. It runs every
 * route against one fixture table and FAILS a route that imports this module
 * while also keeping a local copy -- a half-migration is how you get four copies
 * instead of three. src/test/edge-money/deposit-matcher.test.ts asserts this
 * module's own behaviour against the real description formats.
 *
 * src/pages/InvoiceCreate.tsx does NOT belong on the list above and never did:
 * it credits a deposit off `invoices.job_id` + `status = paid` and off
 * quotes.deposit_paid_cents, and reads no description at all.
 */

/**
 * The PostgREST prefilter that narrows the invoice read before the JS matcher
 * decides. Deliberately a wide `%...%` on the shared prefix rather than an
 * assembled `.or()`: quote numbers and id prefixes are interpolated values and
 * PostgREST's filter grammar has delimiters they could contain.
 *
 * collect-deposit, client-portal, stripe-webhook and src/pages/CollectDeposit.tsx
 * all pass THIS CONSTANT to `.ilike("description", ...)`, so the prefilter and
 * the matcher below cannot drift apart -- a prefilter that stopped matching a
 * spelling the matcher still knows would make those deposits invisible to the
 * route, and the route would charge again. Every route must read the same rows:
 * reconcileDepositPaid lets a matched refunded invoice LOWER the paid figure, so
 * a route reading a wider set could offer a deposit the others refuse. The
 * guard test fails a route that drops the prefilter.
 */
export const DEPOSIT_DESCRIPTION_PREFILTER = "%Deposit for Quote%";

/**
 * Quote numbers are integers in this schema (verified live against
 * nehptsmfefgekpbjflqg: quotes.quote_number is `integer`, nullable), but a
 * value that becomes a RegExp is escaped on principle: the day one is not an
 * integer must not be the day this guard starts matching the wrong invoices.
 */
export function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Build the predicate for one quote.
 *
 * Two ways to match, OR'd:
 *
 *   1. The first 8 characters of the quote id, uppercased. Every one of the
 *      four spellings above carries it, so this alone catches all four.
 *   2. `#<quote_number>` ANCHORED ON THE RIGHT with `(?!\d)`.
 *
 * The anchor is not hypothetical. `#30` is a substring of `#302`, and on the
 * volume tenant the quote numbers run 1..302 with 100 prefix pairs among them.
 * The unanchored `.includes()` this replaced reported quote #30's deposit as
 * already paid off quote #302's invoice, and refused a deposit that had never
 * been paid.
 *
 * `quoteNumber` is typed `unknown` on purpose -- it arrives from a PostgREST
 * row, i.e. from JSON, and null/undefined/"" all have to mean "this quote has
 * no number, match on the id prefix alone". An empty pattern here would build
 * `/#(?!\d)/`, which matches ANY `#` not followed by a digit in ANY invoice
 * description on the account.
 */
export function depositDescriptionMatcher(
  quoteId: string,
  quoteNumber: unknown,
): (d: string | null) => boolean {
  const idPrefix = String(quoteId).slice(0, 8).toUpperCase();
  const numberRe =
    quoteNumber === null || quoteNumber === undefined || String(quoteNumber) === ""
      ? null
      : new RegExp(`#${escapeForRegExp(String(quoteNumber))}(?!\\d)`);
  return (description: string | null) => {
    const d = (description || "").toUpperCase();
    return d.includes(idPrefix) || (numberRe !== null && numberRe.test(d));
  };
}
