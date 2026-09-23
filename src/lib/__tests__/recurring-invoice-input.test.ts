import { describe, expect, it } from "vitest";
import { parseRecurringInvoiceInput } from "@/lib/recurring-invoice-input";

/**
 * WHAT THE RECURRING INVOICE FORM MAY SAVE (IP-34).
 *
 * The form saved whatever was typed: -50 became -5000 cents, a blank day was
 * saved as null, and day 0, 31 or 1.5 went straight in. The generator bills
 * only on an exact day-of-month match and skips amounts of zero or less, so
 * those setups never billed anyone, or skipped the short months.
 */
describe("parseRecurringInvoiceInput", () => {
  it.each(["-50", "0", "0.004", "", "  ", "abc"])("refuses the amount %j", (amount) => {
    const r = parseRecurringInvoiceInput(amount, "1");
    expect(r.ok).toBe(false);
  });

  it.each(["0", "29", "31", "", "1.5", "-1", "abc"])("refuses the day %j", (day) => {
    const r = parseRecurringInvoiceInput("150", day);
    expect(r.ok).toBe(false);
  });

  it("names what is wrong", () => {
    const amount = parseRecurringInvoiceInput("-50", "1");
    const day = parseRecurringInvoiceInput("150", "0");
    expect(amount.ok === false && amount.message).toMatch(/Amount/);
    expect(day.ok === false && day.message).toMatch(/1 to 28/);
  });

  it("accepts a real amount and a day every month has, in cents", () => {
    expect(parseRecurringInvoiceInput("150", "1")).toEqual({ ok: true, amountCents: 15000, dayOfMonth: 1 });
    expect(parseRecurringInvoiceInput(" 49.99 ", "28")).toEqual({ ok: true, amountCents: 4999, dayOfMonth: 28 });
    expect(parseRecurringInvoiceInput("0.01", "15")).toEqual({ ok: true, amountCents: 1, dayOfMonth: 15 });
  });
});
