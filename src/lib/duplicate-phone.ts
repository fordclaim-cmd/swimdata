/**
 * Duplicate phone checks are intentionally disabled.
 * The same contact (e.g. a property manager) may be attached to multiple
 * client or lead accounts, so phone numbers are NOT required to be unique.
 */
export const DUPLICATE_PHONE_MESSAGE = "";

export async function findCustomerByPhone(
  _phone: string,
  _excludeId?: string,
): Promise<{ id: string; name: string } | null> {
  return null;
}
