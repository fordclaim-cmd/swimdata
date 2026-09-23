/**
 * THE INVOICES A COLLECT PAYMENT BATCH PAYS, AND HOW MUCH OF EACH.
 *
 * manage-invoices collect_payment writes the allocation list as
 * "<invoice id>:<cents>" entries joined by commas, chunked across
 * alloc_0…alloc_n with alloc_count saying how many, because a single Stripe
 * metadata VALUE caps at 500 characters. A payment link carries it on the
 * Checkout Session, where stripe-webhook credits it, and on the session's
 * PaymentIntent, where auto_charge's in-flight scan reads it (IP-11).
 *
 * One parser for both, so the crediting path and the path that decides whether
 * a batch pays this invoice cannot disagree about which invoices it covers.
 *
 * No imports, so the Deno functions and src/test/edge-money load the same file.
 */

/** Stripe's cap on one metadata value is 500; this leaves room to spare. */
const ALLOC_CHUNK_CHARS = 480;

/** The alloc_count and alloc_0…alloc_n metadata keys for these allocations. */
export function batchAllocationMetadata(
  allocations: Array<{ invoiceId: string; cents: number }>,
): Record<string, string> {
  const chunks: string[] = [];
  for (const a of allocations) {
    const part = `${a.invoiceId}:${a.cents}`;
    const last = chunks.length - 1;
    if (last >= 0 && chunks[last].length + 1 + part.length <= ALLOC_CHUNK_CHARS) {
      chunks[last] += `,${part}`;
    } else {
      chunks.push(part);
    }
  }
  return {
    alloc_count: String(chunks.length),
    ...Object.fromEntries(chunks.map((c, i) => [`alloc_${i}`, c])),
  };
}

/** The allocation list back out of the metadata, in integer cents; malformed entries are dropped. */
export function parseBatchAllocations(
  metadata: Record<string, string> | null | undefined,
): Array<{ invoiceId: string; cents: number }> {
  const md = metadata ?? {};
  const chunkCount = Number(md.alloc_count) || 0;
  return Array.from({ length: chunkCount }, (_, i) => md[`alloc_${i}`] || "")
    .join(",")
    .split(",")
    .filter(Boolean)
    .map((entry) => {
      const [invoiceId, cents] = entry.split(":");
      return { invoiceId, cents: Number(cents) };
    })
    .filter((a) => a.invoiceId && Number.isFinite(a.cents) && a.cents > 0);
}
