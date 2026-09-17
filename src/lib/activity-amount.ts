/**
 * The " — $X.XX" suffix an activity row shows after its sentence.
 *
 * Activity metadata holds amounts in two units. CollectPayment and Collect
 * Deposit write integer cents under `amount_cents`; Expenses and the autopay
 * link write dollars under `amount` (or `total`). The feed used to read only
 * `amount` as dollars, so a deposit logged in cents would have read 100 times
 * too high. `amount_cents` is the unambiguous key, so it wins, and new writers
 * should use it.
 *
 * No imports, so the feed and its tests share this one rule.
 */
export function activityAmountSuffix(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const m = metadata as Record<string, unknown>;
  let dollars: number | null = null;
  if (typeof m.amount_cents === "number" && Number.isFinite(m.amount_cents)) {
    dollars = m.amount_cents / 100;
  } else {
    const legacy = m.amount ?? m.total;
    if (typeof legacy === "number" && Number.isFinite(legacy)) dollars = legacy;
  }
  if (dollars === null) return null;
  return ` — $${dollars.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
