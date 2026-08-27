/**
 * THE TWO PIECES OF DEPOSIT ARITHMETIC THAT WERE WRONG IN ONE DIRECTION EACH.
 *
 * ── Why this file exists ─────────────────────────────────────────────────────
 *
 * Every route that can take a deposit answers the same two questions:
 *
 *   1. How much of this quote's deposit has ALREADY been paid?
 *   2. This capture just landed — was any of it money the quote no longer owed?
 *
 * Question 1 had one answer, `Math.max(ledgerPaidCents, invoicePaidCents)`, in
 * three hand-copied places, and it could only ever move UP. Question 2 was not
 * asked at all: both capture paths credited `metadata.base_amount_cents` with no
 * re-check of what was still outstanding.
 *
 * It lives under supabase/functions/_shared/ for exactly the reason
 * deposit-matcher.ts does: that is the one directory `supabase functions deploy`
 * bundles for the Deno side AND Vite/tsc can reach from src/, so the rule can be
 * imported by the three edge functions and executed by a vitest guard. Like that
 * file it imports NOTHING and touches no database — the moment it grows an
 * `import`, a `Deno` global or a Supabase client, one of the two sides stops
 * being able to load it, and the guard under src/test/edge-money/ stops being
 * able to run the real rule.
 */

/**
 * The invoice columns this rule needs. A structural type, not a generated one:
 * these rows arrive from PostgREST as JSON, so every field has to tolerate the
 * null a nullable column really produces.
 */
export interface DepositInvoiceRow {
  amount_paid?: number | null;
  status?: string | null;
}

/**
 * The two invoice_status members that mean money went BACK to the customer.
 *
 * Verified live against nehptsmfefgekpbjflqg — the enum is
 * (draft, sent, partial, paid, void, bad_debt, refunded, partially_refunded).
 * `partial_refund` is NOT a member; a handler that wrote it had its whole
 * UPDATE rejected with 22P02, which is how a refund could leave an invoice
 * reading fully paid.
 */
export const REFUND_INVOICE_STATUSES: readonly string[] = ["refunded", "partially_refunded"];

export interface DepositReconciliation {
  /** Sum of amount_paid over the deposit invoices matched to this quote. */
  invoicePaidCents: number;
  /** quotes.deposit_paid_cents as stored. */
  ledgerPaidCents: number;
  /** Does any matched deposit invoice record money going back to the customer? */
  refundSeen: boolean;
  /** The figure every guard should subtract from what the quote requires. */
  paidCents: number;
  /**
   * How far the ledger sits ABOVE the invoices. Zero on a healthy quote.
   * Non-zero alongside `refundSeen` is the S2 defect caught in the act, and the
   * call sites log it rather than swallow it.
   */
  ledgerAheadCents: number;
}

/**
 * How much of this quote's deposit has been paid, reconciling the two records
 * of it — and no longer letting the one that cannot go down win.
 *
 * ── What max() was for, and the one case it got backwards ────────────────────
 *
 * There are two independent records of the same fact:
 *
 *   * `quotes.deposit_paid_cents` — the ledger. QuoteDetail, JobDetail and
 *     InvoiceCreate all treat it as authoritative.
 *   * the sum of `amount_paid` over the deposit invoices whose description
 *     matches this quote (see deposit-matcher.ts).
 *
 * `max()` was chosen because "it can only ever REDUCE what is charged". That
 * reasoning holds for a LOST LEDGER CREDIT and for a deposit invoice the
 * description matcher cannot see — the two ways the pair can disagree without
 * anybody having been refunded.
 *
 * It is exactly wrong for a refund. All four writers of deposit_paid_cents
 * (client-portal:1172, collect-deposit:500, stripe-webhook:912 and :1400) are
 * `+`; not one decrement exists in src/ or supabase/. `charge.refunded` drives
 * `invoices.amount_paid` to zero and never touches the quote. So after a refund
 * the ledger is the LARGER of the two and it is the wrong one, and max() picks
 * it — MEASURED on the volume tenant, quote #900101: deposit invoice at
 * amount_paid 0 / status refunded, ledger still 10000, and all three routes
 * answered `409 deposit_already_paid`. The quote was permanently uncollectable
 * and the final invoice would have under-billed by the same $100.
 *
 * ── Why the invoices win when, and only when, a refund is visible ────────────
 *
 * The ledger can never legitimately LEAD the invoices, because all four writers
 * insert the invoice FIRST and credit the ledger SECOND — only the second write
 * can be the one that is lost. So `ledger > invoices` has exactly two causes:
 * a credit the invoices never recorded (max() is right), or a refund the ledger
 * never recorded (max() is wrong). A matched deposit invoice sitting in
 * `refunded` or `partially_refunded` is direct evidence of the second, written
 * by the refund handler itself, and it is what separates them.
 *
 * This is belt to the braces of the decrement stripe-webhook's `charge.refunded`
 * now applies: if that decrement never runs — because the refund was issued from
 * the Stripe dashboard against a charge whose invoice the handler could not find
 * (S3), or because the ledger UPDATE failed — the guards still read the refund
 * correctly straight off the invoice rows.
 */
