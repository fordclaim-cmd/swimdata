import { describe, it, expect } from "vitest";
import {
  toCents,
  toDollars,
  formatCents,
  toNumber,
  computeDocumentTotals,
  resolveDepositCents,
} from "@/lib/money";

describe("money", () => {
  it("parses dollar strings into integer cents", () => {
    expect(toCents("$1,999.99")).toBe(199999);
    expect(toCents(10.005)).toBe(1001);
    expect(toCents("")).toBe(0);
    expect(toCents("abc")).toBe(0);
    expect(toCents(null)).toBe(0);
  });

  it("round-trips cents to dollars and formats USD", () => {
    expect(toDollars(199900)).toBe(1999);
    expect(formatCents(199900)).toBe("$1,999.00");
    expect(formatCents(null)).toBe("$0.00");
  });

  it("parses non-money numbers with a fallback", () => {
    expect(toNumber("3")).toBe(3);
    expect(toNumber("", 1)).toBe(1);
    expect(toNumber("nope", 5)).toBe(5);
  });

  it("applies discount before tax and deposit after", () => {
    const t = computeDocumentTotals({
      subtotalCents: 100_00,
      discountCents: 20_00,
      taxRate: 7,
      depositCents: 10_00,
    });
    expect(t.taxableCents).toBe(80_00);
    expect(t.taxCents).toBe(560);
    expect(t.totalCents).toBe(85_60);
    expect(t.balanceDueCents).toBe(75_60);
  });

  it("never lets a discount exceed the subtotal or a balance go negative", () => {
    const t = computeDocumentTotals({ subtotalCents: 50_00, discountCents: 900_00, depositCents: 900_00 });
    expect(t.discountCents).toBe(50_00);
    expect(t.totalCents).toBe(0);
    expect(t.balanceDueCents).toBe(0);
  });

  it("resolves percent and flat deposits, capped at the total", () => {
    expect(resolveDepositCents(200_00, "deposit", "percent", 25)).toBe(50_00);
    expect(resolveDepositCents(200_00, "deposit", "flat", 30)).toBe(30_00);
    expect(resolveDepositCents(200_00, "deposit", "flat", 5000)).toBe(200_00);
    expect(resolveDepositCents(200_00, "full", "percent", 25)).toBe(0);
    expect(resolveDepositCents(200_00, "deposit", "percent", 0)).toBe(0);
  });
});
