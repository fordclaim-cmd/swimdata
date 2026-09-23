/**
 * WHETHER A QUOTE MAY BE DELETED.
 *
 * QT-05. The quote page let an owner delete any quote, with a generic "Are you
 * sure?", including a converted quote with a paid deposit and a job pointing at
 * it. A quote is more than its own row once money or a job has come from it:
 *
 *   - quotes.deposit_paid_cents IS the deposit ledger. Invoices carry no
 *     quote_id, so InvoiceCreate finds a job's deposit credit only through
 *     jobs.quote_id and then this column. Delete the quote and the job's
 *     invoice bills the deposit again.
 *   - jobs.quote_id is ON DELETE SET NULL, so the job silently loses its lines,
 *     totals and deposit.
 *   - quote_deposit_holds and quote_line_items are ON DELETE CASCADE, so a
 *     deposit still clearing (ACH takes days) loses its hold, and the webhook
 *     that settles it finds no quote to credit.
 *
 * So a quote that money or a job came from is refused, whatever the caller's
 * role. Every other quote is left to the existing permission rule (the account
 * owner only, as the database's role fence has it). Money is checked first, so a quote with both a
 * deposit and a job is told about the deposit.
 *
 * The counts are optional because the page can only take them with reads: left
 * out, they mean "not counted", and the answer is a first pass (enough to hide
 * the menu item). handleDelete always counts before it deletes.
 *
 * No imports, like _shared/invoice-delete.ts, which it mirrors. It lives under
 * src/lib because no edge function deletes quotes.
 */

export type QuoteDeleteBlockerCode = "has_deposit" | "has_job";

export interface QuoteDeleteBlocker {
  code: QuoteDeleteBlockerCode;
  message: string;
}

export interface QuoteDeleteFacts {
  status: string | null | undefined;
  converted_at: string | null | undefined;
  deposit_paid_cents: number | string | null | undefined;
  /** Jobs whose quote_id is this quote, trashed ones included (a trashed job can be restored). */
  jobs?: number;
  /** Invoices whose description records a deposit against this quote. */
  depositInvoices?: number;
  /** Deposit payments debited and not yet settled. */
  depositHoldsInFlight?: number;
}

const counted = (n: number | undefined) => typeof n === "number" && Number.isFinite(n) && n > 0;

/** Why this quote can't be deleted, or null when nothing attached to it stops it. */
export function quoteDeleteBlocker(f: QuoteDeleteFacts): QuoteDeleteBlocker | null {
  const paid = Math.round(Number(f.deposit_paid_cents) || 0);
  if (paid !== 0 || counted(f.depositInvoices) || counted(f.depositHoldsInFlight)) {
    return {
      code: "has_deposit",
      message:
        "A deposit has been paid or is being paid on this quote, so it can't be deleted. The deposit record and the credit its job's invoice takes for it live on this quote. Archive it instead.",
    };
  }
  // Archive is not suggested here: archiving a converted quote would offer
  // Convert to Job on it again.
  if (f.status === "converted" || !!f.converted_at || counted(f.jobs)) {
    return {
      code: "has_job",
      message: "This quote became a job, so it can't be deleted. The job reads its lines, totals and deposit from it.",
    };
  }
  return null;
}
