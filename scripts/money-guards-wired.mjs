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
      "a Stripe refund moves payments.refunded_cents to the cumulative figure and only the difference comes off the invoice (IP-05): other payments survive, a replay or the second writer records nothing, the fee share follows the surcharge, a deposit is un-credited exactly once, and money the invoice never counted (a hosted payment on an invoice already paid) goes back before amount_paid moves (XC-06 review).",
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
      "charge.refunded and refund_charge go through the shared refund plan and un-credit deposits; no min() recompute; a refund of a linked row reads its invoice, then that invoice's ledger, and nets out uncounted money.",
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
  {
    test: "src/test/edge-money/deposit-approval.test.ts",
    module: "supabase/functions/_shared/deposit-approval.ts",
    covers:
      "a paid deposit approves a quote that is sent OR viewed (QT-09), judged on the quote's deposit ledger rather than one payment; draft and every decided status are never approved; no deposit configured means the whole quote.",
  },
  {
    test: "src/test/edge-money/deposit-approval-wiring.test.ts",
    module: "supabase/functions/_shared/quote-deposit-approval.ts",
    covers:
      "the checkout and PaymentIntent webhook branches and portal confirm_deposit_payment approve through the shared writer after their ledger credit, on the already-recorded path too; the writer is a tenant-fenced compare-and-set on the approvable statuses.",
  },
  {
    test: "src/test/edge-money/hosted-invoice-payments.test.ts",
    module: "supabase/functions/_shared/hosted-invoice-payments.ts",
    covers:
      "a Stripe-hosted invoice's paid payments become payments rows (XC-06); an existing row by intent OR charge id is not booked twice and another company's is never counted; Stripe's amount_paid is netted of the refunds recorded on its own linked rows, so a late invoice.paid or Sync never writes a refunded invoice back to paid; void is held.",
  },
  {
    test: "src/test/edge-money/ledger-writers-wired.test.ts",
    module: "supabase/functions/_shared/hosted-invoice-ledger.ts",
    covers:
      "stripe-webhook invoice.paid and manage-invoices sync read the invoice, then the ledger, write by compare-and-set through the refund-netted settlement, and book the payments rows after; the ledger read is not company-filtered.",
  },
  {
    test: "src/test/edge-money/invoice-lines.test.ts",
    module: "supabase/functions/_shared/invoice-lines.ts",
    covers:
      "the wire lines are judged before any write (IP-15): no quantity of 0 or less, whole cents per line, no total below zero, and the total is the amount_due Create Invoice computes.",
  },
  {
    test: "src/test/edge-money/invoice-send.test.ts",
    module: "supabase/functions/_shared/invoice-send.ts",
    covers:
      "emailing an invoice marks only a draft sent and refuses void, written-off and refunded ones (IP-13); a Stripe twin is finalized only for a now-sent, unpaid invoice whose total it matches.",
  },
  {
    test: "src/test/edge-money/invoice-sync.test.ts",
    module: "supabase/functions/_shared/invoice-sync.ts",
    covers:
      "Sync keeps card fees, counter payments, write-offs and refunds recorded here (IP-16); a draft on either side keeps the local total; an issued invoice is never demoted to draft.",
  },
  {
    test: "src/test/edge-money/invoice-write-off.test.ts",
    module: "supabase/functions/_shared/invoice-write-off.ts",
    covers:
      "only a sent, part-paid or part-refunded invoice with a balance is written off (IP-41); a draft, void, paid, refunded or unknown status is refused; bad_debt is already done.",
  },
  {
    test: "src/test/edge-money/invoice-writes-wired.test.ts",
    module: "supabase/functions/manage-invoices/index.ts",
    covers:
      "update refuses a non-draft, a draft with money and an issued Stripe twin before any write, and replaces lines insert-then-compare-and-set-then-delete (IP-09, IP-15); create removes an invoice whose lines were refused; send_portal_email marks sent only after the email and finalizes the twin last (IP-13); finalize never overwrites the local total; sync writes only the merge, as a compare-and-set (IP-16); write_off refuses before Stripe and writes as a compare-and-set (IP-41); create refuses a job that is not this company's or is in the trash before Stripe or any write (XC-30).",
  },
  {
    test: "src/test/edge-money/charge-invoice-link.test.ts",
    module: "supabase/functions/_shared/charge-invoice-link.ts",
    covers:
      "a Stripe charge is linked to the CRM invoice its payments row names, never read from the Charge.invoice basil removed (IP-17); the transaction page and the charge list read the ledger, and refund_charge records the refund of a payments row with no invoice_id in the ledger only, never asking Stripe which invoice it paid.",
  },
  {
    test: "src/test/edge-money/recurring-invoice-run.test.ts",
    module: "supabase/functions/_shared/recurring-invoice-run.ts",
    covers:
      "the monthly invoice run bills only the caller's company for a person (XC-04), claims each config's month by compare-and-set before any Stripe call, creates a Stripe draft that cannot finalize or email itself, and gives the month back only when a failure left nothing behind.",
  },
  {
    test: "src/test/edge-money/subscription-enrollment.test.ts",
    module: "supabase/functions/_shared/subscription-enrollment.ts",
    covers:
      "a Checkout enrollment is recorded only for the event's tenant and a subscription-mode session (IP-06); basil item-level periods never throw; a monthly Price is reused only when it and its product are active.",
  },
  {
    test: "src/test/edge-money/subscription-enrollment-wired.test.ts",
    module: "supabase/functions/stripe-webhook/index.ts",
    covers:
      "the webhook records subscription_invite sessions before the settle gate, reads the customer and property inside the event's tenant and writes nothing on a mismatch (IP-06); both enrollment actions tag the subscription, return to pages the reader can open and reuse one Price per property.",
  },
  {
    test: "src/test/edge-money/quote-deposit.test.ts",
    module: "supabase/functions/_shared/quote-deposit.ts",
    covers:
      "one deposit-required rule, never above the quote total (QT-06); every reader imports it and keeps no copy of the formula.",
  },
  {
    test: "src/test/edge-money/invoice-void.test.ts",
    module: "supabase/functions/_shared/invoice-void.ts",
    covers:
      "only a draft, sent or part-paid invoice that is not fully collected is voided (IP-22): paid, written-off, refunded and Stripe-paid invoices are refused with a 409 before any Stripe call, the update is conditional on a voidable status, no Stripe error is judged by its message, sync never writes Stripe's void over a paid, written-off or refunded invoice, and the list, its cards and the invoice page offer Void on the same invoices and show each refusal's reason.",
  },
  {
    test: "src/test/edge-money/invoice-in-flight.test.ts",
    module: "supabase/functions/_shared/invoice-in-flight.ts",
    covers:
      "a payment still clearing (processing or requires_capture), or one that succeeded and is neither booked in payments nor stamped on the invoice, or a Collect Payment debit still clearing for the invoice's customer, blocks another Charge Card / Charge ACH (IP-11): both Stripe customers and every saved method's are listed, paging is followed, a cut-short scan or a failed Stripe or ledger read refuses with a 409 rather than clearing, and auto_charge scans after the Connect check and before it issues a draft or mints an intent.",
  },
  {
    test: "src/test/edge-money/invoice-notes.test.ts",
    module: "supabase/functions/_shared/invoice-notes.ts",
    covers:
      "internal notes never reach the homeowner (IP-14) and the contract is saved (IP-18): get_invoice names its columns, a typed internal note is refused rather than dropped before the migration, create and update decide before Stripe and before any write, a failed update header write stops before note_columns is answered, and the form sends each box to its own column.",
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
  // The office's payment gates (IP-10).
  "supabase/functions/manage-invoices/index.ts",
  "src/pages/CollectPayment.tsx",
  "src/pages/InvoiceDetail.tsx",
  "e2e/money.spec.ts",
];

