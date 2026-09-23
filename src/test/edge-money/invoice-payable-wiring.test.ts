import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * THE PAYABLE GATE IS ACTUALLY CALLED WHERE MONEY MOVES.
 *
 * invoice-payable.test.ts pins the rules. None of that helps if a handler stops
 * asking them, and every one of these handlers talks to an untyped Supabase
 * client, so the ways it goes wrong are invisible to typecheck, vitest and
 * schema:audit alike:
 *
 *   - `status` dropped from a select: invoice.status is undefined, the rules
 *     fail closed, and EVERY portal payment is held and never applied;
 *   - the gate moved below stripe.customers.create: a void invoice gets a Stripe
 *     customer written onto it for good before it is refused;
 *   - the hold insert keeping invoice_id: a later refund_charge turns the void
 *     invoice into "refunded" and subtracts cash that was never applied;
 *   - the webhook branch not calling the rule at all, which is the only thing
 *     that stops a void invoice becoming paid for an ACH payment or a browser
 *     that never came back.
 *
 * Each file is read by path and sliced between exact anchor lines. A missing
 * anchor THROWS, so an edit that moves one turns this suite red rather than
 * quietly checking an empty string. Re-anchor it; do not delete it.
 * scripts/money-guards-wired.mjs checks the files still exist.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const CLIENT_PORTAL = "supabase/functions/client-portal/index.ts";
const WEBHOOK = "supabase/functions/stripe-webhook/index.ts";
const CREDIT = "supabase/functions/_shared/portal-payment-credit.ts";
const SHARED = "supabase/functions/_shared/invoice-payable.ts";
const EMAILS = "supabase/functions/_shared/payment-emails.ts";
const PAGE = "src/pages/portal/ClientPortal.tsx";
const MANAGE_INVOICES = "supabase/functions/manage-invoices/index.ts";
const COLLECT_PAYMENT = "src/pages/CollectPayment.tsx";
const INVOICE_DETAIL = "src/pages/InvoiceDetail.tsx";
const MONEY_SPEC = "e2e/money.spec.ts";

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

function portalAction(action: string): string {
  return slice(read(CLIENT_PORTAL), `if (action === "${action}") {`, `if (action === "`, CLIENT_PORTAL);
}

/** Position of `needle` in `block`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string): number {
  const i = block.indexOf(needle);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

/** The column list of the first `.select("...")` after `.from("invoices")`, line comments between them allowed. */
function invoiceSelectColumns(block: string, what: string): string[] {
  const m = /\.from\("invoices"\)(?:\s|\/\/[^\n]*\n)*\.select\("([^"]*)"\)/.exec(block);
  if (!m) throw new Error(`${what}: no .from("invoices").select("<literal>") found`);
  return m[1].split(",").map((c) => c.trim());
}

const webhookBranch = () =>
  slice(read(WEBHOOK), "} else if (md.invoice_id) {", "// A PaymentIntent created by Checkout carries none of our metadata", WEBHOOK);

describe("every file that decides payability imports the one shared rule", () => {
  it("the portal function, the webhook, the credit decision and the portal page", () => {
    expect(read(CLIENT_PORTAL)).toContain('from "../_shared/invoice-payable.ts"');
    expect(read(WEBHOOK)).toContain('from "../_shared/invoice-payable.ts"');
    expect(read(CREDIT)).toContain('from "./invoice-payable.ts"');
    expect(read(PAGE)).toMatch(/from "(\.\.\/)+supabase\/functions\/_shared\/invoice-payable"/);
  });

  it("keeps the payable list in the shared module and nowhere it could drift from", () => {
    const list = /"sent",\s*"partial",\s*"partially_refunded"/;
    // Proves the pattern matches before trusting its absence below.
    expect(read(SHARED)).toMatch(list);
    for (const f of [CLIENT_PORTAL, WEBHOOK, PAGE]) expect(read(f), f).not.toMatch(list);
  });
});

