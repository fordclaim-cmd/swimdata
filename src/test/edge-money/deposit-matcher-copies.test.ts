import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import {
  DEPOSIT_DESCRIPTION_PREFILTER,
  depositDescriptionMatcher as canonicalMatcher,
} from "../../../supabase/functions/_shared/deposit-matcher";

/**
 * EVERY DEPOSIT ROUTE, RUN AGAINST ONE TABLE OF DESCRIPTIONS.
 *
 * -- The defect this closes --------------------------------------------------
 *
 * `depositDescriptionMatcher` used to exist in three independent copies:
 *
 *   src/pages/CollectDeposit.tsx                (the office screen)
 *   supabase/functions/client-portal/index.ts   (the homeowner portal)
 *   supabase/functions/collect-deposit/index.ts (inline, no function)
 *
 * The ENTIRE defence against charging a deposit twice is that all three
 * recognise each other's invoice descriptions. They were logically identical
 * and NOTHING anywhere asserted that. A one-line edit to any one of them
 * silently reopened the defect, and the way you find out is a customer being
 * charged their deposit twice.
 *
 * -- They are now ONE module, and this is what holds them there ---------------
 *
 * All three import supabase/functions/_shared/deposit-matcher.ts, the one
 * directory both build systems reach (this file imports it from the Vite side;
 * `../_shared/*.ts` is the proven Deno-side pattern). So for each route this
 * suite asserts two things:
 *
 *   1. It imports the shared module and keeps NO local copy. A route that does
 *      both FAILS -- a half-migration is how you get four copies instead of
 *      three. A route that has gone back to a local copy has that copy lifted
 *      out of its own source, compiled, and run against the fixtures below, so
 *      the drift is caught on BEHAVIOUR and not merely reported as "changed".
 *      Normalised-source comparison would fail on a renamed local and pass on
 *      a changed regex -- exactly backwards.
 *   2. Its PostgREST prefilter is what it is declared to be.
 *
 * The extraction machinery below is therefore dormant while the migration
 * holds. It is deliberately kept: it is the half of this guard that has teeth
 * the day somebody pastes the rule back into a route.
 *
 * src/test/edge-money/deposit-matcher.test.ts is the companion. It asserts the
 * shared module's own behaviour directly, so these fixtures are never the only
 * thing standing behind the rule.
 *
 * ── If extraction breaks ─────────────────────────────────────────────────────
 *
 * The anchors below are exact source lines. If one is edited, extraction throws
 * and this suite goes RED. That is the intended direction: the failure of a
 * guard must be noisy. Re-anchor it, do not delete it.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");

const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

// ── source slicing ───────────────────────────────────────────────────────────
//
// Line-anchored on purpose. A brace matcher would have to tokenise: the very
// function being extracted contains the character class /[.*+?^${}()|[\]\\]/,
// which carries unbalanced brackets, and the matcher body contains a template
// literal with `${...}` in it.

function linesOf(src: string): string[] {
  return src.split(/\r?\n/);
}

function indentOf(line: string): string {
  return line.slice(0, line.length - line.trimStart().length);
}

function findStart(lines: string[], startsWith: string, where: string): number {
  const i = lines.findIndex((l) => l.trim().startsWith(startsWith));
  if (i < 0) {
    throw new Error(
      `deposit-matcher guard: could not find the line starting \`${startsWith}\` in ${where}. ` +
        `The copy moved or was renamed. Re-anchor this guard — do not delete it.`,
    );
  }
  return i;
}

/** From an anchor line to the first line at the SAME indent whose trimmed text is `endTrimmed`. */
function block(src: string, startsWith: string, endTrimmed: string, where: string): string {
  const lines = linesOf(src);
  const i = findStart(lines, startsWith, where);
  const indent = indentOf(lines[i]);
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j].trim() === endTrimmed && indentOf(lines[j]) === indent) {
      return lines.slice(i, j + 1).join("\n");
    }
  }
  throw new Error(
    `deposit-matcher guard: found \`${startsWith}\` in ${where} but no closing \`${endTrimmed}\` at indent ${indent.length}.`,
  );
}

