/**
 * WHETHER A QUOTE'S TOTALS MAY BE SAVED.
 *
 * QT-15. A discount can take a quote to $0, never below. The new-quote form and
 * the quote page's line editor took any discount, so a $50 discount on a $20
 * job saved amount_total -3000, and a negative tax rate typed into the tax box
 * could push a total lower still. Such a quote could be sent, and converted, as
 * one that owes the customer money. Nothing in the database bounds
 * amount_total or discount_amount, so both editors (the only writers of those
 * columns) ask this before they write anything.
 *
 * The subtotal is the one the editors show: the lines that aren't optional.
 * No imports, so it stays a pure rule.
 */
export function quoteTotalProblem(
  subtotalCents: number,
  discountCents: number,
  totalCents: number,
): { title: string; description: string } | null {
  if (discountCents > subtotalCents) {
    return {
      title: "Discount exceeds subtotal",
      description: "The discount can't be more than the subtotal of the lines that aren't optional.",
    };
  }
  if (totalCents < 0) {
    return {
      title: "Total below $0.00",
      description: "Check the tax rate: a quote can't total less than nothing.",
    };
  }
  return null;
}