describe("client-portal", () => {
  it("get_invoice judges the invoice before it answers", () => {
    const block = portalAction("get_invoice");
    expect(at(block, "portalInvoiceStanding(", "get_invoice")).toBeLessThan(at(block, "return json({ invoice", "get_invoice"));
  });

  it("create_payment_intent refuses an unpayable invoice before it touches Stripe", () => {
    const block = portalAction("create_payment_intent");
    const gate = at(block, "portalInvoiceStanding(", "create_payment_intent");
    expect(gate, "gate must come before the Stripe customer is created and written onto the invoice").toBeLessThan(
      at(block, "stripe.customers.create(", "create_payment_intent"),
    );
    expect(gate, "gate must come before the intent is minted").toBeLessThan(
      at(block, "stripe.paymentIntents.create(", "create_payment_intent"),
    );
    // settledPaymentDisposition holds a draft only for intents carrying this
    // source; an untagged portal intent would be treated as an office charge.
    expect(block).toContain('source: "client_portal"');
  });

  it("create_payment_intent honours the invoice's card and bank switches before it touches Stripe (IP-21)", () => {
    const block = portalAction("create_payment_intent");
    const columns = invoiceSelectColumns(block, "create_payment_intent");
    expect(columns).toContain("accept_card");
    expect(columns).toContain("accept_ach");
    const rule = at(block, "portalPaymentMethods(", "create_payment_intent");
    expect(rule, "the method check must come before a Stripe customer is created").toBeLessThan(
      at(block, "stripe.customers.create(", "create_payment_intent"),
    );
    expect(rule, "the method check must come before the intent is minted").toBeLessThan(
      at(block, "stripe.paymentIntents.create(", "create_payment_intent"),
    );
    expect(block).toContain('code: "payment_method_not_accepted"');
  });

  it("create_payment_intent charges only what is not already clearing, read off the customer the invoice names (IP-07)", () => {
    const block = portalAction("create_payment_intent");
    expect(invoiceSelectColumns(block, "create_payment_intent"), "the list bound needs the invoice's created_at").toContain("created_at");

    const stripeCreate = at(block, "stripe.paymentIntents.create(", "create_payment_intent");
    const gate = at(block, "portalInvoiceStanding(", "create_payment_intent");
    for (const needle of ["listPortalInvoiceIntents(", "portalInvoiceInFlightCents(", "portalChargeableCents("]) {
      const i = at(block, needle, "create_payment_intent");
      expect(i, `${needle} must come after the payable gate`).toBeGreaterThan(gate);
      expect(i, `${needle} must come before the intent is minted`).toBeLessThan(stripeCreate);
    }
    // The charge, the surcharge and the recorded base are all the chargeable
    // figure, never the whole balance.
    expect(block).not.toContain("String(remaining)");
    expect(block).not.toMatch(/Math\.round\(remaining \*/);
    expect(block).toContain('code: "invoice_payment_in_flight"');

    // A compare-and-set, so two tabs cannot each write their own Stripe
    // customer and leave an intent on one the invoice no longer names.
    const claim = at(block, '.is("stripe_customer_id", null)', "create_payment_intent");
    const update = block.lastIndexOf(".update({ stripe_customer_id:", claim);
    expect(update, "the claim is not the stripe_customer_id update").toBeGreaterThanOrEqual(0);
    const claimStatement = block.slice(block.lastIndexOf("const {", update), claim);
    expect(claimStatement, "the claim's error is not checked").toMatch(/error: \w+/);
    const reRead = block.indexOf('.select("stripe_customer_id")', block.indexOf('.select("stripe_customer_id")', claim) + 1);
    expect(reRead, "a lost claim must re-read the stored customer").toBeGreaterThan(claim);
    expect(reRead, "the re-read must come before the intent is minted").toBeLessThan(stripeCreate);
    expect(block).not.toMatch(/\.update\(\{ stripe_customer_id: stripeCustomerId \}\)\.eq\("id", invoice_id\);/);
  });

  it("create_payment_intent counts a succeeded payment as clearing until it is booked, and fails closed when it cannot tell (IP-07 review)", () => {
    const block = portalAction("create_payment_intent");
    expect(invoiceSelectColumns(block, "create_payment_intent"), "the stamped intent is not read").toContain("stripe_payment_intent_id");
    const toCheck = at(block, "portalSucceededIntentIdsToCheck(", "create_payment_intent");
    const booked = at(block, "readBookedIntentIds(", "create_payment_intent");
    const sum = at(block, "portalInvoiceInFlightCents(", "create_payment_intent");
    expect(toCheck).toBeLessThan(booked);
    expect(booked, "the ledger must be read before the in-flight sum").toBeLessThan(sum);
    const call = block.slice(sum, block.indexOf(");", sum));
    expect(call, "the in-flight sum is not told what is booked").toMatch(/\bbookedIntentIds\b/);
    expect(call).toContain("stampedIntentId: invoice.stripe_payment_intent_id");

    const helper = slice(read(CLIENT_PORTAL), "async function readBookedIntentIds(", "async function cancelPortalIntents(", CLIENT_PORTAL);
    expect(helper).toContain('.from("payments")');
    expect(helper).toContain('.select("stripe_payment_intent_id")');
    expect(helper).toContain('.in("stripe_payment_intent_id"');
    expect(helper, "the ledger read's error is not checked").toMatch(/const \{ data: \w+, error: (\w+) \} = await supabase[\s\S]*if \(\1\)/);
    expect(helper).toContain("return null;");
  });

  it("create_payment_intent cancels forms minted for more than is owed, before it refuses or mints, and mints idempotently (IP-07 review)", () => {
    const block = portalAction("create_payment_intent");
    const stale = at(block, "portalStaleIntentsToCancel(", "create_payment_intent");
    const cancel = at(block, "cancelPortalIntents(", "create_payment_intent");
    const refuse = at(block, 'code: "invoice_payment_in_flight"', "create_payment_intent");
    const mint = at(block, "stripe.paymentIntents.create(", "create_payment_intent");
    expect(at(block, "portalChargeableCents(", "create_payment_intent")).toBeLessThan(stale);
    for (const i of [stale, cancel]) {
      expect(i, "the cancel must run before the in-flight refusal").toBeLessThan(refuse);
      expect(i, "the cancel must run before the intent is minted").toBeLessThan(mint);
    }
    const call = block.slice(stale, block.indexOf("})", stale));
    expect(call).toContain("keepAtOrBelowCents:");
    expect(call).toContain("exceptIntentId: null");

    // One params object, hashed for the key and sent as is.
    expect(block).toMatch(/const intentKey = `portal-invoice-pi-\$\{invoice\.id\}-\$\{await paramsFingerprint\(intentParams\)\}`/);
    expect(block).toContain("stripe.paymentIntents.create(intentParams, { idempotencyKey: intentKey })");
    expect(block).toContain("isIdempotencyConflict(");
    expect(block).toContain('code: "invoice_intent_failed"');
    // A replay of an intent cancelled since is minted again without the key.
    expect(at(block, "portalReplayedIntentUnusable(", "create_payment_intent")).toBeGreaterThan(mint);
  });

  // Bank was made the deposit default, and Stripe's default (automatic)
  // verification lets a homeowner type bank details by hand. Those end in
  // microdeposits the page cannot finish, and nothing cancels a deposit form, so
  // a homeowner who then paid by card was debited twice once they verified. And
  // most connected accounts cannot take bank payments at all, which answered 502
  // and left the panel spinning.
  it.each([
    ["create_payment_intent", "invoice_intent_failed"],
    ["create_deposit_payment_intent", "deposit_intent_failed"],
  ])("%s asks for instant bank verification in the hashed params, and answers a refused bank method as unavailable (QT-11)", (action, failedCode) => {
    const block = portalAction(action);
    const params = at(block, "const intentParams = {", action);
    const options = at(block, "payment_method_options: portalBankPaymentOptions(method),", action);
    const key = at(block, "await paramsFingerprint(intentParams)", action);
    expect(options).toBeGreaterThan(params);
    expect(block.slice(params, options), "the bank options are not inside the params object").not.toContain("};");
    expect(options, "the bank options must be part of what the idempotency key hashes").toBeLessThan(key);

    const conflict = at(block, "if (isIdempotencyConflict(e)) {", action);
    const refused = at(block, 'method === "us_bank_account" && stripeRefusedPaymentMethodType(e)', action);
    const unavailable = at(block, 'code: "payment_method_unavailable"', action);
    const failed = at(block, `code: "${failedCode}"`, action);
    expect(conflict).toBeLessThan(refused);
    expect(refused).toBeLessThan(unavailable);
    expect(unavailable, "a refused bank method must be answered before the generic failure").toBeLessThan(failed);
    expect(block.slice(unavailable, block.indexOf("}, ", unavailable) + 8)).toContain("409");
  });

  it("confirm_payment cancels every other open portal form for the invoice once a payment moved money (IP-07 review)", () => {
    const block = portalAction("confirm_payment");
    const columns = invoiceSelectColumns(block, "confirm_payment");
    expect(columns).toContain("stripe_customer_id");
    expect(columns).toContain("created_at");
    const guard = at(block, 'if (intent.status === "processing" || intent.status === "succeeded") {', "confirm_payment");
    const list = at(block, "listPortalInvoiceIntents(", "confirm_payment");
    const stale = at(block, "portalStaleIntentsToCancel(", "confirm_payment");
    const credit = at(block, 'if (intent.status === "succeeded") {', "confirm_payment");
    expect(guard).toBeLessThan(list);
    expect(list).toBeLessThan(stale);
    expect(stale, "the cancel must run before the credit").toBeLessThan(credit);
    const call = block.slice(stale, block.indexOf("})", stale));
    expect(call).toContain("keepAtOrBelowCents: 0");
    expect(call).toContain("exceptIntentId: intent.id");
    expect(at(block, "cancelPortalIntents(", "confirm_payment")).toBeLessThan(credit);
  });

  it("a cancel never throws: the money has already moved", () => {
    const helper = slice(read(CLIENT_PORTAL), "async function cancelPortalIntents(", "async function resolveCustomer(", CLIENT_PORTAL);
    expect(helper).toContain('paymentIntents.cancel(');
    expect(helper).toContain('cancellation_reason: "duplicate"');
    expect(helper).toMatch(/try \{[\s\S]*\} catch/);
    expect(helper).not.toMatch(/\bthrow\b/);
  });

  it("the intent list is bounded by the invoice, reads one past the cap, and fails closed", () => {
    const src = read(CLIENT_PORTAL);
    const helper = slice(src, "async function listPortalInvoiceIntents(", "async function readBookedIntentIds(", CLIENT_PORTAL);
    expect(helper).toContain("portalInFlightListCreatedGte(invoice.created_at)");
    expect(helper).toContain("autoPagingToArray({ limit: PORTAL_IN_FLIGHT_LIST_CAP + 1 })");
    expect(helper).toContain("> PORTAL_IN_FLIGHT_LIST_CAP");
    expect(helper).toContain("return null;");
    // PaymentIntents never expire, so a window measured back from now misses an
    // old intent confirmed today.
    for (const block of [helper, portalAction("create_payment_intent")]) {
      expect(block).not.toMatch(/created:\s*\{\s*gte:[^}]*Date\.now/);
    }
  });

  it("create_payment_intent counts a payment clearing on the emailed Stripe invoice before it charges, and fails closed (IP-07 review)", () => {
    const block = portalAction("create_payment_intent");
    expect(invoiceSelectColumns(block, "create_payment_intent")).toEqual(expect.arrayContaining(["stripe_invoice_id", "amount_paid"]));
    const gate = at(block, "portalInvoiceStanding(", "create_payment_intent");
    const hosted = at(block, "readHostedInvoiceInFlightCents(", "create_payment_intent");
    const chargeable = at(block, "portalChargeableCents(", "create_payment_intent");
    const mint = at(block, "stripe.paymentIntents.create(", "create_payment_intent");
    expect(hosted).toBeGreaterThan(gate);
    expect(hosted, "the hosted read must feed what may be charged").toBeLessThan(chargeable);
    expect(hosted).toBeLessThan(mint);
    const after = block.slice(hosted, chargeable);
    expect(after, "a hosted read that failed must refuse, not charge").toMatch(/=== null\)[\s\S]*503/);
    expect(after).toMatch(/inFlightCents \+= /);

    const helper = slice(read(CLIENT_PORTAL), "async function readHostedInvoiceInFlightCents(", "const PORTAL_DEPOSIT_REMINT_CAP", CLIENT_PORTAL);
    expect(helper).toContain("portalHostedInvoiceInFlightCents(");
    expect(helper).toMatch(/try \{[\s\S]*\} catch/);
    expect(helper).toContain("return null;");
    expect(helper).not.toMatch(/\bthrow\b/);
    // Those intents are Stripe's own invoice's; cancelling one breaks the link
    // the homeowner was emailed.
    expect(helper).not.toContain("paymentIntents.cancel(");
  });

  it("reads the hosted invoice only for an in_ id, and a Stripe invoice gone from the account refuses nothing (IP-07 review)", () => {
    const block = portalAction("create_payment_intent");
    const hosted = at(block, "readHostedInvoiceInFlightCents(", "create_payment_intent");
    // The checkout credit stamps a pi_ in stripe_invoice_id; reading that as an
    // invoice threw every time and the balance could never be paid.
    const guard = block.lastIndexOf("stripeInvoiceIdIsHosted(invoice.stripe_invoice_id)", hosted);
    expect(guard, "the hosted read must be guarded by stripeInvoiceIdIsHosted").toBeGreaterThanOrEqual(0);
    // The guard is the condition of the block the read sits in, not an earlier one.
    expect(block.slice(guard, hosted)).not.toMatch(/\n\s*\}\s*\n/);

    const helper = slice(read(CLIENT_PORTAL), "async function readHostedInvoiceInFlightCents(", "const PORTAL_DEPOSIT_REMINT_CAP", CLIENT_PORTAL);
    const retrieve = at(helper, "stripe.invoices.retrieve(", "readHostedInvoiceInFlightCents");
    const missing = at(helper, "if (stripeResourceMissing(retrieveError)) {", "readHostedInvoiceInFlightCents");
    expect(missing).toBeGreaterThan(retrieve);
    // Missing answers 0; any other failed read still answers null (a 503).
    const branch = helper.slice(missing, at(helper, "stripe.invoicePayments", "readHostedInvoiceInFlightCents"));
    expect(branch).toMatch(/^if \(stripeResourceMissing\(retrieveError\)\) \{[\s\S]{0,300}return 0;\s*\}[\s\S]*return null;/);
  });

  it("confirm_payment reads status, passes the source, and holds before it can credit", () => {
    const block = portalAction("confirm_payment");
    expect(invoiceSelectColumns(block, "confirm_payment")).toContain("status");

    const call = block.slice(at(block, "decidePortalCredit({", "confirm_payment"));
    expect(call.slice(0, call.indexOf("});")), "decidePortalCredit is not told the intent's source").toContain("intentSource:");

    const hold = at(block, 'decision.kind === "hold"', "confirm_payment");
    expect(hold, "the hold branch must run before the non-credit early return").toBeLessThan(
      at(block, 'if (decision.kind !== "credit")', "confirm_payment"),
    );
    // The credit write takes its columns from the shared patch (IP-02).
    const credit = at(block, "status: patch.status", "confirm_payment");
    expect(hold, "the hold branch must run before the credit write").toBeLessThan(credit);

    const holdBranch = block.slice(hold, block.indexOf('if (decision.kind !== "credit")'));
    expect(holdBranch, "held money must not be linked to the invoice").toContain("invoice_id: null");
    expect(holdBranch).not.toContain("amount_paid:");
    expect(holdBranch).not.toContain("paid_at:");
    expect(holdBranch).toContain("heldPaymentNotice(");
  });
});

