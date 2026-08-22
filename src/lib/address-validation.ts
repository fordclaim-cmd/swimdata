// Shared address validation rules:
// - Street address may not contain a state or ZIP code
// - State must be a real US state (2-letter code)
// - ZIP must be a 5-digit ZIP (optionally ZIP+4)

export const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada",
  NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", PR: "Puerto Rico", RI: "Rhode Island", SC: "South Carolina",
  SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
  VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

/** Returns the 2-letter state code for an abbreviation or full state name, else null. */
export function normalizeState(input: string | null | undefined): string | null {
  const v = (input || "").trim();
  if (!v) return null;
  const upper = v.toUpperCase();
  if (US_STATES[upper]) return upper;
  const match = Object.entries(US_STATES).find(([, name]) => name.toLowerCase() === v.toLowerCase());
  return match ? match[0] : null;
}

export function isValidZip(zip: string | null | undefined): boolean {
  return /^\d{5}(-\d{4})?$/.test((zip || "").trim());
}

/**
 * Street lines are no longer restricted — abbreviations like "CT" (Court),
 * "OK", "IN" etc. are valid street suffixes/names, so no validation is applied.
 */
export function validateStreet(_street: string | null | undefined): string | null {
  return null;
}

export interface AddressParts { address?: string | null; state?: string | null; zip?: string | null; }

/**
 * Validates an address. Returns an error message, or null when valid.
 * State/ZIP are only validated when provided (required-ness is handled by callers).
 */
export function validateAddressParts({ state, zip }: AddressParts): string | null {
  const st = (state || "").trim();
  if (st && !normalizeState(st)) return "State must be a valid US state (e.g. FL).";
  const z = (zip || "").trim();
  if (z && !isValidZip(z)) return "Zip must be a 5-digit ZIP code.";
  return null;
}