/**
 * The files invoice-notes.test.ts reads BY PATH to prove internal notes stay off
 * everything a homeowner receives and the form's boxes reach their own columns
 * (IP-14, IP-18).
 */
const NOTE_GUARD_FILES = [
  "supabase/migrations/20260917090000_invoices_internal_notes_and_contract_text.sql",
  "supabase/functions/manage-invoices/index.ts",
  "supabase/functions/client-portal/index.ts",
  "src/pages/InvoiceCreate.tsx",
  "src/pages/InvoiceDetail.tsx",
  "src/components/ClientPreviewDialog.tsx",
  "src/pages/portal/ClientPortal.tsx",
  // Payment failures and disputes are written for the office only (XC-10).
  "supabase/functions/stripe-webhook/index.ts",
];

/**
 * The files invoice-void.test.ts reads BY PATH to prove the void rule is
 * enforced by the action and sync, and asked by every screen that offers Void
 * (IP-22).
 */
const VOID_GUARD_FILES = [
  "supabase/functions/manage-invoices/index.ts",
  "src/pages/Invoices.tsx",
  "src/pages/InvoiceDetail.tsx",
  "src/pages/CustomerDetail.tsx",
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
  "supabase/functions/_shared/hosted-invoice-ledger.ts",
];

/**
 * The files deposit-approval-wiring.test.ts reads BY PATH to prove every online
 * deposit writer approves its quote through the shared rule (QT-09).
 */
