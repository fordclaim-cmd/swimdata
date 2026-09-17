import { describe, expect, it } from "vitest";
import {
  DEPOSIT_DESCRIPTION_PREFILTER,
  depositDescriptionMatcher,
  escapeForRegExp,
} from "../../../supabase/functions/_shared/deposit-matcher";

/**
 * THE SHARED DEPOSIT MATCHER, ASSERTED DIRECTLY.
 *
 * Four routes can record a deposit against a quote, and each writes a DIFFERENT
 * free-text invoice description. The defence against collecting a deposit twice
 * is that every route recognises every other route's spelling. Until this
 * module existed that rule lived in three hand-copied versions plus a fourth
 * mirror inside a Deno test; they are now one implementation, and this file is
 * what says the one implementation is right.
 *
 * Its companion, deposit-matcher-copies.test.ts, asserts that every route
 * actually imports this module and keeps no local copy. That one is about
 * WIRING. This one is about BEHAVIOUR, and it is written from the real
 * description formats the product emits, not from the shape of the code.
 *
 * The formats, with the source that writes each:
 *
 *   office   src/pages/CollectDeposit.tsx
 *              `Deposit for Quote #<first 8 of the quote id>`
 *   portal   client-portal, ACH/Elements path
 *              `Deposit for Quote <first 8 of the quote id>`
 *   portal   client-portal, card path
 *              `Deposit for Quote #<first 8 of the quote id>`
 *   webhook  stripe-webhook, both deposit paths
 *              `Deposit for Quote #<quote_number> (<first 8 of the quote id>)`
 *              or `Deposit for Quote <first 8 of the quote id>` with no number
 */

/** The quote under test. Its id prefix is 6E9C8C35; it is quote number 30. */
const QUOTE_ID = "6e9c8c35-c3bc-447b-9f4c-f24edd5a126e";
const OTHER_ID = "a1b2c3d4-0000-0000-0000-000000000000";
const NUMBER = 30;

const match = (description: string | null, quoteNumber: unknown = NUMBER, quoteId = QUOTE_ID) =>
  depositDescriptionMatcher(quoteId, quoteNumber)(description);

describe("the four descriptions this product actually writes", () => {
  it("office: `Deposit for Quote #<id prefix>`", () => {
    expect(match("Deposit for Quote #6E9C8C35")).toBe(true);
  });

  it("portal ACH/Elements: `Deposit for Quote <id prefix>`", () => {
    expect(match("Deposit for Quote 6E9C8C35")).toBe(true);
  });

  it("portal card: `Deposit for Quote #<id prefix>`", () => {
    expect(match("Deposit for Quote #6E9C8C35")).toBe(true);
  });

  it("webhook: `Deposit for Quote #<number> (<id prefix>)`", () => {
    expect(match("Deposit for Quote #30 (6E9C8C35)")).toBe(true);
  });

  it("webhook fallback when the quote has no number: `Deposit for Quote <id prefix>`", () => {
    // The webhook falls back to the bare id-prefix spelling. The quote still
    // HAS a number in this case only if quote_number was present; the fallback
    // description carries the prefix either way, which is why the prefix arm of
    // the rule is the one that catches all four spellings on its own.
    expect(match("Deposit for Quote 6E9C8C35", null)).toBe(true);
  });
});

describe("the id-prefix arm", () => {
  it("is case-insensitive on both sides", () => {
    // Descriptions are written with an uppercased prefix today, but the id in
    // the database is lowercase and nothing enforces the casing of free text.
    expect(match("deposit for quote #6e9c8c35")).toBe(true);
    expect(match("DEPOSIT FOR QUOTE #6E9C8C35")).toBe(true);
  });

  it("does not match another quote's prefix", () => {
    expect(match("Deposit for Quote #A1B2C3D4", null)).toBe(false);
  });

  it("uses the first 8 characters only, so a full uuid still matches", () => {
    expect(match(`Deposit for Quote ${QUOTE_ID.toUpperCase()}`, null)).toBe(true);
  });

  it("catches this quote's own prefix inside another quote's webhook description", () => {
    // `Deposit for Quote #<other number> (<this prefix>)` cannot be written by
    // the product, but the direction matters: the prefix arm is a substring
    // test and over-counting money already paid can only ever REFUSE a charge,
    // never duplicate one.
    expect(match("Deposit for Quote #999 (6E9C8C35)")).toBe(true);
  });
});

