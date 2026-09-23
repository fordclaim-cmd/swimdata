import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * THE QUOTE-STATUS GATE ON DEPOSITS IS ACTUALLY ASKED WHERE A DEPOSIT IS TAKEN (QT-02).
 *
 * quote-deposit-open.test.ts pins the rule. This pins that the four places that
 * offer or take a deposit still ask it, and still read the column it needs:
 *
 *   - client-portal create_deposit_payment_intent, before Stripe is reached;
 *   - collect-deposit loadDepositState, before the prior-payment reads, so both
 *     the manual record and the Checkout path are refused;
 *   - the portal quote page, before it asks for an intent;
 *   - the office quote page, which offers Collect D.
 *
 * Every handler here talks to an untyped Supabase client, so `status` dropping
 * out of a select is invisible to typecheck: the rule would then see undefined
 * and refuse every deposit. Each file is read by path and sliced between exact
 * anchor lines. A missing anchor THROWS. Re-anchor it; do not delete it.
 * scripts/money-guards-wired.mjs checks the files still exist.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const CLIENT_PORTAL = "supabase/functions/client-portal/index.ts";
const COLLECT_DEPOSIT = "supabase/functions/collect-deposit/index.ts";
const PORTAL_PAGE = "src/pages/portal/ClientPortal.tsx";
const QUOTE_PAGE = "src/pages/QuoteDetail.tsx";

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

/** Position of `needle` in `block`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string): number {
  const i = block.indexOf(needle);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

/**
 * The reads of the quote's jobs and of those jobs' invoices, each with its error
 * destructured and checked, and the position of the rule that judges them.
 */
function jobInvoiceCheck(block: string, what: string): { jobs: number; invoices: number; rule: number } {
  const jobs = /const \{ data: \w+, error: (\w+) \} = await \w+\s*\.from\("jobs"\)\s*\.select\("id"\)\s*\.eq\("quote_id", quote\.id\)\s*\.eq\("company_id", \w+\);\s*if \(\1\)/.exec(block);
  if (!jobs) throw new Error(`${what}: no checked jobs-by-quote_id read found`);
  const invoices = /const \{ data: \w+, error: (\w+) \} = await \w+\s*\.from\("invoices"\)\s*\.select\("status"\)\s*\.in\("job_id", [^)]*\)\s*\.eq\("company_id", \w+\);\s*if \(\1\)/.exec(block);
  if (!invoices) throw new Error(`${what}: no checked invoices-by-job_id read found`);
  const rule = at(block, "depositBilledOnJobInvoice(", what);
  expect(jobs.index).toBeLessThan(invoices.index);
  expect(invoices.index).toBeLessThan(rule);
  return { jobs: jobs.index, invoices: invoices.index, rule };
}

/** The column list of the first `.select("...")` after `.from("quotes")`, line comments between them allowed. */
function quoteSelectColumns(block: string, what: string): string[] {
  const m = /\.from\("quotes"\)(?:\s|\/\/[^\n]*\n)*\.select\("([^"]*)"\)/.exec(block);
  if (!m) throw new Error(`${what}: no .from("quotes").select("<literal>") found`);
  return m[1].split(",").map((c) => c.trim());
}

describe("every place that offers or takes a deposit imports the one rule", () => {
  it("client-portal, collect-deposit, the portal page and the quote page", () => {
    expect(read(CLIENT_PORTAL)).toContain('from "../_shared/quote-deposit-open.ts"');
    expect(read(COLLECT_DEPOSIT)).toContain('from "../_shared/quote-deposit-open.ts"');
    expect(read(PORTAL_PAGE)).toMatch(/from "(\.\.\/)+supabase\/functions\/_shared\/quote-deposit-open"/);
    expect(read(QUOTE_PAGE)).toMatch(/from "(\.\.\/)+supabase\/functions\/_shared\/quote-deposit-open"/);
  });
});

