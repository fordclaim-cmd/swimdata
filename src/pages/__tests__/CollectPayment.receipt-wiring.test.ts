import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * COLLECT PAYMENT NAMES THE PAYMENT ITS RECEIPT IS FOR (IP-36).
 *
 * send-payment-receipt keys an invoice-mode send on the invoice, the amount and
 * the receipt_key the caller sends, and falls back to the old per-amount key
 * when none arrives. So the server half passes its own tests with no client at
 * all: this is the check that fails if Collect Payment stops minting a key for
 * each payment it records, or stops sending the amount it recorded.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const FILE = "src/pages/CollectPayment.tsx";
const src = readFileSync(path.join(ROOT, FILE), "utf8").replace(/\r\n/g, "\n");

function between(start: string, end: string, from = 0): string {
  const at = src.indexOf(start, from);
  if (at < 0) throw new Error(`${FILE}: anchor not found: ${start}`);
  const to = src.indexOf(end, at + start.length);
  if (to < 0) throw new Error(`${FILE}: end anchor not found after ${start}: ${end}`);
  return src.slice(at, to);
}

describe("CollectPayment receipt wiring (IP-36)", () => {
  it("mints a key for the payment it just recorded before opening the receipt", () => {
    const charge = between("const handleCharge = async", "const handleSendReceipt = async");
    const opening = charge.slice(charge.indexOf("if (emailReceipt"), charge.indexOf("setReceiptOpen(true)"));
    expect(opening).toContain("setReceipt({ amountCents: settledCents, key: crypto.randomUUID() })");
  });

  it("sends the recorded amount and that key to send-payment-receipt", () => {
    const send = between("const handleSendReceipt = async", "const SortHeader");
    const invoke = send.slice(send.indexOf('invoke("send-payment-receipt"'));
    expect(invoke).toContain("receipt_key: receipt.key");
    expect(invoke).toContain("amount_cents: receipt.amountCents");
    expect(invoke).toContain("invoice_id: id");
  });

  it("keeps no amount-only receipt state", () => {
    expect(src).not.toContain("receiptAmountCents");
  });
});
