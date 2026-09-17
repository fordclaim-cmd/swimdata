/**
 * WHAT EMAILING AN INVOICE MAY DO TO IT, AND TO ITS STRIPE TWIN.
 *
 * IP-13. send_portal_email finalized the Stripe twin first, then minted the
 * portal token, then wrote status 'sent' with no condition, and only then sent
 * the email. Email is offered for every status, so:
 *
 *   - emailing a part-paid, paid, written-off or voided invoice put it back to
 *     sent (production has a part-paid invoice reading sent two seconds before
 *     its invoice-portal-link email);
 *   - a failed send left the invoice marked sent anyway;
 *   - a failure after the finalize (no customer email, no token) left a local
 *     draft with an OPEN Stripe twin. process-automations mails that twin's
 *     hosted_invoice_url as the reminder pay link, so the customer could be
 *     billed the twin's stale total for an invoice the office then edited.
 *
 * Two decisions live here now:
 *
 *   - invoiceSendDecision: whether this invoice may be emailed at all, and
 *     whether the email moves it off draft. Only a draft is marked sent. An open
 *     or paid invoice is re-sent as it stands. Void, written off, refunded and
 *     anything unknown are refused, because the portal link would offer nothing
 *     to pay.
 *   - stripeTwinFinalizeDecision: whether the twin may be finalized AFTER the
 *     email is out and the invoice here is sent. Only when nothing has been paid
 *     and the totals agree, so no hosted Stripe page ever bills a different
 *     amount from the invoice.
 *
 * It imports only invoice-payable.ts, which has no imports, like
 * portal-payment-credit.ts, so src/test/edge-money/invoice-send.test.ts can
 * test it directly.
 */

import { portalInvoiceStanding } from "./invoice-payable.ts";

export type InvoiceSendDecision =
  | { kind: "send"; markSent: boolean }
  | { kind: "refuse"; code: "void" | "closed"; message: string };

export function invoiceSendDecision(inv: {
  status: string | null;
  amount_due: number | null;
  amount_paid: number | null;
}): InvoiceSendDecision {
  if (inv.status === "draft") return { kind: "send", markSent: true };
  const standing = portalInvoiceStanding(inv);
  if (standing.kind === "payable" || standing.kind === "paid") {
    // A paid invoice may be re-sent as a copy. Its status is never touched.
    return { kind: "send", markSent: false };
  }
  if (standing.kind === "void") {
    return { kind: "refuse", code: "void", message: "This invoice is void, so there is nothing to send." };
  }
  return {
    kind: "refuse",
    code: "closed",
    message: "This invoice is written off or refunded, so its payment link would offer nothing to pay.",
  };
}

/** The same whole number of cents on both sides. A missing figure never agrees. */
export function stripeTwinTotalsAgree(
  twinAmountDue: number | null | undefined,
  localAmountDue: number | null | undefined,
): boolean {
  if (typeof twinAmountDue !== "number" || typeof localAmountDue !== "number") return false;
  if (!Number.isFinite(twinAmountDue) || !Number.isFinite(localAmountDue)) return false;
  return Math.round(twinAmountDue) === Math.round(localAmountDue);
}

export type StripeTwinFinalizeReason = "ok" | "not_draft" | "not_sent" | "has_payments" | "totals_differ";

export function stripeTwinFinalizeDecision(args: {
  twinStatus: string | null | undefined;
  twinAmountDue: number | null | undefined;
  /** The invoice's status after this call's own mark. */
  localStatus: string | null | undefined;
  localAmountDue: number | null | undefined;
  localAmountPaid: number | null | undefined;
}): { finalize: boolean; reason: StripeTwinFinalizeReason } {
  if (args.twinStatus !== "draft") return { finalize: false, reason: "not_draft" };
  // Still a draft here means the mark did not land. A finalized twin under a
  // local draft is the split this module exists to prevent.
  if (args.localStatus !== "sent") return { finalize: false, reason: "not_sent" };
  if (Math.round(Number(args.localAmountPaid) || 0) !== 0) return { finalize: false, reason: "has_payments" };
  if (!stripeTwinTotalsAgree(args.twinAmountDue, args.localAmountDue)) {
    return { finalize: false, reason: "totals_differ" };
  }
  return { finalize: true, reason: "ok" };
}
