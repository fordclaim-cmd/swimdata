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
    // payMethod is null when the invoice accepts no online method (IP-21).
    expect(page).toMatch(/if \(data && payable && payMethod\) ensureIntent\(\)/);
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
