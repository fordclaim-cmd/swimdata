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
    expect(page).toMatch(/if \(data && payable\) ensureIntent\(\)/);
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
