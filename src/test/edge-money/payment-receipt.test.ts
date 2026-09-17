import { describe, expect, it } from "vitest";
import { invoiceReceiptIdempotencyKey } from "../../../supabase/functions/_shared/payment-receipt";

/**
 * IP-36. An invoice-mode receipt was keyed `receipt:<invoice>:<amount>`, and
 * that key reaches Resend as its Idempotency-Key, which Resend holds for 24
 * hours. A second instalment of the same amount on the same invoice inside that
 * window reused the key, so its receipt was deduplicated away or refused and
 * never delivered. Collect Payment now names each payment it records with a
 * UUID, and the key carries it. A caller that names none keeps today's key.
 */

const A = "5f0c4a8e-2b1d-4c3e-9a7f-0d1e2f3a4b5c";
const B = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";

describe("invoiceReceiptIdempotencyKey", () => {
  it("keeps today's key when the caller names no payment", () => {
    expect(invoiceReceiptIdempotencyKey("inv-1", 5000, undefined)).toBe("receipt:inv-1:5000");
    expect(invoiceReceiptIdempotencyKey("inv-1", 5000, null)).toBe("receipt:inv-1:5000");
  });

  it("gives two payments of the same amount on one invoice different keys", () => {
    const first = invoiceReceiptIdempotencyKey("inv-1", 5000, A);
    const second = invoiceReceiptIdempotencyKey("inv-1", 5000, B);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first).not.toBe(second);
    expect(first).not.toBe("receipt:inv-1:5000");
  });

  it("gives the same payment the same key, so a second press is still one send", () => {
    expect(invoiceReceiptIdempotencyKey("inv-1", 5000, A)).toBe(`receipt:inv-1:5000:${A}`);
    expect(invoiceReceiptIdempotencyKey("inv-1", 5000, A)).toBe(invoiceReceiptIdempotencyKey("inv-1", 5000, A));
  });

  it("lowercases an uppercase UUID", () => {
    expect(invoiceReceiptIdempotencyKey("inv-1", 5000, A.toUpperCase())).toBe(`receipt:inv-1:5000:${A}`);
  });

  it("refuses anything that is not a UUID", () => {
    for (const bad of ["abc", 42, "", `${A}x`, ` ${A}`, {}, true]) {
      expect(invoiceReceiptIdempotencyKey("inv-1", 5000, bad)).toBeNull();
    }
  });
});