/** From an anchor line through the first line that ends the statement with `;`. */
function statement(src: string, startsWith: string, where: string): string {
  const lines = linesOf(src);
  const i = findStart(lines, startsWith, where);
  for (let j = i; j < lines.length; j++) {
    if (lines[j].trimEnd().endsWith(";")) return lines.slice(i, j + 1).join("\n");
  }
  throw new Error(`deposit-matcher guard: statement starting \`${startsWith}\` in ${where} never terminates.`);
}

type Matcher = (quoteId: string, quoteNumber: unknown) => (d: string | null) => boolean;

/**
 * Compile an extracted TypeScript fragment and hand back its matcher.
 *
 * `typescript`, not esbuild: esbuild's entry point asserts
 * `new TextEncoder().encode("") instanceof Uint8Array`, which is FALSE under
 * jsdom — jsdom installs its own TextEncoder whose output is a different realm's
 * Uint8Array — so importing esbuild here throws before a single test runs.
 * (Measured, 2026-08-26: "Invariant violation ... your JavaScript environment is
 * broken".) transpileModule is pure JavaScript and is the same compiler
 * `npm run typecheck` already depends on.
 */
function compileMatcher(tsFragment: string, where: string): Matcher {
  let js: string;
  try {
    js = ts.transpileModule(tsFragment, {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None },
      reportDiagnostics: false,
    }).outputText;
  } catch (e) {
    throw new Error(`deposit-matcher guard: extracted fragment from ${where} does not compile.\n${tsFragment}\n${e}`);
  }
  return new Function(`${js}\nreturn depositDescriptionMatcher;`)() as Matcher;
}

// ── the three copies ─────────────────────────────────────────────────────────

const SHARED_IMPORT = /from\s+["'][^"']*_shared\/deposit-matcher(\.ts)?["']/;

interface Route {
  /** How this route is described in every comment in the codebase. */
  name: string;
  file: string;
  /** Pull the matcher out of the file's own source. */
  extract: (src: string) => string;
  /**
   * Does this route narrow the invoice read with the PostgREST prefilter before
   * the JS matcher decides? A DECLARED value, not a discovered one.
   */
  prefilter: boolean;
  prefilterWhy: string;
}

const ROUTES: Route[] = [
  {
    name: "office (src/pages/CollectDeposit.tsx)",
    file: "src/pages/CollectDeposit.tsx",
    extract: (src) =>
      [
        statement(src, "const escapeForRegExp =", "src/pages/CollectDeposit.tsx"),
        block(src, "function depositDescriptionMatcher(", "}", "src/pages/CollectDeposit.tsx"),
      ].join("\n"),
    // KNOWN DIVERGENCE, pinned below. This screen reads every invoice for the
    // customer and lets the JS matcher decide, with the reasoning in the comment
    // above its depositInvoices query. The consequence is that it can count one
    // the other two never even fetch — see the "Refund for Quote" fixture.
    prefilter: false,
    prefilterWhy:
      "CollectDeposit.tsx omits it deliberately: 'the JS matcher is the authority in the other two routes as well'.",
  },
  {
    name: "portal (supabase/functions/client-portal/index.ts)",
    file: "supabase/functions/client-portal/index.ts",
    extract: (src) =>
      [
        block(src, "function escapeForRegExp(", "}", "client-portal/index.ts"),
        block(src, "function depositDescriptionMatcher(", "}", "client-portal/index.ts"),
      ].join("\n"),
    prefilter: true,
    prefilterWhy: "client-portal/index.ts, on all three of its deposit reads.",
  },
  {
    name: "checkout (supabase/functions/collect-deposit/index.ts, inline)",
    file: "supabase/functions/collect-deposit/index.ts",
    // This copy is not a function at all: it is two consts and a `.filter()`
    // predicate inline in the handler. Reassembled here into the same shape as
    // the other two so one table can drive all three. The reassembly renames
    // NOTHING — every token of the logic is the file's own.
    extract: (src) => {
      const where = "collect-deposit/index.ts";
      const idPrefix = statement(src, "const idPrefix = String(quote.id)", where);
      const numberRe = statement(src, "const quoteNumberRe = quote.quote_number", where);
      const filter = block(src, ".filter((i: { description: string | null }) => {", "})", where);
      const predicateBody = linesOf(filter).slice(1, -1).join("\n");
      return [
        block(src, "function escapeForRegExp(", "}", where),
        "function depositDescriptionMatcher(quoteId: string, quoteNumber: unknown) {",
        "  const quote = { id: quoteId, quote_number: quoteNumber } as { id: string; quote_number: unknown };",
        idPrefix,
        numberRe,
        "  return (description: string | null) => {",
        "    const i = { description };",
        predicateBody,
        "  };",
        "}",
      ].join("\n");
    },
    prefilter: true,
    prefilterWhy: "collect-deposit/index.ts, on its prior-deposit read.",
  },
];

