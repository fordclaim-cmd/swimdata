/**
 * What the invoice page tells the office after Charge Card or Charge ACH.
 *
 * IP-11. manage-invoices auto_charge answers HTTP 200 with `success:
 * paymentIntent.status === "succeeded"`, and credits the invoice only then. A
 * saved bank account's off-session debit answers "processing": the normal ACH
 * path, credited by stripe-webhook days later, and it can still fail. The page
 * treated every 200 as money collected, toasted "Payment collected
 * successfully!" and logged a completed payment while the invoice stayed
 * unpaid. Kept out of the page so the three outcomes are tested directly:
 * src/lib/__tests__/auto-charge-outcome.test.ts.
 */

export type AutoChargeOutcome = {
  kind: "collected" | "submitted" | "not_collected";
  title: string;
  description?: string;
};

export function autoChargeOutcome(
  data: { success?: unknown; status?: unknown; already_recorded?: unknown } | null | undefined,
  opts: { isCard: boolean },
): AutoChargeOutcome {
  // already_recorded means the webhook credited this same charge first, which
  // is still money collected.
  if (data?.success === true) return { kind: "collected", title: "Payment collected successfully!" };

  const status = typeof data?.status === "string" && data.status ? data.status : null;
  if (status === "processing") {
    return {
      kind: "submitted",
      title: opts.isCard ? "Payment submitted" : "Bank payment submitted",
      description:
        "Nothing has cleared yet, so don't charge again. The invoice updates when it clears, usually within a few business days.",
    };
  }
  return {
    kind: "not_collected",
    title: "Payment not collected",
    description:
      `The charge did not go through (${status ?? "no status"}). The invoice is unchanged.` +
      (status === "requires_action" ? " The customer's bank wants them to confirm it." : ""),
  };
}
