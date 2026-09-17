// GUARD 6 -- the money guards are actually CONNECTED TO A RUNNER.
//
// ── The defect this exists for ───────────────────────────────────────────────
//
// supabase/functions/stripe-webhook/index.test.ts and
// supabase/functions/collect-deposit/index.test.ts have existed for weeks. They
// assert the surcharge exclusion, partial-payment status, refund double-counting
// and the deposit matcher. NOT ONE of those assertions has ever executed:
//
//   * vitest.config.ts pins `include` to ["src/**/*.{test,spec}.{ts,tsx}"], so
//     `npm run test` never collects them;
//   * `deno test` appears in no package.json script and in no workflow;
//   * Deno is not installed on the development machine.
//
// And supabase/functions/stripe-webhook/checkout-outcome.ts -- a module whose
// own header says it exists so the judgement "can be executed and asserted on
// directly" -- was imported by NO test at all. `grep -rn checkout-outcome`
// returned exactly one consumer: the handler.
//
// So the repository looked tested in the one area where being wrong costs a
// customer money twice. That is the same shape as `tsc -p` on a `"files": []`
// config, and as the CI workflow that pointed at a .nvmrc which never existed:
// a green signal from a thing that checked nothing.
//
// ── What this asserts ────────────────────────────────────────────────────────
//
//   1. `npm run verify` runs `npm run test`. Tests being IN verify is load-
//      bearing and recent -- until 2026-08-26 verify was six checks, none of
//      them vitest, and all six were green while `npx vitest run` was RED.
//   2. Every money guard file exists, and every module it guards exists.
//   3. vitest's OWN include/exclude globs, parsed out of vitest.config.ts,
//      actually match those guard files. Narrowing `include` would otherwise
//      silently un-run them and `npm run test` would still exit 0 -- which is
//      precisely how the edge-function tests came to be dead.
//   4. Every *.test.ts under supabase/functions/ is either executed by a runner
//      that is wired up, or DECLARED below as not executed. A new Deno test file
//      that nothing runs fails this guard instead of quietly joining the other
//      two.
//
// Deliberately NOT a ratchet with a counts file: there is no acceptable number
// of unrun money tests other than the ones named here with a reason.

import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, "/");

const failures = [];
const notes = [];
const fail = (msg) => failures.push(msg);

// ── 1. the guard files, and the modules they guard ───────────────────────────

/**
 * Each entry: a test file that must run, and the production module whose
 * behaviour it pins. `module` is what makes the pairing meaningful -- a test
 * asserting a COPY of the logic declared inside the test file proves nothing
 * about production, which is exactly what the two Deno files below do.
 */
