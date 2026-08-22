/**
 * Duplicate email checks are intentionally disabled.
 * The same contact (e.g. a property manager) may be attached to multiple
 * client or lead accounts, so emails are NOT required to be unique.
 */
export function isDuplicateEmailError(_error: unknown): boolean {
  return false;
}

export const DUPLICATE_EMAIL_MESSAGE = "";

export async function findCustomerByEmail(
  _email: string,
  _excludeId?: string,
): Promise<{ id: string; name: string } | null> {
  return null;
}
