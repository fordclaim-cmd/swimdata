import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ledgerInvoiceForCharge } from "../../../supabase/functions/_shared/charge-invoice-link";

/**
 * A STRIPE CHARGE IS LINKED TO THE INVOICE ITS PAYMENTS ROW SAYS IT PAID (IP-17).
 *
 * Stripe's 2025-03-31.basil release removed `invoice` from Charge, and
 * manage-invoices is pinned to 2025-08-27.basil. get_charge_detail still asked
 * Stripe to expand ["customer", "invoice"], so Stripe refused the request and
 * the transaction page read "Payment not found" for every charge. Two more
 * readers of the removed field failed without a sound: list_charges always sent
 * `invoice_id: undefined`, and refund_charge's fallback for a payments row with
 * no invoice_id always found no invoice. That branch now never asks: a row with
 * no invoice_id is unlinked on purpose, and its refund is recorded in the ledger
 * only.
 *
 * The tenant's own payments ledger now says which invoice a charge paid, and a
 * Stripe-hosted invoice payment with no ledger row is found through Stripe's
 * invoice payments. The first half of this file pins the ledger decision. The
 * second half pins the wiring, sliced between exact anchor lines. A missing
 * anchor THROWS, so an edit that moves one turns this suite red rather than
 * quietly checking an empty string. Re-anchor it; do not delete it.
 * scripts/money-guards-wired.mjs checks the files still exist.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const MANAGE_INVOICES = "supabase/functions/manage-invoices/index.ts";
const PAYMENT_DETAIL = "src/pages/PaymentDetail.tsx";
const PAYMENTS = "src/pages/Payments.tsx";

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

/** Position of `needle` in `block` at or after `from`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string, from = 0): number {
  const i = block.indexOf(needle, from);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

const action = (name: string, next: string) =>
  slice(read(MANAGE_INVOICES), `if (action === "${name}") {`, `if (action === "${next}") {`, MANAGE_INVOICES);

describe("ledgerInvoiceForCharge: which invoice the payments ledger says a charge paid", () => {
  it("no ledger row leaves the question open", () => {
    expect(ledgerInvoiceForCharge([])).toEqual({ decided: false, invoiceId: null });
  });

  it("one row with an invoice links that invoice", () => {
    expect(ledgerInvoiceForCharge([{ invoice_id: "inv-1" }])).toEqual({ decided: true, invoiceId: "inv-1" });
  });

  it("one row with no invoice is decided with no link, because a held payment belongs to no invoice", () => {
    expect(ledgerInvoiceForCharge([{ invoice_id: null }])).toEqual({ decided: true, invoiceId: null });
  });

  it("two rows naming the same invoice link it", () => {
    expect(ledgerInvoiceForCharge([{ invoice_id: "inv-1" }, { invoice_id: "inv-1" }])).toEqual({
      decided: true,
      invoiceId: "inv-1",
    });
  });

  it("rows naming different invoices link none, because a batch payment belongs to no single invoice", () => {
    expect(ledgerInvoiceForCharge([{ invoice_id: "inv-1" }, { invoice_id: "inv-2" }])).toEqual({
      decided: true,
      invoiceId: null,
    });
    expect(ledgerInvoiceForCharge([{ invoice_id: "inv-1" }, { invoice_id: null }])).toEqual({
      decided: true,
      invoiceId: "inv-1",
    });
  });
});

describe("manage-invoices reads the charge's invoice from the ledger, never from Charge.invoice", () => {
  it("imports the shared decision", () => {
    expect(read(MANAGE_INVOICES)).toContain('from "../_shared/charge-invoice-link.ts"');
  });

  it("the Stripe invoice lookup goes through invoice payments and lets a failure escape to its caller", () => {
    const src = read(MANAGE_INVOICES);
    const lookup = slice(src, "const stripeInvoiceIdForPaymentIntent = async", "const crmInvoiceForCharge = async", MANAGE_INVOICES);
    at(lookup, "stripe.invoicePayments.list(", "stripeInvoiceIdForPaymentIntent");
    at(lookup, "payment_intent: paymentIntentId", "stripeInvoiceIdForPaymentIntent");
    expect(lookup, "the Stripe lookup swallows its own failure").not.toContain("catch");
  });

  it("the page resolver asks this tenant's ledger first and treats a failed Stripe lookup as no link", () => {
    const src = read(MANAGE_INVOICES);
    const resolver = slice(src, "const crmInvoiceForCharge = async", "// ── CREATE INVOICE ──", MANAGE_INVOICES);
    const ledger = at(resolver, '.from("payments")', "crmInvoiceForCharge");
    at(resolver, '.eq("stripe_charge_id", charge.id)', "crmInvoiceForCharge");
    at(resolver, '.eq("company_id", companyId)', "crmInvoiceForCharge");
    const stripeLookup = at(resolver, "stripeInvoiceIdForPaymentIntent(", "crmInvoiceForCharge");
    expect(ledger, "Stripe is asked before the ledger").toBeLessThan(stripeLookup);
    at(resolver, "catch (", "crmInvoiceForCharge");
  });

  it("get_charge_detail no longer expands or reads the removed field", () => {
    const b = action("get_charge_detail", "refund_charge");
    expect(b, "get_charge_detail still expands invoice").not.toContain('"invoice"]');
    expect(b, "get_charge_detail still reads Charge.invoice").not.toContain("charge.invoice");
    at(b, "crmInvoiceForCharge(", "get_charge_detail");
  });

  it("list_charges links each charge through the payments ledger", () => {
    const b = action("list_charges", "setup_payment_method");
    expect(b, "list_charges still reads Charge.invoice").not.toContain("c.invoice");
    at(b, '.from("payments")', "list_charges");
    at(b, '.eq("company_id", companyId)', "list_charges");
    at(b, "ledgerInvoiceForCharge(", "list_charges");
  });

  it("refund_charge records a refund of a payments row with no invoice in the ledger only, and never asks Stripe which invoice it paid", () => {
    const b = action("refund_charge", "record_manual_refund");
    expect(b, "refund_charge still reads Charge.invoice").not.toContain("charge.invoice");
    expect(b, "refund_charge uses the best-effort page resolver").not.toContain("crmInvoiceForCharge(");
    expect(b, "refund_charge asks Stripe which invoice a charge paid").not.toContain("stripeInvoiceIdForPaymentIntent");
    expect(b, "refund_charge asks Stripe which invoice a charge paid").not.toContain("invoicePayments");
    expect(b, "refund_charge matches an invoice by its Stripe twin").not.toContain('.eq("stripe_invoice_id"');
    expect(b.split("applyRefundToInvoice(").length - 1, "refund_charge applies a refund to an invoice other than the row's own").toBe(1);
    expect(b.split("uncreditRefundedDeposit(").length - 1, "refund_charge un-credits a deposit other than the row's own").toBe(1);
    const linked = at(b, "applyRefundToInvoice(row.invoice_id, delta", "refund_charge");
    const unlinkedStart = at(b, "} else {", "refund_charge", linked);
    const unlinked = b.slice(unlinkedStart, at(b, "if (!settled) {", "refund_charge", unlinkedStart));
    at(unlinked, "refund has no linked invoice", "refund_charge's unlinked branch");
    expect(unlinked, "the unlinked branch calls Stripe").not.toContain("stripe.");
    expect(unlinked, "the unlinked branch reads invoices").not.toContain('.from("invoices")');
    at(b, "requires_reconciliation: true", "refund_charge");
  });
});

describe("the payment screens show the CRM invoice", () => {
  it("neither screen treats the link as a Stripe in_ id", () => {
    expect(read(PAYMENT_DETAIL)).not.toContain('replace("in_"');
    expect(read(PAYMENTS)).not.toContain('replace("in_"');
  });

  it("the Payments list shows the invoice number the function returns", () => {
    const src = read(PAYMENTS);
    const row = /type ChargeRow = \{([\s\S]*?)\n\};/.exec(src);
    expect(row, "ChargeRow is not declared").not.toBeNull();
    expect(row![1]).toContain("invoice_number:");
    expect(src).toContain("c.invoice_number");
  });
});
