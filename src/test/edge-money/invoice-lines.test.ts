import { describe, expect, it } from "vitest";
import { checkInvoiceLines } from "../../../supabase/functions/_shared/invoice-lines";
import { invoiceAmountDueCents } from "@/lib/job-invoice-money";

/**
 * THE LINES AN INVOICE IS SAVED WITH, CHECKED BEFORE ANYTHING IS WRITTEN (IP-15).
 *
 * manage-invoices create summed quantity * unit_amount from whatever it was
 * sent, inserted the invoice, then inserted the lines without reading the
 * result. update deleted the old lines, inserted the new ones and wrote the
 * total, none of it checked. The database refuses a quantity of 0 or less and a
 * total below zero, so a line it refused left an invoice carrying a total with
 * no lines under it, and the office was told it saved.
 *
 * checkInvoiceLines is the one place the wire lines are judged now. It runs
 * before any Stripe call or database write, and the total it returns is the
 * amount_due both actions write.
 */

const line = (description: unknown, quantity: unknown, unit_amount: unknown) => ({ description, quantity, unit_amount });

describe("checkInvoiceLines refuses what the database would refuse, before anything is written", () => {
  it("refuses a missing, non-array or empty list", () => {
    for (const input of [undefined, null, "lines", { description: "x" }, []]) {
      const check = checkInvoiceLines(input);
      expect(check.ok, JSON.stringify(input)).toBe(false);
    }
  });

  it("refuses a line with no description", () => {
    const check = checkInvoiceLines([line("Service", 1, 10_000), line("   ", 1, 500)]);
    expect(check).toEqual({ ok: false, message: "Line 2: add a description." });
    expect(checkInvoiceLines([line(null, 1, 500)]).ok).toBe(false);
    expect(checkInvoiceLines([null]).ok).toBe(false);
  });

  it("refuses a quantity that is not a number above zero", () => {
    for (const quantity of [0, -2, Number.NaN, Number.POSITIVE_INFINITY, "3", null]) {
      const check = checkInvoiceLines([line("Service", quantity, 1_000)]);
      expect(check, String(quantity)).toEqual({ ok: false, message: "Line 1: quantity must be more than 0." });
    }
  });

  it("a negative quantity beside larger lines is refused too, not only a negative total", () => {
    // The 46ef9ec guard refused only a total below zero; this one reached the
    // database, which refused the line after the invoice row was written.
    const check = checkInvoiceLines([line("Big job", 1, 50_000), line("Filter", -2, 1_000)]);
    expect(check.ok).toBe(false);
  });

  it("refuses a price that is not whole cents", () => {
    expect(checkInvoiceLines([line("Service", 1, 19.99)])).toEqual({
      ok: false,
      message: "Line 1: the price must be a whole number of cents.",
    });
    expect(checkInvoiceLines([line("Service", 1, "1000")]).ok).toBe(false);
  });

  it("refuses a quantity and price that do not come to whole cents", () => {
    expect(checkInvoiceLines([line("Chlorine", 2.5, 999)])).toEqual({
      ok: false,
      message: "Line 1: quantity times price must come to a whole number of cents.",
    });
    // 2.5 x 1000 is whole cents, so it is not refused on that ground.
    expect(checkInvoiceLines([line("Chlorine", 2.5, 1_000)]).ok).toBe(true);
  });

  it("refuses a total below $0.00", () => {
    expect(checkInvoiceLines([line("Service", 1, 1_000), line("Discount", 1, -8_000)])).toEqual({
      ok: false,
      message: "The invoice total can't be below $0.00.",
    });
  });
});

describe("checkInvoiceLines accepts real invoices and returns what is written", () => {
  it("accepts discount and deposit lines while the total stays at or above zero", () => {
    const check = checkInvoiceLines([
      line("Service", 2, 10_000),
      line("Discount", 1, -1_000),
      line("Tax (7%)", 1, 1_330),
      line("Less: Deposit", 1, -5_000),
    ]);
    expect(check).toEqual({
      ok: true,
      rows: [
        { description: "Service", quantity: 2, unit_amount: 10_000, amount: 20_000 },
        { description: "Discount", quantity: 1, unit_amount: -1_000, amount: -1_000 },
        { description: "Tax (7%)", quantity: 1, unit_amount: 1_330, amount: 1_330 },
        { description: "Less: Deposit", quantity: 1, unit_amount: -5_000, amount: -5_000 },
      ],
      totalCents: 15_330,
    });
  });

  it("a total of exactly zero is allowed", () => {
    const check = checkInvoiceLines([line("Service", 1, 5_000), line("Less: Deposit", 1, -5_000)]);
    expect(check.ok && check.totalCents).toBe(0);
  });

  it("returns only the four written fields, whatever else the caller sent", () => {
    const check = checkInvoiceLines([{ description: "Service", quantity: 1, unit_amount: 100, company_id: "other", amount: 999_999 }]);
    expect(check.ok && check.rows).toEqual([{ description: "Service", quantity: 1, unit_amount: 100, amount: 100 }]);
  });

  it("its total is the amount_due Create Invoice computes for the same form", () => {
    const form = [
      { quantity: 1, unit_amount: 19.99 },
      { quantity: 3, unit_amount: 0.1 },
      { quantity: 1, unit_amount: -5 },
    ];
    // InvoiceCreate sends unit_amount as Math.round(dollars * 100).
    const wire = form.map((l, i) => line(`Line ${i + 1}`, l.quantity, Math.round(l.unit_amount * 100)));
    const check = checkInvoiceLines(wire);
    expect(check.ok && check.totalCents).toBe(invoiceAmountDueCents(form));
  });
});
