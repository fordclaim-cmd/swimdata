/**
 * Constant-time string comparison for shared secrets / bearer tokens.
 *
 * Avoids early-exit timing side channels from `===` / `!==`. Compares the
 * UTF-8 byte representations over the maximum length so neither content nor
 * mismatch position leaks through response latency.
 */
export function constantTimeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (!a || !b) return false;
  const bytesA = new TextEncoder().encode(a);
  const bytesB = new TextEncoder().encode(b);
  const len = Math.max(bytesA.length, bytesB.length);
  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < len; i++) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}
