/**
 * WHICH OF AN INVOICE'S NOTE COLUMNS A CREATE OR UPDATE WRITES (IP-14, IP-18).
 *
 * The invoice form's "Internal notes will only be seen by your team" box was
 * saved into invoices.notes, which is printed on the invoice, shown in View as
 * Client and returned to the homeowner by the portal. invoices.notes stays the
 * customer-facing message: stripe-webhook, the portal's held-payment notice and
 * the deposit writers put customer-visible lines there on purpose. The office's
 * box gets its own column, invoices.internal_notes, and the form's Contract /
 * Disclaimer box, never sent before, gets invoices.contract_text (NULL follows
 * the company default, "" means none).
 *
 * Both columns arrive with a HELD migration
 * (supabase/migrations/20260917090000_invoices_internal_notes_and_contract_text.sql),
 * and manage-invoices must work before and after it. Before it, a typed
 * internal note is REFUSED rather than dropped or written to notes: the form
 * promised the office privacy, and saving the invoice without the note would
 * lose it quietly. A contract is simply not stored yet, which prints the
 * company default exactly as every invoice did before; the caller reports
 * note_columns so the page can say so.
 *
 * XC-10. stripe-webhook wrote a declined payment's bank reason and a dispute's
 * reason and amount into notes too, where the homeowner reads them. Those lines
 * are for the office only, so their wording lives here next to the rule that
 * notes stays customer-facing, and the webhook writes them to internal_notes.
 * The in-flight, held and returned-transfer lines stay in notes: they are
 * worded for the customer on purpose (IP-14).
 *
 * No imports, so src/test/edge-money/invoice-notes.test.ts loads this file.
 */

/** YYYY-MM-DD (UTC) for a Stripe unix timestamp, or null when there is none. */
function stripeDate(unix: number | null | undefined): string | null {
  if (typeof unix !== "number" || !Number.isFinite(unix) || unix <= 0) return null;
  return new Date(unix * 1000).toISOString().slice(0, 10);
}

/** $X.XX from integer cents, without floating-point division. */
function dollarsFromCents(cents: number): string {
  const whole = Math.round(Math.abs(Number(cents) || 0));
  return `${cents < 0 ? "-" : ""}$${Math.floor(whole / 100)}.${String(whole % 100).padStart(2, "0")}`;
}

/** The office's record of a declined or returned payment. The intent id finds it in Stripe. */
export function paymentFailedStaffNote(input: {
  message: string | null | undefined;
  paymentIntentId: string;
  atUnix: number | null | undefined;
}): string {
  const date = stripeDate(input.atUnix);
  const reason = input.message?.trim() || "no reason given";
  return `Payment failed${date ? ` ${date}` : ""}: ${reason} (${input.paymentIntentId})`;
}

/** The office's record of a dispute, with the deadline for answering it. */
export function disputeOpenedStaffNote(input: {
  reason: string | null | undefined;
  amountCents: number;
  disputeId: string;
  dueByUnix: number | null | undefined;
}): string {
  const reason = input.reason?.trim() || "unknown reason";
  const dueBy = stripeDate(input.dueByUnix) ?? "unknown";
  return `Dispute opened: ${reason} (${dollarsFromCents(input.amountCents)}), respond by ${dueBy} (${input.disputeId})`;
}

/**
 * The next value for a notes column, or null when the line is already there.
 *
 * Idempotent by substring, because Stripe redelivers events and
 * payment_intent.processing can write the same line for the same money; both
 * go through the same wording so the strings are identical.
 */
export function withNoteLine(prior: string | null | undefined, line: string): string | null {
  const existing = (prior ?? "").trim();
  if (existing.includes(line)) return null;
  return existing ? `${existing}\n${line}` : line;
}

export type InvoiceNoteColumns = { internal_notes?: string | null; contract_text?: string | null };

export type InvoiceNoteColumnsPlan =
  | { kind: "write"; columns: InvoiceNoteColumns }
  | { kind: "refuse"; status: 409; code: "internal_notes_unavailable"; error: string };

export function invoiceNoteColumnsPlan(input: {
  /** The request's internal_notes; undefined when the request does not mention it. */
  internalNotes: unknown;
  /** The request's contract_text; undefined when the request does not mention it. */
  contractText: unknown;
  /** Whether invoices has the two columns yet. */
  columnsExist: boolean;
}): InvoiceNoteColumnsPlan {
  const internal =
    input.internalNotes === undefined
      ? undefined
      : typeof input.internalNotes === "string" && input.internalNotes.trim() !== ""
        ? input.internalNotes
        : null;

  if (!input.columnsExist) {
    if (typeof internal === "string") {
      return {
        kind: "refuse",
        status: 409,
        code: "internal_notes_unavailable",
        error:
          "Internal notes can't be saved until the database update that adds them is applied. " +
          "Nothing was saved; clear the Internal notes box or keep the note elsewhere for now.",
      };
    }
    return { kind: "write", columns: {} };
  }

  const columns: InvoiceNoteColumns = {};
  if (internal !== undefined) columns.internal_notes = internal;
  if (input.contractText !== undefined) {
    columns.contract_text = typeof input.contractText === "string" ? input.contractText : null;
  }
  return { kind: "write", columns };
}