describe("stripe-webhook payment_intent, the md.invoice_id branch", () => {
  it("reads status", () => {
    expect(invoiceSelectColumns(webhookBranch(), "webhook md.invoice_id")).toContain("status");
  });

  it("decides applicability, with the intent's source, before the in-flight note and before the credit", () => {
    const branch = webhookBranch();
    const rule = at(branch, "settledPaymentDisposition(", "webhook");
    expect(rule).toBeLessThan(at(branch, "inFlightPaymentNote(", "webhook"));
    expect(rule).toBeLessThan(at(branch, "status: patch.status", "webhook"));
    const call = branch.slice(rule);
    expect(call.slice(0, call.indexOf("});"))).toContain("source: md.source");
  });

  it("writes held money with no invoice link and notifies the office", () => {
    const branch = webhookBranch();
    expect(branch).toContain("invoice_id: null");
    expect(branch).toContain("heldPaymentNotice(");
    expect(branch).toContain("held:");
  });

  it("the payment email sender reaches a human for held money and sends no receipt for it", () => {
    // Shared since the IP-02 review, when Charge Card and the portal began
    // sending for their own credits. The webhook's held branch still calls it.
    expect(read(WEBHOOK)).toContain('from "../_shared/payment-emails.ts"');
    const src = read(EMAILS);
    const fn = src.slice(at(src, "export async function sendPaymentEmails(", EMAILS));
    expect(fn).toContain("officeNotificationAddress(");
    expect(fn).toMatch(/if \(!opts\.held && settings\.send_payment_receipts && customerEmail\)/);
  });
});

