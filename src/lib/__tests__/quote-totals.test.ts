import { describe, it, expect } from "vitest";
import { quoteTotalProblem } from "@/lib/quote-totals";

/**
 * QT-15. The quote editors took any discount, so a $50 discount on a $20 job
 * saved amount_total -3000, a quote that owes the customer money. A negative
 * tax rate typed into the tax box could push the total below zero as well.
 */
describe("quoteTotalProblem", () => {
  it("allows a discount equal to the subtotal: a $0.00 quote is fine", () => {
    expect(quoteTotalProblem(2000, 2000, 0)).toBeNull();
    expect(quoteTotalProblem(2000, 0, 2000)).toBeNull();
    expect(quoteTotalProblem(0, 0, 0)).toBeNull();
  });

  it("refuses a discount above the subtotal", () => {
    expect(quoteTotalProblem(2000, 5000, -3000)).toEqual({
      title: "Discount exceeds subtotal",
      description: "The discount can't be more than the subtotal of the lines that aren't optional.",
    });
  });

  it("refuses a total below zero from a negative tax rate", () => {
    // $20 at -150% tax: 2000 + round(2000 * -150 / 100) = -1000.
    expect(quoteTotalProblem(2000, 0, -1000)).toEqual({
      title: "Total below $0.00",
      description: "Check the tax rate: a quote can't total less than nothing.",
    });
  });
});