describe("the quote-number arm is anchored on the right", () => {
  /**
   * `#30` is a substring of `#302`. This is not hypothetical: on the volume
   * tenant the quote numbers run 1..302 and 100 of the pairs are prefixes of
   * each other. The unanchored `.includes()` this rule replaced reported quote
   * #30's deposit as already paid off quote #302's invoice, and refused a
   * deposit that had never been paid at all.
   */
  it("#30 matches #30", () => {
    expect(match("Deposit for Quote #30 (A1B2C3D4)")).toBe(true);
  });

  it("#30 does NOT match #302", () => {
    expect(match("Deposit for Quote #302 (A1B2C3D4)")).toBe(false);
  });

  it("#30 does NOT match #300 or #309", () => {
    expect(match("Deposit for Quote #300 (A1B2C3D4)")).toBe(false);
    expect(match("Deposit for Quote #309 (A1B2C3D4)")).toBe(false);
  });

  it("#1 does NOT match #100 — the live prefix collision, at the other end", () => {
    expect(match("Deposit for Quote #100 (A1B2C3D4)", 1, OTHER_ID.replace("a1b2c3d4", "00000000"))).toBe(false);
  });

  it("#30 does NOT match #130 — the `#` is the left anchor", () => {
    // The explicit anchor in the pattern is `(?!\d)` on the right, but the `#`
    // is doing the same job on the left: the digits have to follow the hash
    // immediately. Asserted so that dropping the `#` from the pattern (an easy
    // "simplification" once the spellings all carry a prefix too) fails here.
    expect(match("Deposit for Quote #130 (A1B2C3D4)")).toBe(false);
  });

  it("#3 does NOT match #30 — the same collision one digit shorter", () => {
    expect(match("Deposit for Quote #30 (A1B2C3D4)", 3)).toBe(false);
  });

  it("a non-digit after the number is fine — #30A matches", () => {
    expect(match("Deposit for Quote #30A")).toBe(true);
  });

  it("needs the `#`: a bare number does not match", () => {
    expect(match("Deposit for Quote 30", 30, OTHER_ID)).toBe(false);
  });
});

describe("a quote with no number falls back to the id prefix alone", () => {
  /**
   * quotes.quote_number is `integer` and NULLABLE in the live schema, so this
   * is a real row shape and not a defensive hypothetical.
   *
   * The dangerous version of this is an EMPTY pattern: `new RegExp("#(?!\\d)")`
   * matches ANY `#` not followed by a digit, in ANY invoice description on that
   * customer's account. Every such invoice would be counted as a payment
   * against this quote and the deposit refused. null, undefined and "" all have
   * to mean "no number", because the value arrives from PostgREST as JSON.
   */
  for (const empty of [null, undefined, ""]) {
    describe(`quoteNumber = ${JSON.stringify(empty)}`, () => {
      it("still matches on the id prefix", () => {
        expect(match("Deposit for Quote 6E9C8C35", empty)).toBe(true);
      });

      it("does not match a bare `#` followed by a letter", () => {
        expect(match("Deposit for Quote #A1B2C3D4", empty)).toBe(false);
        expect(match("Invoice #A-2026-04 for pool service", empty)).toBe(false);
      });

      it("does not match an unrelated numbered invoice", () => {
        expect(match("Deposit for Quote #302", empty)).toBe(false);
      });

      it("does not match an invoice with no `#` at all", () => {
        expect(match("Monthly Pool Service", empty)).toBe(false);
      });
    });
  }

  it("quote number 0 is a NUMBER, not an absent one", () => {
    // `0` is falsy. A guard written as `if (!quoteNumber)` would drop it and
    // silently stop recognising that quote's webhook deposits.
    expect(match("Deposit for Quote #0 (A1B2C3D4)", 0)).toBe(true);
    expect(match("Deposit for Quote #01 (A1B2C3D4)", 0)).toBe(false);
  });
});