describe("the portal page", () => {
  it("asks for a payment intent only for a payable invoice", () => {
    const page = read(PAGE);
    expect(page).toContain("portalInvoiceStanding(");
    // payMethod is null when the invoice accepts no online method (IP-21); no
    // second intent once a payment went through or is already clearing (IP-07),
    // nor while one is being confirmed (IP-37).
    expect(page).toMatch(/if \(data && payable && payMethod && !outcome && !inFlightNotice && !paying\) ensureIntent\(\)/);
  });

  it("chooses whether to save the method before the intent, and never while a payment is confirming (IP-37)", () => {
    const page = read(PAGE);
    const payForm = slice(page, "function PayForm(", "function QuotesList(", PAGE);
    // The save box lived inside PayForm, which mounts only once an intent
    // exists, so ticking it could never reach the intent.
    expect(payForm).toContain("onSubmittingChange");
    expect(payForm).not.toContain("onToggleSave");
    expect(payForm).not.toContain("Save payment method for future services");
    const view = slice(page, "function InvoiceView(", "function PayForm(", PAGE);
    expect(view).toMatch(/<SaveMethodCheckbox checked=\{savedMethod\}[^>]*disabled=\{paying\}/);
    expect(view).toMatch(/<MethodPicker [^>]*disabled=\{paying\}/);
    expect(view).toContain("onSubmittingChange={setPaying}");
    expect(view).toMatch(/\[data, payMethod, payable, savedMethod\]/);
  });

  it("a form whose intent was cancelled re-reads the invoice instead of reporting a failed payment (IP-07 review)", () => {
    const page = read(PAGE);
    const payForm = slice(page, "function PayForm(", "function QuotesList(", PAGE);
    const branch = at(payForm, '"payment_intent_unexpected_state"', "PayForm");
    expect(branch, "the stale-intent branch must come before the failure toast").toBeLessThan(at(payForm, 'title: "Payment failed"', "PayForm"));
    expect(payForm).toContain("onIntentStale()");
    const view = slice(page, "function InvoiceView(", "function PayForm(", PAGE);
    expect(view).toContain("onIntentStale=");
  });

  it("tells the homeowner a bank payment is processing instead of offering Pay again (IP-07)", () => {
    const page = read(PAGE);
    const payForm = slice(page, "function PayForm(", "function QuotesList(", PAGE);
    expect(payForm).toMatch(/paymentIntent\?\.status === "processing"/);
    const view = slice(page, "function InvoiceView(", "function PayForm(", PAGE);
    expect(view).toContain('"invoice_payment_in_flight"');
    expect(view).toContain("onOutcome=");
  });

  it("a bank payment waiting on microdeposits is reported, never silent, and never confirmed as money that moved (QT-11)", () => {
    const page = read(PAGE);
    const payForm = slice(page, "function PayForm(", "function QuotesList(", PAGE);
    const moved = at(payForm, 'if (paymentIntent?.status === "succeeded" || paymentIntent?.status === "processing") {', "PayForm");
    const branch = at(payForm, 'paymentIntent?.status === "requires_action"', "PayForm");
    expect(moved).toBeLessThan(branch);
    const rest = payForm.slice(branch, at(payForm, "} finally {", "PayForm"));
    expect(rest).toContain('"verify_with_microdeposits"');
    expect(rest).toContain('"verifying"');
    expect(rest).toContain('title: "Payment not completed"');
    expect(rest, "a payment waiting on verification has moved no money").not.toContain("confirmMovedPayment(");
    expect(rest).not.toContain("onPaid");
  });

  it("learns once per portal session that the company cannot take bank payments, not once per document (QT-11)", () => {
    const page = read(PAGE);
    const root = slice(page, "export default function ClientPortal(", "function money(", PAGE);
    expect(root).toContain("const [bankRefused, setBankRefused] = useState(false);");
    expect(root).toMatch(/<InvoiceView [^\n]*bankRefused=\{bankRefused\} onBankRefused=\{refuseBank\}/);
    expect(root).toMatch(/<QuoteView [^\n]*bankRefused=\{bankRefused\} onBankRefused=\{refuseBank\}/);
    for (const [start, end] of [
      ["function InvoiceView(", "function PayForm("],
      ["function QuoteView(", "function Appointments("],
    ]) {
      const view = slice(page, start, end, PAGE);
      expect(view, `${start} keeps its own copy, which is forgotten on Back`).not.toMatch(/\[bankRefused, /);
      expect(view).toContain("portalMethodsOffered(");
      const refusal = at(view, 'e.code === "payment_method_unavailable"', start);
      expect(view.slice(refusal, view.indexOf("return;", refusal))).toContain("onBankRefused()");
    }
  });

  it("offers only the payment methods the invoice accepts (IP-21)", () => {
    const page = read(PAGE);
    const view = slice(page, "function InvoiceView(", "function PayForm(", PAGE);
    expect(view).toContain("portalPaymentMethods(");
    // The old picker hard-coded both buttons whatever the invoice said.
    expect(view).not.toMatch(/useState<"us_bank_account" \| "card">\("us_bank_account"\)/);
  });

  it("files the invoice list by the shared rule, not by the balance alone (IP-19)", () => {
    const page = read(PAGE);
    const list = slice(page, "function InvoicesList(", "function InvoiceView(", PAGE);
    expect(list).toContain("portalInvoiceListGroup(");
    // The old rule: anything not "paid" with a balance was owed, so a refunded
    // or written-off invoice was listed under Open or Past due.
    expect(list).not.toMatch(/inv\.status === "paid" \|\| remaining <= 0/);
  });
});

describe("the office's payment gates (IP-10)", () => {
  // Charge Card was offered, and auto_charge went ahead, on an invoice written
  // off as bad debt or refunded: the page checked "not paid or void" and the
  // action "not paid". Both now ask the shared office rule, and ask it before
  // anything is read for the charge or sent to Stripe.
  const manageAction = (action: string) =>
    slice(read(MANAGE_INVOICES), `if (action === "${action}") {`, `if (action === "`, MANAGE_INVOICES);

  it("manage-invoices imports the shared rule", () => {
    expect(read(MANAGE_INVOICES)).toContain('from "../_shared/invoice-payable.ts"');
  });

  it("auto_charge refuses an invoice the office cannot take money on before it looks up the method, issues a draft or charges", () => {
    const block = manageAction("auto_charge");
    const gate = at(block, "isOfficePayableInvoiceStatus(inv.status)", "auto_charge");
    expect(gate).toBeLessThan(at(block, '.from("customer_payment_methods")', "auto_charge"));
    expect(gate).toBeLessThan(at(block, "issueDraftsForCharge(", "auto_charge"));
    expect(gate).toBeLessThan(at(block, "stripe.paymentIntents.create(", "auto_charge"));
    expect(block).toContain('code: "invoice_not_payable"');
  });

  it("collect_payment asks the same rule instead of its own list", () => {
    const block = manageAction("collect_payment");
    expect(block).toContain("isOfficePayableInvoiceStatus(inv.status)");
    expect(block).not.toContain('inv.status === "bad_debt"');
  });

  it("Collect Payment lists what the shared rule allows and keeps no copy of it", () => {
    const page = read(COLLECT_PAYMENT);
    expect(page).toMatch(
      /import\s*\{[^}]*\bOFFICE_PAYABLE_INVOICE_STATUSES\b[^}]*\}\s*from\s*"(\.\.\/)+supabase\/functions\/_shared\/invoice-payable"/,
    );
    expect(page).not.toMatch(/\["draft",\s*"sent",\s*"partial",\s*"partially_refunded"\]/);
  });

  it("the invoice page offers Collect Payment and Charge Card only where the rule allows it", () => {
    const page = read(INVOICE_DETAIL);
    expect(page).toContain("isOfficePayableInvoiceStatus(status)");
    expect(page).toContain("autopayMethod && canTakePayment");
  });

  it("money.spec's Connect-refusal fixture picks an invoice the status gates let through to Stripe", () => {
    // Those tests expect the Connect refusal. A refunded invoice with a balance,
    // possible since IP-05, is now refused earlier as invoice_not_payable.
    const spec = read(MONEY_SPEC);
    const fixture = spec.slice(at(spec, "async function invoiceWithBalance(", MONEY_SPEC));
    const body = fixture.slice(0, fixture.indexOf("\n}\n"));
    expect(body).not.toContain('["paid", "void", "bad_debt"]');
    expect(body).toContain('"partially_refunded"');
  });
});

