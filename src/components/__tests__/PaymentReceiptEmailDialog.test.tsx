/**
 * THE RECEIPT MESSAGE IS WRITTEN WHEN THE DIALOG OPENS (IP-36).
 *
 * The dialog copied its subject and message into state once, when it mounted,
 * and never again. Collect Payment mounts it with the page, before any payment
 * exists, so the message it opened with after "Save & Email Receipt" still said
 * "your payment of $0.00", and that is what the customer was emailed. The text
 * is now rebuilt from the props the dialog opens with. An edit made while it is
 * open is the office's own wording and is kept.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PaymentReceiptEmailDialog from "@/components/PaymentReceiptEmailDialog";

type Props = Parameters<typeof PaymentReceiptEmailDialog>[0];

const base: Props = {
  open: false,
  onOpenChange: () => undefined,
  onSend: async () => undefined,
  customerName: "Jane Homeowner",
  customerEmail: "jane@example.com",
  amountFormatted: "$0.00",
  paymentMethod: "Check",
  invoiceNumber: 0,
  companyName: "Test Pools",
  companyEmail: "ops@test.example",
};

const body = () => document.getElementById("receipt-body") as HTMLTextAreaElement;
const subject = () => document.getElementById("receipt-subject") as HTMLInputElement;

describe("PaymentReceiptEmailDialog", () => {
  it("states the amount it was opened with, not the one it was mounted with", async () => {
    const { rerender } = render(<PaymentReceiptEmailDialog {...base} />);
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(<PaymentReceiptEmailDialog {...base} open amountFormatted="$100.00" />);
    await screen.findByRole("dialog");
    expect(body().value).toContain("$100.00");
    expect(body().value).not.toContain("$0.00");
  });

  it("keeps what the office typed while the dialog stays open", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PaymentReceiptEmailDialog {...base} open amountFormatted="$100.00" />);
    await screen.findByRole("dialog");

    await user.clear(body());
    await user.type(body(), "Thanks for the check.");
    rerender(<PaymentReceiptEmailDialog {...base} open amountFormatted="$100.00" />);
    expect(body().value).toBe("Thanks for the check.");
  });

  it("writes the message again when it is closed and reopened for another payment", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<PaymentReceiptEmailDialog {...base} open amountFormatted="$100.00" />);
    await screen.findByRole("dialog");
    await user.clear(subject());
    await user.type(subject(), "Edited subject");
    await user.clear(body());
    await user.type(body(), "Edited body");

    rerender(<PaymentReceiptEmailDialog {...base} open={false} amountFormatted="$100.00" />);
    rerender(<PaymentReceiptEmailDialog {...base} open amountFormatted="$25.00" />);
    await screen.findByRole("dialog");
    expect(body().value).toContain("$25.00");
    expect(body().value).not.toContain("Edited body");
    expect(subject().value).toContain("Receipt for payment from Test Pools");
  });
});
