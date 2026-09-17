import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * AN INVOICE-MODE RECEIPT IS KEYED PER RECORDED PAYMENT (IP-36).
 *
 * The key send-payment-receipt hands send-transactional-email becomes Resend's
 * Idempotency-Key. `receipt:<invoice>:<amount>` made a second instalment of the
 * same amount on the same invoice look like a repeat of the first, so its
 * receipt was never delivered. The key is now built by
 * _shared/payment-receipt.ts from the payment the caller names, and a malformed
 * name is refused rather than silently dropped. Charge mode keeps its own key.
 *
 * No e2e test reaches this: every spec intercepts send-payment-receipt.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const FN = "supabase/functions/send-payment-receipt/index.ts";
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function between(src: string, start: string, end: string): string {
  const from = src.indexOf(start);
  if (from < 0) throw new Error(`${FN}: anchor not found: ${start}`);
  const to = src.indexOf(end, from + start.length);
  if (to < 0) throw new Error(`${FN}: end anchor not found after ${start}: ${end}`);
  return src.slice(from, to);
}

describe("send-payment-receipt invoice mode key (IP-36)", () => {
  const src = read(FN);
  const invoiceMode = () => between(src, "async function receiptForInvoice(", "Deno.serve(");

  it("imports the shared key builder", () => {
    expect(src).toMatch(/import \{ invoiceReceiptIdempotencyKey \} from "\.\.\/_shared\/payment-receipt\.ts";/);
  });

  it("keys the send on the payment the caller names, and refuses a malformed one", () => {
    const block = invoiceMode();
    expect(block).toContain("invoiceReceiptIdempotencyKey(invoice.id, amountCents, payload.receipt_key)");
    expect(block).toMatch(/if \(!idempotencyKey\) return jsonResponse\(\{ error: "receipt_key must be a UUID" \}, 400\);/);
    expect(block).toMatch(/idempotencyKey,\n/);
  });

  it("no longer builds the per-amount key inline", () => {
    expect(src).not.toContain("`receipt:${invoice.id}:${amountCents}`");
  });

  it("leaves charge mode keyed on the charge", () => {
    expect(between(src, "async function receiptForCharge(", "async function receiptForInvoice(")).toContain(
      "receipt:charge:",
    );
  });
});
