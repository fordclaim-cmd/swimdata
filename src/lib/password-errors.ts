/**
 * The auth backend rejects an update when the new password matches the current
 * one ("New password should be different from the old password"). We allow
 * reusing the same password, so this case is treated as a no-op success.
 */
export function isSamePasswordError(error: unknown): boolean {
  const err = error as { code?: string; message?: string } | null;
  if (!err) return false;
  if (err.code === "same_password") return true;
  const msg = (err.message || "").toLowerCase();
  return msg.includes("should be different from the old password");
}