describe("descriptions that are not deposits", () => {
  it("null and empty descriptions never match", () => {
    expect(match(null)).toBe(false);
    expect(match("")).toBe(false);
    expect(match(null, null)).toBe(false);
  });

  it("an unrelated invoice for the same customer does not match", () => {
    expect(match("Monthly Pool Service - June")).toBe(false);
    expect(match("Filter replacement")).toBe(false);
  });

  it("a REFUND that quotes this quote's prefix DOES match — pinned, not endorsed", () => {
    // The matcher reads descriptions, not intent. `invoices.status` is what
    // tells the reconciliation money went back to the customer; that judgement
    // lives in _shared/deposit-reconciliation.ts and deliberately not here.
    // Written down so that a reader does not conclude this rule filters
    // refunds out.
    expect(match("Refund for Quote 6E9C8C35", null)).toBe(true);
  });
});

describe("the quote number is escaped before it becomes a RegExp", () => {
  /**
   * quotes.quote_number is an integer today, so no metacharacter can reach
   * this. Escaping is on principle: the day the column stops being an integer
   * must not be the day the guard starts matching the wrong invoices.
   */
  it("escapeForRegExp neutralises every metacharacter it claims to", () => {
    expect(escapeForRegExp("3+0")).toBe("3\\+0");
    expect(escapeForRegExp(".*+?^${}()|[]\\")).toBe("\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\");
    expect(escapeForRegExp("30")).toBe("30");
  });

  it("a metacharacter in the number matches literally, not as a pattern", () => {
    expect(match("Deposit for Quote #3+0", "3+0", OTHER_ID)).toBe(true);
    // Unescaped, `#3+0` would be "one or more 3s then a 0" and would match #30.
    expect(match("Deposit for Quote #30", "3+0", OTHER_ID)).toBe(false);
  });

  it("does not throw on a value that is not a valid pattern on its own", () => {
    expect(() => match("Deposit for Quote #x", "(")).not.toThrow();
    expect(match("Deposit for Quote #(", "(", OTHER_ID)).toBe(true);
  });
});

describe("the matcher is a factory, and each predicate is independent", () => {
  it("one predicate can be reused across a list without carrying state", () => {
    // The RegExp is built once per quote and reused per row. A `/g` flag would
    // make `.test()` stateful and every other row would silently miss.
    const matches = depositDescriptionMatcher(QUOTE_ID, NUMBER);
    const rows = [
      "Deposit for Quote #30 (A1B2C3D4)",
      "Deposit for Quote #30 (A1B2C3D4)",
      "Deposit for Quote #30 (A1B2C3D4)",
    ];
    expect(rows.map(matches)).toEqual([true, true, true]);
  });

  it("two quotes' predicates do not interfere", () => {
    const thirty = depositDescriptionMatcher(QUOTE_ID, 30);
    const threeOhTwo = depositDescriptionMatcher(OTHER_ID, 302);
    expect(thirty("Deposit for Quote #302 (A1B2C3D4)")).toBe(false);
    expect(threeOhTwo("Deposit for Quote #302 (A1B2C3D4)")).toBe(true);
  });
});

describe("the PostgREST prefilter", () => {
  /**
   * Every deposit route (client-portal, collect-deposit, stripe-webhook and the
   * office screen) narrows the invoice read with this before the JS matcher
   * decides. It is exported from the same module as the matcher so the two
   * cannot drift: a prefilter that stopped matching a spelling the matcher still
   * knows would hide those deposits from the route, and the route would charge
   * the customer again.
   *
   * A wide `%...%` on the shared prefix rather than an assembled `.or()`: quote
   * numbers and id prefixes are interpolated values and PostgREST's filter
   * grammar has delimiters they could contain.
   */
  it("is the substring every description this product writes contains", () => {
    expect(DEPOSIT_DESCRIPTION_PREFILTER).toBe("%Deposit for Quote%");
    const inner = DEPOSIT_DESCRIPTION_PREFILTER.replace(/%/g, "");
    for (const description of [
      "Deposit for Quote #6E9C8C35",
      "Deposit for Quote 6E9C8C35",
      "Deposit for Quote #30 (6E9C8C35)",
    ]) {
      expect(description).toContain(inner);
    }
  });

  it("would not have found the office screen's own deposits on its own", () => {
    // Why the ILIKE is a PREFILTER and never the authority: it cannot tell
    // which quote a row belongs to. Both of these survive it; only one is this
    // quote's.
    expect(match("Deposit for Quote #6E9C8C35", null)).toBe(true);
    expect(match("Deposit for Quote #A1B2C3D4", null)).toBe(false);
  });
});