/**
 * THE OFFICE'S "STILL OWED" READS USE THE SAME PAYABLE RULE (IP-50).
 *
 * InvoiceDetail's "Outstanding balance on other invoices" and the Online
 * Payments Receivables figure listed only sent and partial, so a partially
 * refunded invoice with money still owing was left out. The detail page also
 * printed $0.00 when its read failed, instead of hiding the line.
 */
describe("office balance reads use PAYABLE_INVOICE_STATUSES", () => {
  const sliceFrom = (src: string, start: string, end: string): string => {
    const a = src.indexOf(start);
    if (a < 0) throw new Error(`anchor not found: ${start}`);
    const b = src.indexOf(end, a);
    if (b < 0) throw new Error(`anchor not found: ${end}`);
    return src.slice(a, b);
  };

  it("InvoiceDetail's account balance counts part-refunded invoices and hides on a failed read", () => {
    const page = read("src/pages/InvoiceDetail.tsx");
    const q = sliceFrom(page, 'queryKey: ["customer-account-balance"', "enabled:");
    expect(q).toContain('.in("status", [...PAYABLE_INVOICE_STATUSES])');
    expect(q).not.toContain('["sent", "partial"]');
    expect(q).toContain("if (error) throw error");
    expect(q).not.toContain("if (error) return 0");
  });

  it("Online Payments' Receivables counts part-refunded invoices", () => {
    const tab = read("src/pages/settings/OnlinePaymentsTab.tsx");
    const q = sliceFrom(tab, "// Receivables come from", "outstandingReceivables(");
    expect(q).toContain('.in("status", [...PAYABLE_INVOICE_STATUSES])');
    expect(q).not.toContain('["sent", "partial"]');
    // Most part-refunded invoices owe nothing, so the "N outstanding invoices"
    // count comes from the balance-filtered rows, not every row fetched.
    expect(tab).toContain("outstandingReceivables(invs || [])");
    expect(tab).toContain("receivableCount: receivables.count");
    expect(tab).not.toContain("receivableCount: (invs || []).length");
  });
});