const DEPOSIT_APPROVAL_FILES = [
  "supabase/functions/stripe-webhook/index.ts",
  "supabase/functions/client-portal/index.ts",
  "supabase/functions/_shared/quote-deposit-approval.ts",
];

/**
 * The files invoice-writes-wired.test.ts reads BY PATH to prove the invoice
 * writers refuse before they write and check every write (IP-09, IP-13, IP-15,
 * IP-16), and that the invoice page shows the refusals in words.
 */
const INVOICE_WRITER_FILES = [
  "supabase/functions/manage-invoices/index.ts",
  "supabase/functions/generate-recurring-invoices/index.ts",
  "src/pages/InvoiceDetail.tsx",
  "src/pages/CustomerDetail.tsx",
];

/**
 * The files subscription-enrollment-wired.test.ts reads BY PATH to prove a
 * monthly-billing enrollment is recorded by the webhook for its own tenant, and
 * that its Checkout sessions return to pages the reader can open (IP-06).
 */
const ENROLLMENT_FILES = [
  "supabase/functions/manage-invoices/index.ts",
  "supabase/functions/stripe-webhook/index.ts",
  "src/pages/Payments.tsx",
  "src/App.tsx",
];

/**
 * The files charge-invoice-link.test.ts reads BY PATH to prove a charge's
 * invoice comes from the payments ledger and the screens show the CRM invoice,
 * not a Stripe in_ id (IP-17).
 */
const CHARGE_LINK_FILES = [
  "supabase/functions/manage-invoices/index.ts",
  "src/pages/PaymentDetail.tsx",
  "src/pages/Payments.tsx",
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

/**
 * The files quote-deposit.test.ts reads BY PATH to prove every place that turns
 * a quote's deposit settings into cents uses the shared, capped rule (QT-06).
 */
const QUOTE_DEPOSIT_READERS = [
  "supabase/functions/collect-deposit/index.ts",
  "supabase/functions/client-portal/index.ts",
  "supabase/functions/stripe-webhook/index.ts",
  "supabase/functions/send-quote-email/index.ts",
  "src/pages/CollectDeposit.tsx",
  "src/components/ClientPreviewDialog.tsx",
  "src/pages/QuoteDetail.tsx",
  "src/pages/QuoteCreate.tsx",
  "supabase/functions/_shared/deposit-approval.ts",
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
for (const f of VOID_GUARD_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing void-guard file: ${f} -- invoice-void.test.ts reads it by path.`);
  }
}
for (const f of NOTE_GUARD_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing notes-guard file: ${f} -- invoice-notes.test.ts reads it by path.`);
  }
}
for (const f of LEDGER_WRITER_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing ledger-writer file: ${f} -- ledger-writers-wired.test.ts reads it by path.`);
  }
}
for (const f of DEPOSIT_APPROVAL_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing deposit-approval file: ${f} -- deposit-approval-wiring.test.ts reads it by path.`);
  }
}
for (const f of INVOICE_WRITER_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing invoice-writer file: ${f} -- invoice-writes-wired.test.ts reads it by path.`);
  }
}
for (const f of CHARGE_LINK_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing charge-link file: ${f} -- charge-invoice-link.test.ts reads it by path.`);
  }
}
for (const f of ENROLLMENT_FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing enrollment file: ${f} -- subscription-enrollment-wired.test.ts reads it by path.`);
  }
}
for (const f of QUOTE_DEPOSIT_READERS) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    fail(`missing quote-deposit reader: ${f} -- quote-deposit.test.ts reads it by path.`);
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
