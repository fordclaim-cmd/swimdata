/**
 * "View as Client" on a quote must show the customer the same money the
 * portal and quotes.amount_total do. An "[OPTIONAL] " line is listed as an
 * add-on but is not in amount_total, so it cannot be in the preview's
 * subtotal, total or deposit either (QT-24). The preview used to add every
 * line, so a $40 optional light turned a $206.70 quote into $249.10 and
 * raised the deposit with it.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

vi.mock("@/components/DocumentCompanyHeader", () => ({ DocumentCompanyHeader: () => null }));

import { ClientPreviewDialog } from "@/components/ClientPreviewDialog";

const QUOTE = {
  id: "q-123456789",
  subject: "Pump work",
  customers: { name: "Jane Homeowner" },
  line_items: [
    { description: "Pump: rebuild", quantity: 1, unit_amount: 20000, amount: 20000 },
    { description: "[OPTIONAL] Light: LED", quantity: 1, unit_amount: 4000, amount: 4000 },
  ],
  discount_amount: 500,
  tax_rate: 6,
  deposit_mode: "deposit",
  deposit_type: "percent",
  deposit_value: 50,
};

/** The value printed next to a totals-footer label (the footer comes after the column headings). */
function footerValue(label: string) {
  const row = screen.getAllByText(label).pop()?.parentElement as HTMLElement;
  return within(row).getAllByText(/\$/).pop()?.textContent;
}

describe("ClientPreviewDialog — quote totals", () => {
  it("lists an optional add-on but leaves it out of the subtotal, total and deposit", () => {
    render(<ClientPreviewDialog open onOpenChange={() => undefined} type="quote" data={QUOTE} />);

    expect(screen.getByText("Light")).toBeTruthy();
    expect(screen.getByText("(Optional)")).toBeTruthy();

    expect(footerValue("Subtotal")).toBe("$200.00");
    // $200.00 - $5.00 discount = $195.00, plus 6% tax ($11.70).
    expect(footerValue("Total")).toBe("$206.70");
    expect(footerValue("Required Deposit")).toBe("$103.35");
  });
});