describe("client-portal create_deposit_payment_intent", () => {
  const block = () =>
    slice(read(CLIENT_PORTAL), 'if (action === "create_deposit_payment_intent") {', 'if (action === "', CLIENT_PORTAL);

  it("reads status and judges it before Stripe is reached or an intent minted", () => {
    const b = block();
    expect(quoteSelectColumns(b, "create_deposit_payment_intent")).toContain("status");
    const gate = at(b, "portalQuoteDepositStanding(", "create_deposit_payment_intent");
    // `await`, because the action's header comment names getStripe() too.
    expect(gate).toBeLessThan(at(b, "await getStripe(", "create_deposit_payment_intent"));
    expect(gate).toBeLessThan(at(b, "stripe.paymentIntents.create(", "create_deposit_payment_intent"));
    expect(b).toContain('code: "quote_not_payable"');
  });

  it("refuses once the quote's job has a live invoice, after the status gate and before Stripe", () => {
    const b = block();
    const { jobs, rule } = jobInvoiceCheck(b, "create_deposit_payment_intent");
    expect(at(b, "portalQuoteDepositStanding(", "create_deposit_payment_intent")).toBeLessThan(jobs);
    expect(rule).toBeLessThan(at(b, "await getStripe(", "create_deposit_payment_intent"));
    expect(rule).toBeLessThan(at(b, "stripe.paymentIntents.create(", "create_deposit_payment_intent"));
    expect(b.slice(rule)).toMatch(/^depositBilledOnJobInvoice\([\s\S]{0,400}code: "quote_deposit_billed_on_invoice"/);
  });
  it("re-mints a cancelled intent the keyed create replayed, so a quote declined and re-sent can still take its deposit (QT-02 review)", () => {
    const b = block();
    const keyed = at(b, "stripe.paymentIntents.create(intentParams, { idempotencyKey: depositIntentKey })", "create_deposit_payment_intent");
    const check = at(b, "remintCancelledDepositReplay(", "create_deposit_payment_intent");
    expect(check).toBeGreaterThan(keyed);
    // Inside the same try, so a failed re-mint answers the homeowner like any failed mint.
    expect(check).toBeLessThan(at(b, "} catch (e) {", "create_deposit_payment_intent"));
    expect(b.slice(check, check + 200)).toContain("depositIntentKey");

    const src = read(CLIENT_PORTAL);
    const helper = slice(src, "async function remintCancelledDepositReplay(", "/** More Stripe customers than this", CLIENT_PORTAL);
    // A replay reports the status at creation, so the intent is read again.
    const retrieve = at(helper, "stripe.paymentIntents.retrieve(current.id)", "remintCancelledDepositReplay");
    const rule = at(helper, "depositReplayNeedsRemint(status)", "remintCancelledDepositReplay");
    expect(retrieve).toBeLessThan(rule);
    expect(helper).toContain("idempotencyKey: `${depositIntentKey}-remint-${current.id}`");
    expect(helper).toMatch(/for \(let attempt = 0; attempt < PORTAL_DEPOSIT_REMINT_CAP; attempt\+\+\)/);
    expect(src).toMatch(/const PORTAL_DEPOSIT_REMINT_CAP = \d+;/);
    expect(helper).not.toContain("paymentIntents.cancel(");
  });
});

describe("client-portal decline_quote", () => {
  const block = () => slice(read(CLIENT_PORTAL), 'if (action === "decline_quote") {', 'if (action === "', CLIENT_PORTAL);

  it("cancels the quote's open deposit forms, and refuses while one is clearing, before the decline is written (QT-02 review)", () => {
    const b = block();
    expect(quoteSelectColumns(b, "decline_quote"), "the list bound needs the quote's created_at").toContain("created_at");
    const onFile = at(b, "portalQuoteDepositOnFile(", "decline_quote");
    const list = at(b, "listPortalQuoteDepositIntents(", "decline_quote");
    const booked = at(b, "readBookedDepositIntentIds(", "decline_quote");
    const rule = at(b, "portalDepositIntentsOnDecline(", "decline_quote");
    const cancel = at(b, "paymentIntents.cancel(", "decline_quote");
    const write = at(b, 'status: "declined",', "decline_quote");
    expect(onFile).toBeLessThan(list);
    expect(list).toBeLessThan(booked);
    expect(booked).toBeLessThan(rule);
    expect(rule).toBeLessThan(cancel);
    expect(cancel, "the forms must be cancelled before the decline is written").toBeLessThan(write);

    // A read that failed, a truncated list and a cancel that failed all refuse
    // with a retryable 503 and write nothing.
    const between = b.slice(list, write);
    expect((between.match(/, 503\)/g) || []).length, "every failure between the list and the write must 503").toBeGreaterThanOrEqual(4);
    const cancelBlock = b.slice(b.lastIndexOf("try {", cancel), write);
    expect(cancelBlock).toMatch(/\} catch[\s\S]*503/);
    expect(b.slice(rule, cancel)).toContain('code: "deposit_on_file"');
  });

  it("the deposit list is bounded by the quote, capped, reads the email's customers, and fails closed", () => {
    const helper = slice(read(CLIENT_PORTAL), "async function listPortalQuoteDepositIntents(", "async function readBookedDepositIntentIds(", CLIENT_PORTAL);
    expect(helper).toContain("portalInFlightListCreatedGte(quote.created_at)");
    expect(helper).toContain("stripe.customers.list({ email");
    expect(helper).toContain("PORTAL_IN_FLIGHT_LIST_CAP + 1");
    expect(helper).toContain("> PORTAL_IN_FLIGHT_LIST_CAP");
    expect(helper).toMatch(/try \{[\s\S]*\} catch/);
    expect(helper).toContain("return null;");
    expect(helper).not.toMatch(/\bthrow\b/);
  });

  it("the booked read is scoped to the tenant and checks its error", () => {
    const helper = slice(read(CLIENT_PORTAL), "async function readBookedDepositIntentIds(", "async function readBookedIntentIds(", CLIENT_PORTAL);
    expect(helper).toContain('.from("invoices")');
    expect(helper).toContain('.select("stripe_payment_intent_id")');
    expect(helper).toContain('.eq("company_id", companyId)');
    expect(helper).toContain('.in("stripe_payment_intent_id"');
    expect(helper, "the booked read's error is not checked").toMatch(/const \{ data: \w+, error: (\w+) \} = await supabase[\s\S]*if \(\1\)/);
    expect(helper).toContain("return null;");
  });
});

