/**
 * WHETHER AN INVOICE MAY BE VOIDED, AND WHETHER STRIPE'S "VOID" MAY OVERWRITE IT.
 *
 * IP-22. manage-invoices' void action read only stripe_invoice_id. An invoice
 * with no Stripe twin (every cash, check and Collect Payment invoice) was voided
 * whatever its status, and the Stripe branch threw "Cannot void a paid invoice"
 * into a catch that swallowed any message containing "void", then voided the row
 * anyway. The list's bulk Void sends every selected row, so paid and written-off
 * invoices were voided in one click, and a voided invoice drops out of every
 * total the office reads.
 *
 * Void says the invoice should never have existed. That is still true of a
 * draft, a sent invoice and a part-paid one (void keeps amount_paid, so the
 * payment stays on the books; the invoice page has always offered it there).
 * It is not true of an invoice whose money was collected, written off or
 * refunded: each of those is a record someone has to be able to find later, and
 * the answer is a refund or nothing.
 *
 * sync had the same hole one step later. write_off voids the Stripe twin, and a
 * later sync mapped Stripe's "void" onto the local row whatever it was, so a
 * written-off or locally paid invoice became void.
 *
 * No imports, like invoice-delete.ts, so the Deno function and the Vite screens
 * load the same file and src/test/edge-money/invoice-void.test.ts can test it
 * directly. No money math: amounts are only compared.
 */

/**
 * The statuses a void may move. manage-invoices' update matches only these, so
 * a payment or write-off that lands between the read and the write makes it
 * match nothing. Every value is an invoice_status member, so `.in()` can never
 * raise 22P02.
 */
export const VOIDABLE_INVOICE_STATUSES = ["draft", "sent", "partial"] as const;

export type InvoiceVoidRefusalCode = "paid" | "written_off" | "refunded" | "not_voidable";

export type InvoiceVoidDecision =
  | { kind: "void" }
  | { kind: "already_void" }
  | { kind: "refuse"; code: InvoiceVoidRefusalCode; message: string };

export interface VoidCandidate {
  status: string | null | undefined;
  amount_due: number | null | undefined;
  amount_paid: number | null | undefined;
}

const VOIDABLE: ReadonlySet<string> = new Set(VOIDABLE_INVOICE_STATUSES);

const PAID_MESSAGE =
  "This invoice is paid, so it can't be voided: voiding it would take the money collected out of your totals. Refund the payment instead.";

/**
 * Whether this invoice may be voided. A status this code does not know is
 * refused, not guessed at.
 *
 * A draft, sent or part-paid invoice whose payments already cover what it bills
 * is treated as paid: its status is behind its money (a webhook that has not
 * caught up, a hand edit), and voiding it would hide money actually collected.
 */
export function invoiceVoidDecision(invoice: VoidCandidate): InvoiceVoidDecision {
  const status = invoice.status;
  if (status === "void") return { kind: "already_void" };
  if (status === "paid") return { kind: "refuse", code: "paid", message: PAID_MESSAGE };
  if (status === "bad_debt") {
    return {
      kind: "refuse",
      code: "written_off",
      message: "This invoice was written off as bad debt. That record is kept, so it can't be voided.",
    };
  }
  if (status === "refunded" || status === "partially_refunded") {
    return {
      kind: "refuse",
      code: "refunded",
      message: "This invoice has been refunded. The refund record is kept, so it can't be voided.",
    };
  }
  if (typeof status === "string" && VOIDABLE.has(status)) {
    const due = Number(invoice.amount_due) || 0;
    const paid = Number(invoice.amount_paid) || 0;
    if (due > 0 && paid >= due) return { kind: "refuse", code: "paid", message: PAID_MESSAGE };
    return { kind: "void" };
  }
  return { kind: "refuse", code: "not_voidable", message: "Only a draft, sent or part-paid invoice can be voided." };
}

/**
 * The refusal for a Stripe-linked invoice that Stripe itself reports as paid,
 * or null. The local row can lag behind Stripe (a hosted invoice paid before the
 * webhook landed), so this is asked after the local rule has allowed the void.
 */
export function stripeVoidRefusal(
  stripeStatus: string | null | undefined,
): { code: "paid_in_stripe"; message: string } | null {
  if (stripeStatus !== "paid") return null;
  return {
    code: "paid_in_stripe",
    message: "Stripe shows this invoice as paid, so it can't be voided. Sync its status, then refund the payment instead.",
  };
}

/**
 * Whether the office screens offer a Void button. A draft is deleted or sent,
 * not voided, so it is not offered there, though the server still allows it.
 */
export function officeOffersVoid(invoice: VoidCandidate): boolean {
  return (invoice.status === "sent" || invoice.status === "partial") && invoiceVoidDecision(invoice).kind === "void";
}

/**
 * Whether sync may write Stripe's "void" over this local status. Not over money
 * collected here, a write-off (which voids the Stripe twin itself) or a refund.
 */
export function syncMayOverwriteWithVoid(localStatus: string | null | undefined): boolean {
  return !(
    localStatus === "paid" ||
    localStatus === "bad_debt" ||
    localStatus === "refunded" ||
    localStatus === "partially_refunded"
  );
}
