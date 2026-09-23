import { describe, expect, it } from "vitest";
import { lineAmountProblem, wholeCentLineAmount } from "../../../supabase/functions/_shared/line-amount";

/**
 * A QUOTE LINE MAY TAKE A FRACTIONAL QUANTITY, BUT ONLY ONE INVOICING ACCEPTS.
 *
 * QT-30. The quote forms parsed quantity with parseInt, so 1.5 hours of labour
 * was saved as 1. Quantities are numeric in the database, so decimals are now
 * kept, but a quote line is invoiced later with its stored quantity unchanged,
 * and manage-invoices (supabase/functions/_shared/invoice-lines.ts,
 * checkInvoiceLines) refuses a line unless Number.isSafeInteger(quantity *
 * unit_amount), with no tolerance. So the quote refuses exactly what the
 * invoice would: nothing a quote accepts can be refused at invoicing.
 *
 * MERGE NOTE: invoice-lines.ts is not on this branch. When this lane merges
 * with main, add a parity case here that runs CASES through checkInvoiceLines
 * and requires the same accept or refuse verdict for every row.
 */

// [quantity, unit cents, expected cents or null]
const CASES: Array<[number, number, number | null]> = [
  [1, 15000, 15000],
  [1.5, 1000, 1500],
  [0.7, 1000, 700],
  [2.5, 4000, 10000],
  [0.5, 2000, 1000],
  // A half of an odd cent cannot be billed.
  [1.5, 1033, null],
  // Float noise the invoice rule refuses, so the quote refuses it too.
  [1.1, 100, null],
  [2.3, 100, null],
  // The same quantities at other prices come out exact and are accepted.
  [1.1, 10000, 11000],
  [2.3, 1000, 2300],
  [0, 100, null],
  [-1, 100, null],
  [Number.NaN, 100, null],
  [Number.POSITIVE_INFINITY, 100, null],
  [1, 10.5, null],
];

describe("wholeCentLineAmount (QT-30)", () => {
  it.each(CASES)("%s x %s cents -> %s", (quantity, unit, expected) => {
    expect(wholeCentLineAmount(quantity, unit)).toBe(expected);
  });

  it("accepts exactly when the invoice predicate does", () => {
    for (const [quantity, unit] of CASES) {
      const invoiceAccepts =
        Number.isFinite(quantity) && quantity > 0 && Number.isSafeInteger(unit) && Number.isSafeInteger(quantity * unit);
      expect(wholeCentLineAmount(quantity, unit) !== null).toBe(invoiceAccepts);
    }
  });

  it("says why in the invoice's own words", () => {
    expect(lineAmountProblem(1)).toBe("Line 1: quantity times price must come to a whole number of cents.");
  });
});