const MONEY_GUARDS = [
  {
    test: "src/test/edge-money/checkout-outcome.test.ts",
    module: "supabase/functions/stripe-webhook/checkout-outcome.ts",
    covers:
      "settle / in_flight / failed for every checkout event x payment_status. The ACH clearing window: `checkout.session.completed` with payment_status \"unpaid\" must NOT book the money.",
  },
  {
    test: "src/test/edge-money/deposit-matcher-copies.test.ts",
    module: "supabase/functions/_shared/deposit-matcher.ts",
    covers:
      "every deposit route imports the ONE depositDescriptionMatcher and keeps no local copy, and a route that goes back to a copy is caught on behaviour against a fixture table. That agreement IS the double-collection defence.",
  },
  {
    test: "src/test/edge-money/deposit-matcher.test.ts",
    module: "supabase/functions/_shared/deposit-matcher.ts",
    covers:
      "the shared matcher itself, against the real invoice description formats: the #30-does-not-swallow-#302 anchor, the quote with no number, and the prefilter constant the two edge functions pass to PostgREST.",
  },
  {
    test: "src/test/edge-money/portal-payment-credit.test.ts",
    module: "supabase/functions/_shared/portal-payment-credit.ts",
    covers:
      "confirm_payment's credit decision: ADD to amount_paid (never assign), a failed ledger-guard read is 503 not a second credit, the surcharge is never credit, and a payment against a void or portal draft invoice is held rather than marking it paid.",
  },
  {
    test: "src/test/edge-money/invoice-payable.test.ts",
    module: "supabase/functions/_shared/invoice-payable.ts",
    covers:
      "offer vs apply: void/draft never payable in the portal; settled money applies to refunded and bad_debt; void holds under every source; draft holds only for portal intents.",
  },
  {
    test: "src/test/edge-money/invoice-payable-wiring.test.ts",
    module: "supabase/functions/stripe-webhook/index.ts",
    covers:
      "client-portal, stripe-webhook and ClientPortal call the shared gate, select status, gate before Stripe customer/intent creation, and write held money with invoice_id null.",
  },
  {
    test: "src/test/edge-money/quote-deposit-open.test.ts",
    module: "supabase/functions/_shared/quote-deposit-open.ts",
    covers:
      "which quotes take a deposit (QT-02): the portal only on sent, viewed or approved (draft hidden, converted and declined closed); the office refuses declined and expired; the deposit panel says received, clearing, closed or pay in that order.",
  },
  {
    test: "src/test/edge-money/quote-deposit-open-wiring.test.ts",
    module: "supabase/functions/_shared/quote-deposit-open.ts",
    covers:
      "create_deposit_payment_intent and collect-deposit read status and refuse before Stripe or the prior-payment reads; the portal quote page and QuoteDetail's Collect D. ask the same rule.",
  },
  {
    test: "src/test/edge-money/intent-credit.test.ts",
    module: "supabase/functions/_shared/intent-credit.ts",
    covers:
      "one credit per PaymentIntent whichever writer lands first (IP-02): the ledger outranks the stamp, a matching stamp is already_recorded with the row to repair, the returned patch always carries the stamp, and autopay's own patch makes the webhook stop.",
  },
  {
    test: "src/test/edge-money/refund-ledger.test.ts",
    module: "supabase/functions/_shared/refund-ledger.ts",
    covers:
      "a Stripe refund moves payments.refunded_cents to the cumulative figure and only the difference comes off the invoice (IP-05): other payments survive, a replay or the second writer records nothing, the fee share follows the surcharge, and a deposit is un-credited exactly once.",
  },
  {
    test: "src/test/edge-money/ledger-writers-wired.test.ts",
    module: "supabase/functions/_shared/intent-credit.ts",
    covers:
      "auto_charge, the webhook's invoice branch and portal confirm_payment go through the shared credit decision and write the ledger only after the credit.",
  },
  {
    test: "src/test/edge-money/ledger-writers-wired.test.ts",
    module: "supabase/functions/_shared/refund-ledger.ts",
    covers:
      "charge.refunded and refund_charge go through the shared refund plan and un-credit deposits; no min() recompute.",
  },
  {
    test: "src/test/edge-money/portal-saved-method.test.ts",
    module: "supabase/functions/_shared/portal-saved-method.ts",
    covers:
      "a method saved in the portal reaches the office (IP-26, IP-37): the wallet records only its own succeeded SetupIntent for this customer, a payment only when the homeowner asked to save and it was confirmed, and only a card or US bank account attached to that Stripe customer, never Link or Cash App, which the office would book as a bank payment.",
  },
  {
    test: "src/test/edge-money/portal-saved-method-wiring.test.ts",
    module: "supabase/functions/_shared/portal-saved-method.ts",
    covers:
      "client-portal's recorder reads for an existing row, applies the type and attachment rule, then inserts with autopay off; record_saved_method, confirm_payment and confirm_deposit_payment call it; the wallet SetupIntent names card and bank only; removing a method removes the office's row.",
  },
  {
    test: "src/test/edge-security/portal-quote-answer.test.ts",
    module: "supabase/functions/_shared/portal-quote-answer.ts",
    covers:
      "the homeowner never sees a draft quote, answers only a sent or viewed one, and cannot decline online while deposit money is paid or clearing on it (QT-08, QT-17); an unreadable deposit figure counts as money on file.",
  },
  {
    test: "src/test/edge-security/portal-rate-limits.test.ts",
    module: "supabase/functions/_shared/portal-rate-limits.ts",
    covers:
      "the portal's payment confirmations spend a budget of their own and none of the Stripe budget that asking for payment forms spends (IP-07 review), so a homeowner who churned forms still gets the confirm that cancels a second tab's form; client-portal limits every request by these rules before it looks the token up.",
  },
  {
    test: "src/test/edge-security/portal-quote-answer-wiring.test.ts",
    module: "supabase/functions/_shared/portal-quote-answer.ts",
    covers:
      "list_quotes filters drafts; get_quote hides one before recording a view; decline_quote reads the deposit get_quote reads and refuses with money on file before a compare-and-set on status and ledger; approve_quote exists; the portal page hides drafts and gates Decline on the deposit.",
  },
  {
    test: "src/test/edge-money/invoice-delete.test.ts",
    module: "supabase/functions/_shared/invoice-delete.ts",
    covers:
      "only an owner's draft with nothing paid and no payments row is deleted (IP-04); a draft is issued before any Stripe object can move its money and released only on a charge that moved nothing; sync never demotes an issued invoice; the edit screen offers Delete only where the rule allows it.",
  },
];

