/**
 * THE LINE ITEMS AN INVOICE IS SAVED WITH, JUDGED BEFORE ANYTHING IS WRITTEN.
 *
 * IP-15. manage-invoices create summed quantity * unit_amount straight from the
 * request, inserted the invoice, and then inserted its lines without reading
 * the result. update deleted the old lines, inserted the new ones and wrote the
 * total, and checked none of the three. The database refuses a quantity of 0 or
 * less, a price that is not whole cents and a total below zero, so a line it
 * refused left an invoice carrying a total with no lines under it, and the
 * office was told the save worked. Create Invoice clamps the quantity it sends,
 * but the function is the boundary and must not rely on that.
 *
 * So both actions ask this first, before any Stripe call or database write, and
 * write the rows and total it returns. What it refuses is what the database
 * would refuse, said in words the office can act on.
 *
 * Quantities may be fractional (the column is numeric) as long as each line
 * comes to whole cents. Negative prices are allowed: Discount and Less: Deposit
 * are lines. Only the total has to stay at or above zero.
 *
 * No imports, like invoice-payable.ts, so src/test/edge-money/invoice-lines.test.ts
 * can test it directly.
 */

export interface InvoiceLineRow {
  description: string;
  quantity: number;
  /** Integer cents; negative for a credit line. */
  unit_amount: number;
  /** quantity * unit_amount, integer cents. */
  amount: number;
}

export type InvoiceLinesCheck =
  | { ok: true; rows: InvoiceLineRow[]; totalCents: number }
  | { ok: false; message: string };

export function checkInvoiceLines(input: unknown): InvoiceLinesCheck {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, message: "Add at least one line item." };
  }

  const rows: InvoiceLineRow[] = [];
  let totalCents = 0;
  for (let i = 0; i < input.length; i++) {
    const n = i + 1;
    const raw = input[i];
    const li = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;

    if (typeof li.description !== "string" || !li.description.trim()) {
      return { ok: false, message: `Line ${n}: add a description.` };
    }
    // A string "3" is refused rather than coerced: the office screen sends
    // numbers, so anything else did not come from it.
    const quantity = li.quantity;
    if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0) {
      return { ok: false, message: `Line ${n}: quantity must be more than 0.` };
    }
    const unitAmount = li.unit_amount;
    if (typeof unitAmount !== "number" || !Number.isSafeInteger(unitAmount)) {
      return { ok: false, message: `Line ${n}: the price must be a whole number of cents.` };
    }
    const amount = quantity * unitAmount;
    if (!Number.isSafeInteger(amount)) {
      return { ok: false, message: `Line ${n}: quantity times price must come to a whole number of cents.` };
    }

    // Only the four written fields. company_id and invoice_id are the
    // caller's to add, never the request's.
    rows.push({ description: li.description, quantity, unit_amount: unitAmount, amount });
    totalCents += amount;
  }

  if (!Number.isSafeInteger(totalCents) || totalCents < 0) {
    return { ok: false, message: "The invoice total can't be below $0.00." };
  }
  return { ok: true, rows, totalCents };
}