describe("collect-deposit loadDepositState", () => {
  const block = () =>
    slice(read(COLLECT_DEPOSIT), "async function loadDepositState(", "function refuseIfNothingRemains(", COLLECT_DEPOSIT);

  it("reads status and refuses before it reads what has been paid", () => {
    const b = block();
    expect(quoteSelectColumns(b, "loadDepositState")).toContain("status");
    const gate = at(b, "officeDepositRefusal(", "loadDepositState");
    expect(gate).toBeLessThan(at(b, '.from("invoices")', "loadDepositState"));
    expect(gate).toBeLessThan(at(b, '"quote_deposit_holds_in_flight"', "loadDepositState"));
    expect(b.slice(gate)).toMatch(/throw new DepositRefusal\(409/);
  });

  it("refuses once the quote's job has a live invoice, after the status gate and before what has been paid is read", () => {
    const b = block();
    const { jobs, rule } = jobInvoiceCheck(b, "loadDepositState");
    expect(at(b, "officeDepositRefusal(", "loadDepositState")).toBeLessThan(jobs);
    expect(rule).toBeLessThan(at(b, '.select("amount_paid, status, description")', "loadDepositState"));
    expect(rule).toBeLessThan(at(b, '"quote_deposit_holds_in_flight"', "loadDepositState"));
    expect(b.slice(rule)).toMatch(/^depositBilledOnJobInvoice\([\s\S]{0,300}throw new DepositRefusal\(409, \{ \.\.\.officeJobInvoicedRefusal\(quote\.status\) \}\)/);
  });

  it("is what both actions call before doing anything else", () => {
    const src = read(COLLECT_DEPOSIT);
    const state = at(src, "await loadDepositState(", COLLECT_DEPOSIT);
    expect(state).toBeLessThan(at(src, 'if (action === "record_manual_deposit")', COLLECT_DEPOSIT));
    expect(state).toBeLessThan(at(src, "stripe.checkout.sessions.create(", COLLECT_DEPOSIT));
  });
});

describe("the portal quote page", () => {
  it("asks for a deposit intent only on an open quote, and renders the panel from the shared rule", () => {
    const view = slice(read(PORTAL_PAGE), "function QuoteView(", "function Appointments(", PORTAL_PAGE);
    const request = at(view, '"create_deposit_payment_intent"', "QuoteView");
    const effect = view.lastIndexOf("useEffect(", request);
    expect(effect, "the deposit intent is not requested from an effect").toBeGreaterThanOrEqual(0);
    expect(view.slice(effect, request), "the intent effect does not check the quote's status").toContain(
      "portalQuoteDepositStanding(",
    );
    expect(view).toContain("portalDepositPanel(");
  });

  it("never asks again once a payment went through, is clearing or is being confirmed, and says what it charges (QT-11)", () => {
    const view = slice(read(PORTAL_PAGE), "function QuoteView(", "function Appointments(", PORTAL_PAGE);
    const request = at(view, '"create_deposit_payment_intent"', "QuoteView");
    const effect = view.lastIndexOf("useEffect(", request);
    const body = view.slice(effect, request);
    // A reload after a payment (onPaid) must not clear the form or mint a
    // second intent, so this guard comes before the reset and the status check.
    const guard = at(body, "if (outcome || inFlightNotice || paying) return;", "QuoteView intent effect");
    expect(guard).toBeLessThan(at(body, "setClientSecret(null)", "QuoteView intent effect"));
    expect(guard).toBeLessThan(at(body, "portalQuoteDepositStanding(", "QuoteView intent effect"));
    expect(view).toContain("payment_method_type: payMethod");
    expect(view).toContain('"deposit_payment_in_flight"');
    expect(view).toContain("onOutcome=");
    expect(view).toContain("onSubmittingChange=");
    expect(view).toMatch(/\[data, payMethod, savedMethod\]/);
  });

  it("explains a deposit refused because the job was invoiced, and asks for no intent after it", () => {
    const view = slice(read(PORTAL_PAGE), "function QuoteView(", "function Appointments(", PORTAL_PAGE);
    const request = at(view, '"create_deposit_payment_intent"', "QuoteView");
    const effect = view.lastIndexOf("useEffect(", request);
    const body = view.slice(effect, request);
    expect(body).toMatch(/if \(outcome \|\| inFlightNotice \|\| paying\) return;[\s\S]*if \(closedNotice\) return;/);
    expect(view).toContain('"quote_deposit_billed_on_invoice"');
    expect(view).toContain('"quote_not_payable"');
  });
});

describe("the office quote page", () => {
  it("offers Collect D. only where collect-deposit would take one", () => {
    const page = read(QUOTE_PAGE);
    const button = at(page, "Collect D.", QUOTE_PAGE);
    const before = page.slice(Math.max(0, button - 600), button);
    expect(before, "Collect D. is not gated on officeDepositRefusal").toContain("officeDepositRefusal(");
  });
});
