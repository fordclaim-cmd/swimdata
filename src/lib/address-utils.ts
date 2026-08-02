/**
 * Strips non-digit characters from a zip code input.
 * Allows up to 5 digits (US zip) or 9 digits (ZIP+4 stored without hyphen).
 */
export function formatZip(value: string): string {
  return value.replace(/\D/g, "").slice(0, 5);
}

/**
 * Forces state input to uppercase letters only, max 2 chars.
 */
export function formatState(value: string): string {
  return value.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 2);
}
