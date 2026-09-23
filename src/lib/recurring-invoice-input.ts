/**
 * What the recurring invoice form (src/pages/Invoices.tsx) may save, tested in
 * src/lib/__tests__/recurring-invoice-input.test.ts.
 *
 * IP-34. The form saved whatever was typed, and the <Input min/max> hints are
 * not enforced outside a <form>. generate-recurring-invoices bills a setup only
 * on the day its day_of_month equals today's UTC day, and skips an amount of
 * zero or less. So day 0 or 32 never billed, 29 to 31 skipped the short months,
 * a blank day was saved as null, and a negative amount was saved and never
 * billed. Days stop at 28 so every month has the day.
 */

export type RecurringInvoiceInput =
  | { ok: true; amountCents: number; dayOfMonth: number }
  | { ok: false; message: string };

export function parseRecurringInvoiceInput(amountText: string, dayText: string): RecurringInvoiceInput {
  const amountTrimmed = amountText.trim();
  const amount = Number(amountTrimmed);
  const amountCents = Math.round(amount * 100);
  if (amountTrimmed === "" || !Number.isFinite(amount) || amountCents <= 0) {
    return { ok: false, message: "Amount must be more than $0.00" };
  }

  const dayTrimmed = dayText.trim();
  const day = Number(dayTrimmed);
  if (dayTrimmed === "" || !Number.isInteger(day) || day < 1 || day > 28) {
    return { ok: false, message: "Day of month must be a whole number from 1 to 28, so every month has it" };
  }

  return { ok: true, amountCents, dayOfMonth: day };
}
