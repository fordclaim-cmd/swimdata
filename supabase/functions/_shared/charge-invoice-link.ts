/**
 * WHICH INVOICE A STRIPE CHARGE PAID, ACCORDING TO THIS TENANT'S PAYMENTS LEDGER.
 *
 * IP-17. Stripe's 2025-03-31.basil release removed `invoice` from Charge and
 * PaymentIntent, and manage-invoices is pinned to 2025-08-27.basil. The
 * transaction page asked Stripe to expand the removed field, so Stripe refused
 * and every charge read "Payment not found". The list of charges and
 * refund_charge's fallback read the same field and always found nothing.
 * refund_charge no longer looks: a row with no invoice_id is unlinked on purpose.
 *
 * The payments ledger is the better answer anyway: its invoice_id is the CRM
 * invoice the money was credited to, which is the one the office can open,
 * where Charge.invoice was only ever a Stripe in_ id. manage-invoices reads the
 * rows for a charge (or, for older rows, its payment intent) and asks this
 * which invoice they name.
 *
 * No imports, so the Deno function and src/test/edge-money/charge-invoice-link.test.ts
 * load the same file.
 */

export interface ChargeLedgerRow {
  invoice_id: string | null;
}

export interface ChargeInvoiceLink {
  /** False when the ledger has no row for the charge, so the caller may look elsewhere. */
  decided: boolean;
  /** The CRM invoice the charge paid, or null when the ledger names no single one. */
  invoiceId: string | null;
}

/**
 * With no rows the ledger does not know the charge, and the caller can ask
 * Stripe. With rows, the charge is linked only when they name exactly one
 * invoice. A payment held off an invoice has invoice_id null on purpose, and a
 * batch payment across several invoices belongs to no single one, so both are
 * decided with no link rather than sent on to Stripe to guess.
 */
export function ledgerInvoiceForCharge(rows: ReadonlyArray<ChargeLedgerRow>): ChargeInvoiceLink {
  if (rows.length === 0) return { decided: false, invoiceId: null };
  const ids = new Set<string>();
  for (const row of rows) {
    if (typeof row.invoice_id === "string" && row.invoice_id) ids.add(row.invoice_id);
  }
  return { decided: true, invoiceId: ids.size === 1 ? [...ids][0] : null };
}
