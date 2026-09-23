import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { batchAllocationMetadata, parseBatchAllocations } from "../../../supabase/functions/_shared/batch-allocations";

/**
 * A COLLECT PAYMENT BATCH'S ALLOCATION LIST, WRITTEN AND READ BY ONE MODULE.
 *
 * manage-invoices writes the list on a payment link's Checkout Session and, for
 * IP-11, on its PaymentIntent too. stripe-webhook credits the session by it and
 * auto_charge's in-flight scan reads it off the intent to know which invoices a
 * link payment still clearing is paying. Each used to be free to parse it its
 * own way.
 */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("batchAllocationMetadata and parseBatchAllocations", () => {
  it("round-trip the invoices and cents", () => {
    const allocations = [
      { invoiceId: id(1), cents: 14_000 },
      { invoiceId: id(2), cents: 6_050 },
    ];
    const md = batchAllocationMetadata(allocations);
    expect(md).toEqual({ alloc_count: "1", alloc_0: `${id(1)}:14000,${id(2)}:6050` });
    expect(parseBatchAllocations(md)).toEqual(allocations);
  });

  it("chunk a long list under Stripe's 500-character value cap and lose nothing", () => {
    const allocations = Array.from({ length: 100 }, (_, i) => ({ invoiceId: id(i + 1), cents: 100 + i }));
    const md = batchAllocationMetadata(allocations);
    const count = Number(md.alloc_count);
    expect(count).toBeGreaterThan(1);
    for (let i = 0; i < count; i++) expect(md[`alloc_${i}`].length).toBeLessThanOrEqual(500);
    // Stripe allows 50 keys; the webhook's other keys still fit beside these.
    expect(Object.keys(md).length).toBeLessThanOrEqual(40);
    expect(parseBatchAllocations(md)).toEqual(allocations);
  });

  it("parse nothing from metadata without a list, and drop malformed entries", () => {
    expect(parseBatchAllocations(null)).toEqual([]);
    expect(parseBatchAllocations(undefined)).toEqual([]);
    expect(parseBatchAllocations({ type: "invoice_payment_batch", customer_id: "cust-1" })).toEqual([]);
    expect(
      parseBatchAllocations({ alloc_count: "2", alloc_0: `${id(1)}:500,:300,${id(2)}:abc,${id(3)}:0`, alloc_1: `${id(4)}:-5,${id(5)}:700` }),
    ).toEqual([
      { invoiceId: id(1), cents: 500 },
      { invoiceId: id(5), cents: 700 },
    ]);
  });
});

describe("one parser for everything that reads the list", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const ROOT = path.resolve(HERE, "..", "..", "..");
  const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

  it("stripe-webhook imports it and keeps no copy of its own", () => {
    const webhook = read("supabase/functions/stripe-webhook/index.ts");
    expect(webhook).toContain('import { parseBatchAllocations } from "../_shared/batch-allocations.ts";');
    expect(webhook).not.toMatch(/function parseBatchAllocations\(/);
  });

  it("manage-invoices builds the list with it and chunks nothing by hand", () => {
    const manage = read("supabase/functions/manage-invoices/index.ts");
    expect(manage).toContain('import { batchAllocationMetadata } from "../_shared/batch-allocations.ts";');
    expect(manage).not.toContain("allocChunks");
  });
});