/**
 * The deposit routes. They no longer carry their own copy of the matcher -- they
 * import supabase/functions/_shared/deposit-matcher.ts -- but
 * deposit-matcher-copies.test.ts still reads each of them BY PATH to prove that,
 * so a rename that left the guard reading a missing file must fail here.
 */
const MATCHER_COPIES = [
  "src/pages/CollectDeposit.tsx",
  "supabase/functions/client-portal/index.ts",
  "supabase/functions/collect-deposit/index.ts",
];

/**
 * The files invoice-payable-wiring.test.ts reads BY PATH to prove each one still
 * asks _shared/invoice-payable.ts whether an invoice may be paid (IP-01). A
 * rename that left the guard reading a missing file must fail here, not there.
 */
const PAYABLE_GATE_FILES = [
  "supabase/functions/client-portal/index.ts",
  "supabase/functions/stripe-webhook/index.ts",
  "src/pages/portal/ClientPortal.tsx",
  "supabase/functions/_shared/portal-payment-credit.ts",
  "supabase/functions/_shared/payment-emails.ts",
];

/**
 * The files quote-deposit-open-wiring.test.ts reads BY PATH to prove every place
 * that offers or takes a deposit asks whether the quote still takes one (QT-02).
 */
const QUOTE_DEPOSIT_GATE_FILES = [
  "supabase/functions/client-portal/index.ts",
  "supabase/functions/collect-deposit/index.ts",
  "src/pages/portal/ClientPortal.tsx",
  "src/pages/QuoteDetail.tsx",
];

/**
 * The files invoice-delete.test.ts reads BY PATH to prove the delete rule is
 * enforced by the action and asked by the screen that offers the button (IP-04).
 */
const DELETE_GUARD_FILES = [
  "supabase/functions/manage-invoices/index.ts",
  "src/pages/InvoiceCreate.tsx",
];

/**
 * The files ledger-writers-wired.test.ts reads BY PATH to prove every writer of
 * an invoice-bound PaymentIntent credit, and both refund writers, go through the
 * shared decisions (IP-02, IP-05), and that the payment emails go out from the
 * writer whose credit landed.
 */
const LEDGER_WRITER_FILES = [
  "supabase/functions/manage-invoices/index.ts",
  "supabase/functions/stripe-webhook/index.ts",
  "supabase/functions/client-portal/index.ts",
  "supabase/functions/_shared/portal-payment-credit.ts",
  "supabase/functions/_shared/payment-emails.ts",
];

/**
 * The files portal-saved-method-wiring.test.ts and portal-quote-answer-wiring.test.ts
 * read BY PATH to prove client-portal and the portal page still ask the shared
 * saved-method and quote-answer rules (IP-26, IP-37, QT-08, QT-17), and that
 * record_saved_method is still limited as a Stripe action.
 */
const PORTAL_RULE_FILES = [
  "supabase/functions/client-portal/index.ts",
  "src/pages/portal/ClientPortal.tsx",
  "supabase/functions/_shared/portal-rate-limits.ts",
];

for (const g of MONEY_GUARDS) {
  if (!fs.existsSync(path.join(ROOT, g.test))) fail(`missing money guard: ${g.test}`);
  if (!fs.existsSync(path.join(ROOT, g.module))) fail(`missing module under guard: ${g.module}`);
}
for (const f of MATCHER_COPIES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing deposit route: ${f} -- deposit-matcher-copies.test.ts reads it by path.`);
  }
}
for (const f of PAYABLE_GATE_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing payable-gate file: ${f} -- invoice-payable-wiring.test.ts reads it by path.`);
  }
}
for (const f of QUOTE_DEPOSIT_GATE_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing quote-deposit gate file: ${f} -- quote-deposit-open-wiring.test.ts reads it by path.`);
  }
}
for (const f of DELETE_GUARD_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing delete-guard file: ${f} -- invoice-delete.test.ts reads it by path.`);
  }
}
for (const f of PORTAL_RULE_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing portal rule file: ${f} -- the portal wiring tests read it by path.`);
  }
}
for (const f of LEDGER_WRITER_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing ledger-writer file: ${f} -- ledger-writers-wired.test.ts reads it by path.`);
  }
}