const compiled = new Map<string, Matcher | "migrated">();

beforeAll(() => {
  for (const route of ROUTES) {
    const src = read(route.file);
    const importsShared = SHARED_IMPORT.test(src);
    const hasLocalCopy = /depositDescriptionMatcher\s*\(quoteId|const idPrefix = String\(quote\.id\)/.test(src);
    if (importsShared && hasLocalCopy) {
      throw new Error(
        `deposit-matcher guard: ${route.file} imports _shared/deposit-matcher.ts AND still defines its own copy. ` +
          `That is four copies, not three. Delete the local one.`,
      );
    }
    compiled.set(route.name, importsShared ? "migrated" : compileMatcher(route.extract(src), route.file));
  }
});

// ── the fixture table ────────────────────────────────────────────────────────
//
// Every one of the four description spellings actually written by this product
// is in here, plus the near-miss that was measured live.

const QUOTE_ID = "6e9c8c35-c3bc-447b-9f4c-f24edd5a126e"; // prefix 6E9C8C35
const OTHER_ID = "a1b2c3d4-0000-0000-0000-000000000000"; // prefix A1B2C3D4

interface Fixture {
  what: string;
  quoteId: string;
  quoteNumber: unknown;
  description: string | null;
  expected: boolean;
}

const FIXTURES: Fixture[] = [
  // ── the four spellings this product writes ──
  {
    what: "webhook format, with quote number and id prefix (stripe-webhook:574)",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "Deposit for Quote #30 (6E9C8C35)",
    expected: true,
  },
  {
    what: "webhook fallback for a quote with no number (stripe-webhook:575)",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "Deposit for Quote 6E9C8C35",
    expected: true,
  },
  {
    what: "office format, `#<id prefix>` (CollectDeposit.tsx:408)",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "Deposit for Quote #6E9C8C35",
    expected: true,
  },
  {
    what: "portal ACH format, bare id prefix (client-portal:944)",
    quoteId: QUOTE_ID,
    quoteNumber: null,
    description: "Deposit for Quote 6E9C8C35",
    expected: true,
  },
  {
    what: "portal card format, `#<id prefix>` (client-portal:899)",
    quoteId: QUOTE_ID,
    quoteNumber: null,
    description: "Deposit for Quote #6E9C8C35",
    expected: true,
  },
  {
    what: "a description stored in lower case still matches",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "deposit for quote #6e9c8c35",
    expected: true,
  },

  // ── the near-miss measured live on the volume tenant ──
  {
    what: "#30 must NOT swallow #302 — the live false positive this anchor fixed",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "Deposit for Quote #302 (A1B2C3D4)",
    expected: false,
  },
  {
    what: "#3 must NOT swallow #30",
    quoteId: QUOTE_ID,
    quoteNumber: 3,
    description: "Deposit for Quote #30 (A1B2C3D4)",
    expected: false,
  },
  {
    what: "#30 must NOT match #130 — the digits must follow the hash",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "Deposit for Quote #130 (A1B2C3D4)",
    expected: false,
  },
  {
    what: "the anchor excludes a following DIGIT only, so #30A still matches",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "Deposit for Quote #30A",
    expected: true,
  },

  // ── another quote entirely ──
  {
    what: "another quote's deposit, by id prefix",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "Deposit for Quote #A1B2C3D4",
    expected: false,
  },
  {
    // ADDED AFTER A FAILED PROBE. Mutating client-portal's copy from
    // `.slice(0, 8)` to `.slice(0, 6)` left every other fixture in this table
    // green: the true cases all still contained the shorter prefix and the false
    // cases still contained neither. A guard that cannot see the prefix LENGTH
    // change is not guarding the prefix. This id shares the first SEVEN
    // characters with QUOTE_ID and differs at the eighth, so any truncation to 6
    // or 7 turns it into a false positive, and any extension past 8 breaks the
    // office/portal `#<id prefix>` fixtures above.
    what: "a sibling quote sharing the first SEVEN characters of the id must not match",
    quoteId: QUOTE_ID,
    quoteNumber: null,
    description: "Deposit for Quote 6E9C8C39",
    expected: false,
  },
  {
    what: "an ordinary service invoice",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "Monthly Pool Service — June",
    expected: false,
  },
  {
    what: "an empty description",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "",
    expected: false,
  },
  {
    what: "a null description (the column is nullable)",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: null,
    expected: false,
  },

  // ── the id prefix is matched anywhere, which is why 2 of 3 routes prefilter ──
  {
    what: "NOT a deposit at all, but carries the id prefix — matched by the rule alone",
    quoteId: QUOTE_ID,
    quoteNumber: 30,
    description: "Refund for Quote 6E9C8C35",
    expected: true,
  },

  // ── absent quote numbers ──
  {
    what: "quote_number null: id prefix still matches",
    quoteId: QUOTE_ID,
    quoteNumber: null,
    description: "Deposit for Quote 6E9C8C35",
    expected: true,
  },
  {
    what: "quote_number null: a bare #302 must not match",
    quoteId: QUOTE_ID,
    quoteNumber: null,
    description: "Deposit for Quote #302",
    expected: false,
  },
  {
    what: "quote_number undefined behaves exactly like null",
    quoteId: QUOTE_ID,
    quoteNumber: undefined,
    description: "Deposit for Quote #30",
    expected: false,
  },
  {
    what: "quote_number 0 is a NUMBER, not an absence",
    quoteId: QUOTE_ID,
    quoteNumber: 0,
    description: "Deposit for Quote #0 (A1B2C3D4)",
    expected: true,
  },
  {
    what: "quote_number arriving as a JSON string still matches",
    quoteId: QUOTE_ID,
    quoteNumber: "30",
    description: "Deposit for Quote #30 (A1B2C3D4)",
    expected: true,
  },

  // ── the escaping is load-bearing ──
  {
    what: "a regex-special quote number matches itself literally",
    quoteId: OTHER_ID,
    quoteNumber: "3+0",
    description: "Deposit for Quote #3+0",
    expected: true,
  },
  {
    what: "...and does NOT match #30, which is what an unescaped `3+0` would have done",
    quoteId: OTHER_ID,
    quoteNumber: "3+0",
    description: "Deposit for Quote #30",
    expected: false,
  },
];

describe("canonical rule (supabase/functions/_shared/deposit-matcher.ts)", () => {
  for (const f of FIXTURES) {
    it(f.what, () => {
      expect(canonicalMatcher(f.quoteId, f.quoteNumber)(f.description)).toBe(f.expected);
    });
  }
});

describe("all three routes agree with the canonical rule, fixture by fixture", () => {
  for (const route of ROUTES) {
    describe(route.name, () => {
      for (const f of FIXTURES) {
        it(f.what, () => {
          const m = compiled.get(route.name);
          if (m === "migrated") {
            expect(canonicalMatcher(f.quoteId, f.quoteNumber)(f.description)).toBe(f.expected);
            return;
          }
          expect(m).toBeTypeOf("function");
          expect((m as Matcher)(f.quoteId, f.quoteNumber)(f.description)).toBe(f.expected);
        });
      }
    });
  }
});

describe("known divergence 1: the empty-string quote number", () => {
  /**
   * collect-deposit USED TO guard with `quote.quote_number == null`, which is
   * true for null and undefined and FALSE for "". The other two, and the
   * canonical rule, also exclude the empty string.
   *
   * With quoteNumber === "", that guard built `new RegExp("#(?!\d)")` -- a
   * pattern matching ANY `#` not followed by a digit, in ANY invoice description
   * on that customer's account. Every such invoice would have been counted as a
   * payment against this quote, and the deposit refused.
   *
   * IT WAS UNREACHABLE, and that is measured, not assumed: quotes.quote_number
   * is `integer` and nullable in the live schema (information_schema.columns on
   * nehptsmfefgekpbjflqg, 2026-08-26), so PostgREST yields a number or null and
   * never "". That is why the divergence could sit there: no input reached it.
   *
   * Migrating collect-deposit onto the shared module closed it -- the route now
   * excludes "" like the other two. This block STAYS, and stays two-sided: it
   * follows whichever side each route is on, so it fails both if a route drifts
   * back to `== null` and if the canonical rule itself changes. It is not a
   * tolerance and it is not a baseline; it is the exact behaviour of all three,
   * written down.
   */
  const EMPTY_NUMBER_CASES: Array<{ description: string; canonical: boolean; collectDeposit: boolean }> = [
    // No id prefix, but a `#` followed by a letter.
    { description: "Deposit for Quote #A1B2C3D4", canonical: false, collectDeposit: true },
    { description: "Invoice #A-2026-04 for pool service", canonical: false, collectDeposit: true },
    // A `#` followed by a digit is excluded even by the empty pattern.
    { description: "Deposit for Quote #302", canonical: false, collectDeposit: false },
    // No `#` at all.
    { description: "Monthly Pool Service — June", canonical: false, collectDeposit: false },
    // The id prefix matches for everyone, whatever the number is.
    { description: "Deposit for Quote 6E9C8C35", canonical: true, collectDeposit: true },
  ];

  for (const c of EMPTY_NUMBER_CASES) {
    it(`"${c.description}" -> canonical ${c.canonical}, collect-deposit ${c.collectDeposit}`, () => {
      expect(canonicalMatcher(QUOTE_ID, "")(c.description)).toBe(c.canonical);

      const office = compiled.get(ROUTES[0].name);
      const portal = compiled.get(ROUTES[1].name);
      const checkout = compiled.get(ROUTES[2].name);

      // The office and the portal are on the canonical side of this.
      for (const m of [office, portal]) {
        const fn = m === "migrated" ? canonicalMatcher : (m as Matcher);
        expect(fn(QUOTE_ID, "")(c.description)).toBe(c.canonical);
      }

      // collect-deposit's `== null` is the divergence. After migration it joins
      // the others, and this assertion follows it there.
      const expectedForCheckout = checkout === "migrated" ? c.canonical : c.collectDeposit;
      const fn = checkout === "migrated" ? canonicalMatcher : (checkout as Matcher);
      expect(fn(QUOTE_ID, "")(c.description)).toBe(expectedForCheckout);
    });
  }

  it("is unreachable from the live schema: quotes.quote_number is integer|null", () => {
    // Documented here so the pin above is never mistaken for "we decided the
    // empty string is fine". It is fine only because it cannot arrive.
    expect(canonicalMatcher(QUOTE_ID, null)("Deposit for Quote #A1B2C3D4")).toBe(false);
    expect(canonicalMatcher(QUOTE_ID, 302)("Deposit for Quote #302")).toBe(true);
  });
});

describe("known divergence 2: the PostgREST prefilter", () => {
  /**
   * Two of the three routes narrow the invoice read with
   * `.ilike("description", DEPOSIT_DESCRIPTION_PREFILTER)` before the JS matcher
   * runs. The office screen does not (deliberately).
   *
   * It is inert in the sense that matters — the matcher, not the ILIKE, is the
   * authority in all three — but it is a real difference in the SET each route
   * looks at. The "Refund for Quote 6E9C8C35" fixture above is a description the
   * office screen would count and the other two would never fetch. Its direction
   * is safe (over-counting money already paid can only refuse a charge, never
   * duplicate one), which is exactly why it can sit here unnoticed. Pinned so
   * that it cannot change unnoticed either.
   */
  /**
   * Either spelling of the prefilter call counts as "applies the prefilter":
   * the bare string literal, or the shared constant the two edge functions pass
   * now that the matcher lives in a module they both import. Recognising only
   * the literal would have reported "prefilter absent" the moment the routes
   * stopped duplicating the string — the opposite of the truth, and exactly the
   * class of wrong verdict the comment-stripping note below is about.
   */
  const PREFILTER_CALL =
    /\.ilike\(\s*["']description["']\s*,\s*(["']%Deposit for Quote%["']|DEPOSIT_DESCRIPTION_PREFILTER)\s*\)/g;

  /**
   * Comments have to come out before counting, and finding that out was the
   * point: the first run of this test FAILED on CollectDeposit.tsx, because it
   * carries the comment `// No `.ilike("description", "%Deposit for Quote%")`
   * prefilter, on purpose.` — prose that quotes the call it is
   * explaining. A source scan that cannot tell code from a comment about code
   * reports the opposite of the truth.
   *
   * `://` is spared so that a URL in a string is not truncated. Over-stripping
   * is checked for directly below rather than assumed away.
   */
  const codeOnly = (src: string) =>
    src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split(/\r?\n/)
      .map((line) => {
        for (let i = 0; i < line.length - 1; i++) {
          if (line[i] === "/" && line[i + 1] === "/" && line[i - 1] !== ":") return line.slice(0, i);
        }
        return line;
      })
      .join("\n");

  it("the canonical constant is the string the two routes actually pass", () => {
    expect(DEPOSIT_DESCRIPTION_PREFILTER).toBe("%Deposit for Quote%");
  });

  for (const route of ROUTES) {
    it(`${route.name}: prefilter ${route.prefilter ? "present" : "absent"} — ${route.prefilterWhy}`, () => {
      const code = codeOnly(read(route.file));
      // An "absent" verdict is worthless if the stripper ate the file. Every one
      // of these three routes reads the invoices table; if that call is gone,
      // the stripping is wrong, not the route.
      expect(code).toContain('.from("invoices")');
      const hits = code.match(PREFILTER_CALL) ?? [];
      if (route.prefilter) {
        expect(hits.length).toBeGreaterThanOrEqual(1);
        for (const hit of hits) {
          const literal = hit.includes(DEPOSIT_DESCRIPTION_PREFILTER);
          const constant = hit.includes("DEPOSIT_DESCRIPTION_PREFILTER");
          expect(literal || constant).toBe(true);
          // A local `const DEPOSIT_DESCRIPTION_PREFILTER = "..."` would satisfy
          // the name while filtering on something else entirely, which is the
          // duplication this migration removed. The identifier only counts when
          // it is the shared module's export.
          if (constant && !literal) expect(code).toMatch(SHARED_IMPORT);
        }
      } else {
        expect(hits).toHaveLength(0);
      }
    });
  }
});

describe("the guard itself", () => {
  it("actually extracted and compiled a matcher from every route", () => {
    // A guard that silently compared nothing is the failure mode this whole
    // suite exists to prevent. Assert it did the work.
    expect(compiled.size).toBe(ROUTES.length);
    for (const route of ROUTES) {
      const m = compiled.get(route.name);
      expect(m === "migrated" || typeof m === "function").toBe(true);
    }
  });

  it("would FAIL if a copy drifted — proven by drifting one", () => {
    // The extraction machinery is only worth something if a changed copy is
    // actually caught. Take the real office copy, remove the `(?!\d)` anchor
    // exactly as a careless edit would, and confirm the table rejects it.
    const src = read(ROUTES[0].file);
    if (SHARED_IMPORT.test(src)) return; // migrated: nothing to drift.
    const drifted = compileMatcher(ROUTES[0].extract(src).replace("(?!\\\\d)", ""), "drift probe");
    expect(drifted(QUOTE_ID, 30)("Deposit for Quote #302 (A1B2C3D4)")).toBe(true);
    expect(canonicalMatcher(QUOTE_ID, 30)("Deposit for Quote #302 (A1B2C3D4)")).toBe(false);
  });
});
