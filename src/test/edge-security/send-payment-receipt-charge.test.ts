import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A RECEIPT FOR A STRIPE CHARGE IS BUILT FROM THE TENANT'S OWN LEDGER (IP-25).
 *
 * PaymentDetail's Send Receipt used to open Stripe's receipt page and send
 * nothing. It now asks send-payment-receipt for a receipt by `charge_id`. That
 * mode must not become a way to email a customer an invented figure: the
 * amount, the invoice reference and the recipient all come from the payments
 * rows this tenant recorded for the charge (by charge id, then by its payment
 * intent), and nothing in the request but the charge id, the subject and the
 * message is read. Money held off an invoice, or refunded in full, gets no
 * receipt, as payment-emails.ts already decides for the automatic receipt.
 *
 * No e2e test reaches this: every spec intercepts send-payment-receipt, and
 * the behaviour lives only in deployed code.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const FN = "supabase/functions/send-payment-receipt/index.ts";
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

/** From the first `start` up to (not including) the first `end` after it. */
function between(src: string, start: string, end: string): string {
  const from = src.indexOf(start);
  if (from < 0) throw new Error(`${FN}: anchor not found: ${start}`);
  const to = src.indexOf(end, from + start.length);
  if (to < 0) throw new Error(`${FN}: end anchor not found after ${start}: ${end}`);
  return src.slice(from, to);
}

describe("send-payment-receipt charge mode (IP-25)", () => {
  const src = read(FN);
  const chargeMode = () => between(src, "async function receiptForCharge(", "async function receiptForInvoice(");
  const handler = () => between(src, "Deno.serve(", "\n});");

  it("finds the charge in this tenant's ledger, by charge id and then by its payment intent", () => {
    const block = chargeMode();
    expect(block).toContain('.eq("stripe_charge_id", chargeId)');
    expect(block).toContain('.eq("stripe_payment_intent_id"');
    expect(block.split('.eq("company_id", caller.companyId)').length - 1).toBeGreaterThanOrEqual(3);
    // The intent is looked up on the tenant's own connected account.
    expect(block).toContain("connectedStripe(caller.supabase, caller.companyId)");
    expect(block).toContain("Charge not found for this account");
  });

  it("takes nothing from the request but the charge id", () => {
    expect(chargeMode()).not.toContain("payload");
    // The caller-supplied amount is read in invoice mode only.
    expect(handler()).not.toContain("payload.amount_cents");
    const invoiceMode = between(src, "async function receiptForInvoice(", "Deno.serve(");
    expect(invoiceMode).toContain("payload.amount_cents");
  });

  it("refuses held money, a full refund and a void invoice, and keys the send on the charge", () => {
    const block = chargeMode();
    expect(block).toContain("not applied to an invoice; no receipt was sent");
    expect(block).toContain("refunded in full; no receipt was sent");
    expect(block).toContain("voided_at");
    expect(block).toContain("receipt:charge:");
  });

  it("decides the mode before anything else is read", () => {
    const body = handler();
    const charge = body.indexOf("receiptForCharge(");
    const invoice = body.indexOf("receiptForInvoice(");
    expect(charge).toBeGreaterThan(0);
    expect(invoice).toBeGreaterThan(charge);
    expect(body.indexOf('from("customers")')).toBeGreaterThan(invoice);
  });
});
