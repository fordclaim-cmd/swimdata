/**
 * What to tell the office after manage-invoices finalize (IP-24).
 *
 * finalize on a draft with no Stripe invoice only records that the invoice went
 * out; nobody is emailed or texted. On a draft that already has a Stripe invoice
 * it finalizes that invoice and Stripe emails the customer its hosted invoice.
 * Such a draft exists when a sending create saved the row and its finalize call
 * then failed. Saying "No email or text was sent" there leads the office to
 * contact the customer a second time.
 *
 * manage-invoices answers `emailed`. A deployment older than that field answers
 * without it, so the row's stripe_invoice_id stands in for it.
 */

export type FinalizeToast = { title: string; description: string };

export function finalizeOutcomeToast(
  data: { emailed?: unknown; [key: string]: unknown } | null | undefined,
  stripeInvoiceId: string | null | undefined,
  // The invoice page points at its own Send button instead of "open the invoice".
  noSendDescription = "No email or text was sent. Open the invoice to email or text it to the customer.",
): FinalizeToast {
  const emailed = typeof data?.emailed === "boolean" ? data.emailed : !!stripeInvoiceId;
  return emailed
    ? { title: "Invoice sent", description: "Stripe emailed the invoice to the customer." }
    : { title: "Marked as sent", description: noSendDescription };
}

/** The draft action's label: it sends through Stripe only when a Stripe invoice exists. */
export function finalizeActionLabel(stripeInvoiceId: string | null | undefined): "Send via Stripe" | "Mark as Sent" {
  return stripeInvoiceId ? "Send via Stripe" : "Mark as Sent";
}
