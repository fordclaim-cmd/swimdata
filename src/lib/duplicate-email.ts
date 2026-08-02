/** Detects the unique-index violation raised when an email is already used by another client or lead. */
export function isDuplicateEmailError(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  return e.code === "23505" || (e.message ?? "").includes("customers_email_unique_ci");
}

export const DUPLICATE_EMAIL_MESSAGE =
  "That email is already used by another client or lead. Emails must be unique.";
