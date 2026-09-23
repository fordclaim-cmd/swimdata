/**
 * How Create Invoice emails a NEW invoice (IP-27).
 *
 * "Save and Send as Email" and "Review and Send" on a new invoice made a
 * sending create (draft_only: false), which creates the Stripe customer and
 * invoice first. For a company whose Stripe account cannot take charges yet
 * (most tenants), manage-invoices refused that before anything was saved, so
 * the office could not send a new invoice at all. The edit screen and the
 * invoice page send through send_portal_email, which needs no Stripe account.
 *
 *   - "stripe_invoice": the old path, a sending create then finalize, which
 *     emails Stripe's hosted invoice. Kept for a company that can take charges,
 *     and while the company has not loaded (the server still refuses a company
 *     that cannot).
 *   - "portal_email": save a draft, which makes the form that invoice's edit
 *     screen (IP-23), then the edit screen's own email dialog and
 *     send_portal_email.
 *
 * OPEN PRODUCT QUESTION, for the owner: whether a company that can take charges
 * should also move to the branded portal email every other screen uses (its own
 * subject and message) instead of Stripe's hosted-invoice email. That changes
 * what those companies' customers receive, so it is not decided here; two
 * connected-tenant e2e tests pin the Stripe path.
 *
 * The flags come from useCompany, which can be up to five minutes stale. A stale
 * "ready" gets the server's refusal as before; a stale "not ready" sends the
 * portal email, which works either way.
 */

export type NewInvoiceSendRoute = "stripe_invoice" | "portal_email";

export function newInvoiceSendRoute(
  company: { stripe_connect_account_id: string | null; connect_charges_enabled: boolean } | null | undefined,
): NewInvoiceSendRoute {
  if (!company) return "stripe_invoice";
  return company.stripe_connect_account_id && company.connect_charges_enabled === true ? "stripe_invoice" : "portal_email";
}