// ── 2. verify runs the tests ─────────────────────────────────────────────────

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const verify = pkg.scripts?.verify ?? "";
if (!/\brun\s+test\b/.test(verify)) {
  fail(
    `package.json "verify" does not run the test suite.\n` +
      `    verify = ${verify}\n` +
      `    Every assertion in ${MONEY_GUARDS.length} money guard file(s) would stop running and verify would stay green.`,
  );
}
if (!/\brun\s+guards:wired\b/.test(verify)) {
  fail(`package.json "verify" does not run guards:wired, so this guard would itself go unrun.`);
}

// ── 3. vitest actually collects them ─────────────────────────────────────────

const vitestConfigPath = path.join(ROOT, "vitest.config.ts");
const vitestConfig = fs.readFileSync(vitestConfigPath, "utf8");

/** Pull a string-array option out of the config source. */
function globArray(name) {
  const m = new RegExp(`\\b${name}:\\s*\\[([^\\]]*)\\]`).exec(vitestConfig);
  if (!m) return null;
  return [...m[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((x) => x[1]);
}

/** Supports the subset vitest configs use here: `**`, `*`, `?`, `{a,b}`. */
function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          re += "(?:[^/]+/)*";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end < 0) throw new Error(`unterminated { in glob ${glob}`);
      re += `(?:${glob
        .slice(i + 1, end)
        .split(",")
        .map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|")})`;
      i = end;
    } else if (c === "?") {
      re += "[^/]";
    } else if (".+^$()|[]\\".includes(c)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
}

const include = globArray("include");
const exclude = globArray("exclude") ?? [];
if (!include) {
  fail(`could not parse the \`include\` globs out of vitest.config.ts. Parse it, do not skip it.`);
} else {
  // Self-test the glob engine first. A matcher that matches nothing would
  // report every guard as uncollected; one that matches everything would report
  // them all as fine. Neither must be discovered from the verdict.
  const probe = globToRegExp("src/**/*.{test,spec}.{ts,tsx}");
  const engineOk =
    probe.test("src/test/edge-money/checkout-outcome.test.ts") &&
    probe.test("src/lib/money.spec.tsx") &&
    !probe.test("src/lib/money.ts") &&
    !probe.test("e2e/routes.spec.ts");
  if (!engineOk) fail(`the glob matcher in this script is broken; its verdict on vitest.config.ts means nothing.`);

  for (const g of MONEY_GUARDS) {
    const included = include.some((p) => globToRegExp(p).test(g.test));
    const excluded = exclude.some((p) => globToRegExp(p).test(g.test));
    if (!included) {
      fail(
        `vitest will NOT collect ${g.test}\n` +
          `    include = ${JSON.stringify(include)}\n` +
          `    It would stop running and \`npm run test\` would still exit 0.\n` +
          `    Covers: ${g.covers}`,
      );
    }
    if (excluded) {
      fail(`vitest EXCLUDES ${g.test} via ${JSON.stringify(exclude)}.`);
    }
  }
}

// ── 4. no Deno test file may quietly go unrun ────────────────────────────────

/**
 * Test files under supabase/functions/ that NOTHING executes, each with the
 * reason it is acceptable for now. Adding a file here is a decision, and the
 * decision is printed on every run.
 *
 * All four entries below are Deno test files. Their live-endpoint assertions
 * need secrets and a deployed function; the MONEY assertions in the first two
 * run against private copies of the logic declared inside the test file itself
 * (`creditedCents`, `deriveCharge`), so even a Deno runner would
 * not be testing the handlers. `matchesQuote` used to be on that list and is
 * not any more: it now calls the shared module, which is the shape the rest of
 * this list is waiting for. See ci.yml's `edge-deno-tests` job.
 *
 * THE LIST WAS TWO ENTRIES LONG WHEN IT WAS WRITTEN. This guard's first run
 * found four: generate-recurring-invoices and lead-intake were dead too and
 * nobody had counted them. That is the argument for the guard in one line.
 */