export function reconcileDepositPaid(
  ledgerPaidCents: unknown,
  matchedDepositInvoices: readonly DepositInvoiceRow[],
): DepositReconciliation {
  const ledger = Math.max(0, Number(ledgerPaidCents) || 0);
  let invoicePaidCents = 0;
  let refundSeen = false;
  for (const invoice of matchedDepositInvoices) {
    invoicePaidCents += Number(invoice.amount_paid) || 0;
    if (invoice.status != null && REFUND_INVOICE_STATUSES.includes(String(invoice.status))) {
      refundSeen = true;
    }
  }
  const paidCents = refundSeen ? invoicePaidCents : Math.max(ledger, invoicePaidCents);
  return {
    invoicePaidCents,
    ledgerPaidCents: ledger,
    refundSeen,
    paidCents,
    ledgerAheadCents: Math.max(0, ledger - invoicePaidCents),
  };
}

export interface DepositCaptureInput {
  /** What the quote asks for in total, in cents. */
  requiredCents: number;
  /**
   * What was already paid BEFORE this capture — reconciled by
   * reconcileDepositPaid, over invoices that do NOT include the one about to be
   * written for this capture.
   */
  alreadyPaidCents: number;
  /**
   * Money debited and still clearing, EXCLUDING this capture's own hold. A
   * capture settles its own hold moments later; counting it here would make
   * every ACH deposit look like an over-capture.
   */
  heldCents: number;
  /** What Stripe actually took, in cents, base amount only (no surcharge). */
  capturedCents: number;
}

export interface DepositCaptureVerdict {
  /** What the quote still owed at the instant this capture landed. */
  outstandingCents: number;
  /** How much of this capture the quote did not owe. Zero on the happy path. */
  excessCents: number;
  /** `excessCents > 0`. */
  overCaptured: boolean;
}

/**
 * Re-validate a capture against what is STILL OUTSTANDING.
 *
 * ── The window this closes ───────────────────────────────────────────────────
 *
 * `quote_deposit_holds` closed the SETTLEMENT window. It never closed the
 * AUTHORISATION window: `create_deposit_payment_intent` computes
 * `remaining = required - paid - held`, mints a PaymentIntent for it, and the
 * client_secret then stays live indefinitely. Both capture paths —
 * stripe-webhook `payment_intent.succeeded` and client-portal
 * `confirm_deposit_payment` — credit `metadata.base_amount_cents` with no
 * re-check of what is still owed, and `invoices_stripe_pi_uk` is unique PER
 * INTENT, not per quote, so two intents produce two paid invoices and two ledger
 * credits. This needs no race at all: the homeowner opens the deposit page
 * twice.
 *
 * ── What the caller does with an over-capture, and why ───────────────────────
 *
 * The caller records the FULL captured amount and credits the FULL captured
 * amount, then reports `excessCents` loudly. It does not refuse the credit and
 * it does not refund from the handler.
 *
 * The two options offered were "refuse it" and "credit only the remainder and
 * refund the difference". Refusing is not on the table at capture time: the
 * money has already moved at Stripe, and an invoice that does not record it is
 * money taken with nothing in the books — the precise failure this whole file
 * exists to repair. Crediting only the remainder WITHOUT refunding the balance
 * is the one option that is unambiguously wrong: it keeps the homeowner's money
 * and shows them no credit for it anywhere.
 *
 * That leaves "credit the remainder and auto-refund the difference" against
 * "credit it all and flag it". Crediting it all makes the homeowner whole
 * without anyone acting — `deposit_paid_cents` is what InvoiceCreate deducts
 * from the job total, so an over-paid deposit comes straight off their final
 * invoice. Auto-refunding is an IRREVERSIBLE outbound money movement decided by
 * a webhook that cannot see whether the office meant to take more, and it could
 * not be proven against the volume tenant, which every other change here was.
 * So the excess is credited and flagged — on the invoice's own `notes`, where
 * the office sees it, and at error level in the logs — and whether it is
 * returned as cash instead of applied to the job stays a human's decision.
 */
export function judgeDepositCapture(input: DepositCaptureInput): DepositCaptureVerdict {
  const required = Math.max(0, Number(input.requiredCents) || 0);
  const alreadyPaid = Math.max(0, Number(input.alreadyPaidCents) || 0);
  const held = Math.max(0, Number(input.heldCents) || 0);
  const captured = Math.max(0, Number(input.capturedCents) || 0);
  const outstandingCents = Math.max(0, required - alreadyPaid - held);
  const excessCents = Math.max(0, captured - outstandingCents);
  return { outstandingCents, excessCents, overCaptured: excessCents > 0 };
}

/** The line appended to a deposit invoice's notes when a capture over-ran. */
export function overCaptureNote(verdict: DepositCaptureVerdict, capturedCents: number): string {
  return (
    `OVER-COLLECTED DEPOSIT: $${(capturedCents / 100).toFixed(2)} was captured but only ` +
    `$${(verdict.outstandingCents / 100).toFixed(2)} was still outstanding on this quote. ` +
    `$${(verdict.excessCents / 100).toFixed(2)} has been credited against the job rather than refunded — ` +
    `refund it if the customer wants the money back.`
  );
}
