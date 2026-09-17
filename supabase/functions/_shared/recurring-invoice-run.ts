/**
 * THE MONTHLY RECURRING-INVOICE RUN: IS A CONFIG DUE, AND MAY A FAILED RUN GIVE ITS MONTH BACK.
 *
 * XC-04. generate-recurring-invoices checked last_generated_at from its read and
 * stamped it only after Stripe had created, finalized and emailed the invoice.
 * The 05:30 cron and a manual run that overlapped both passed the check, and
 * both billed the customer. The run now claims a config's month first, by a
 * compare-and-set on the value it read, before it asks Stripe for anything, so
 * only one run can bill it.
 *
 * A run that fails after its claim gives the month back only when it left
 * nothing behind. An invoice that still exists here or at Stripe keeps the
 * month claimed: billing a customer twice is worse than a draft the office can
 * send, and a month that went unbilled still shows under Invoices > Uninvoiced.
 *
 * This relies on the Stripe draft being created with auto_advance off. A draft
 * that could not be removed is then never finalized or emailed by Stripe on its
 * own; automatic collection is switched on only at the run's explicit finalize.
 *
 * No imports, so the Deno function and
 * src/test/edge-money/recurring-invoice-run.test.ts load the same file.
 */

/**
 * Whether a config was already billed in the month starting at monthStartIso.
 * Instants are compared, not strings: Postgres spells UTC "+00:00" where
 * toISOString() spells it "Z", and the two do not sort together as text.
 */
export function billedThisMonth(lastGeneratedAt: string | null | undefined, monthStartIso: string): boolean {
  if (!lastGeneratedAt) return false;
  const last = Date.parse(lastGeneratedAt);
  const monthStart = Date.parse(monthStartIso);
  if (Number.isNaN(last) || Number.isNaN(monthStart)) return false;
  return last >= monthStart;
}

/** What a failed pass over one config had made, and what it managed to take back out. */
export interface RecurringRunStage {
  stripeInvoiceCreated: boolean;
  stripeInvoiceRemoved: boolean;
  localInvoiceCreated: boolean;
  localInvoiceRemoved: boolean;
}

/**
 * "release" puts last_generated_at back so a retry can bill
 * the month. "keep" leaves the month claimed because an invoice from this pass
 * is still there, at Stripe or here.
 */
export function claimAfterFailure(stage: RecurringRunStage): "release" | "keep" {
  if (stage.stripeInvoiceCreated && !stage.stripeInvoiceRemoved) return "keep";
  if (stage.localInvoiceCreated && !stage.localInvoiceRemoved) return "keep";
  return "release";
}
