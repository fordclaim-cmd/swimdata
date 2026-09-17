/**
 * THE IDEMPOTENCY KEY FOR AN INVOICE-MODE PAYMENT RECEIPT.
 *
 * IP-36. send-payment-receipt keyed a receipt sent from Collect Payment or
 * Collect Deposit as `receipt:<invoice>:<amount>`. send-transactional-email
 * passes that key on to Resend as its Idempotency-Key, and Resend holds a key
 * for 24 hours. So a homeowner paying the same invoice in two equal instalments
 * inside a day got one receipt: the second send reused the first one's key and
 * was deduplicated away or refused, and nobody was told.
 *
 * Collect Payment now names each payment it records with a UUID of its own
 * (receipt_key), and the key carries it. Two presses of Send Email for one
 * payment still share a key and still send once; two payments never do. A
 * caller that names no payment (Collect Deposit, or a browser still running the
 * old bundle) keeps the old key, so nothing that works today changes.
 *
 * It sits under supabase/functions/_shared/ with no imports so
 * src/test/edge-money/payment-receipt.test.ts can load it directly.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The key for one invoice-mode receipt, or null when `receiptKey` is present
 * and is not a UUID. A malformed key is refused rather than ignored: ignoring
 * it would quietly fall back to the per-amount key this exists to replace.
 */
export function invoiceReceiptIdempotencyKey(
  invoiceId: string,
  amountCents: number,
  receiptKey: unknown,
): string | null {
  if (receiptKey === undefined || receiptKey === null) return `receipt:${invoiceId}:${amountCents}`;
  if (typeof receiptKey !== "string" || !UUID.test(receiptKey)) return null;
  return `receipt:${invoiceId}:${amountCents}:${receiptKey.toLowerCase()}`;
}