const DECLARED_UNRUN = new Map([
  [
    "supabase/functions/stripe-webhook/index.test.ts",
    "Deno. 3 live-endpoint checks (need secrets + a deployed function) + 4 assertions against COPIES of the credit math declared in the test file. The copies prove nothing about index.ts. Its three refund assertions copied the min() recompute that erased an invoice's other payments (IP-05) and were deleted; the refund math is _shared/refund-ledger.ts and the credit decision _shared/intent-credit.ts, both under vitest.",
  ],
  [
    "supabase/functions/collect-deposit/index.test.ts",
    "Deno. 2 live-endpoint checks + 4 assertions against a COPY of deriveCharge declared in the test file. Its matcher half no longer copies anything -- it calls _shared/deposit-matcher.ts, the module index.ts itself imports -- and that module is covered under vitest by src/test/edge-money/deposit-matcher.test.ts and deposit-matcher-copies.test.ts.",
  ],
  [
    "supabase/functions/generate-recurring-invoices/index.test.ts",
    "Deno. 2 checks, both live-endpoint (OPTIONS preflight, non-admin rejection). No pure logic to port; it needs a deployed function and secrets or it tests nothing.",
  ],
  [
    "supabase/functions/lead-intake/index.test.ts",
    "Deno. 4 checks, all live-endpoint (method rejection, webhook-secret rejection, preflight). No pure logic to port.",
  ],
]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.(test|spec)\.tsx?$/.test(entry.name)) out.push(rel(p));
  }
  return out;
}

const functionsDir = path.join(ROOT, "supabase", "functions");
const found = fs.existsSync(functionsDir) ? walk(functionsDir).sort() : [];

// Is a Deno runner wired up anywhere? If so, these files are no longer unrun and
// the declaration above must be emptied rather than left to rot.
const workflowsDir = path.join(ROOT, ".github", "workflows");
const workflowSources = fs.existsSync(workflowsDir)
  ? fs.readdirSync(workflowsDir).map((f) => fs.readFileSync(path.join(workflowsDir, f), "utf8"))
  : [];
const scriptSources = Object.values(pkg.scripts ?? {});
const denoRunnerWired =
  [...workflowSources, ...scriptSources].some((s) => /deno\s+test/.test(s)) &&
  // A job gated on secrets that are not set does not execute anything.
  !workflowSources.some((s) => /deno\s+test/.test(s) && /secrets\./.test(s));

for (const f of found) {
  if (!DECLARED_UNRUN.has(f) && !denoRunnerWired) {
    fail(
      `${f} is a test file under supabase/functions/ and NOTHING runs it.\n` +
        `    vitest's include does not reach supabase/functions/, and no unconditional \`deno test\` is wired.\n` +
        `    Either wire a runner, port the pure logic to a vitest guard under src/test/edge-money/,\n` +
        `    or add it to DECLARED_UNRUN in ${rel(path.join(HERE, "money-guards-wired.mjs"))} with the reason.`,
    );
  }
}
for (const [f] of DECLARED_UNRUN) {
  if (!found.includes(f)) notes.push(`declared-unrun file no longer exists (safe to drop the entry): ${f}`);
}
if (denoRunnerWired && DECLARED_UNRUN.size > 0) {
  notes.push(
    `an unconditional \`deno test\` is now wired -- empty DECLARED_UNRUN so the list does not outlive the problem.`,
  );
}

// ── report ───────────────────────────────────────────────────────────────────

console.log(`money-guards-wired: ${MONEY_GUARDS.length} money guard(s), collected by vitest and run by \`npm run verify\`:`);
for (const g of MONEY_GUARDS) console.log(`  ${g.test}\n      -> ${g.module}\n      ${g.covers}`);

if (found.length) {
  console.log(`\n  ${found.length} test file(s) under supabase/functions/. Executed by: ${denoRunnerWired ? "deno test (wired)" : "NOTHING"}.`);
  for (const f of found) {
    const why = DECLARED_UNRUN.get(f);
    console.log(`    ${f}${why ? `\n        DECLARED UNRUN: ${why}` : ""}`);
  }
}
for (const n of notes) console.log(`  note: ${n}`);

if (failures.length) {
  console.error(`\nmoney-guards-wired: FAIL -- ${failures.length} problem(s).\n`);
  for (const f of failures) console.error(`  * ${f}\n`);
  console.error(
    `A money guard that no runner collects is worse than no guard, because the green tick\n` +
      `is read as coverage. Wire it back in; do not delete the assertion.`,
  );
  process.exit(1);
}

console.log(`\nmoney-guards-wired: OK.`);
