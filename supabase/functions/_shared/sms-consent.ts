/**
 * SMS STOP / UNSUBSCRIBE / START consent keyword handling (CTIA / TCPA).
 *
 * Inbound text messages containing a standalone STOP/UNSUBSCRIBE/QUIT/CANCEL/END
 * keyword mark the customer opted out of SMS (tag `"sms_opt_out"` plus an audit
 * record under `customers.lead_details.sms_consent`). A subsequent START/UNSTOP
 * clears the opt-out.
 */

export const SMS_OPT_OUT_TAG = "sms_opt_out";

const OPT_OUT_KEYWORDS = new Set([
  "STOP",
  "STOPALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
]);

const OPT_IN_KEYWORDS = new Set([
  "START",
  "YES",
  "UNSTOP",
]);

export interface SmsConsentMatch {
  action: "opt_out" | "opt_in";
  keyword: string;
}

/**
 * Classifies a standalone SMS consent keyword message.
 * Strips surrounding whitespace and trailing punctuation (e.g. "STOP!", "Unsubscribe.").
 * Returns null for ordinary conversational messages (e.g. "please stop by at 2pm").
 */
export function classifySmsConsentKeyword(body: string | null | undefined): SmsConsentMatch | null {
  if (typeof body !== "string") return null;
  const cleaned = body.trim().replace(/[.!?,;:"']+$/g, "").trim().toUpperCase();
  if (!cleaned) return null;
  if (OPT_OUT_KEYWORDS.has(cleaned)) {
    return { action: "opt_out", keyword: cleaned };
  }
  if (OPT_IN_KEYWORDS.has(cleaned)) {
    return { action: "opt_in", keyword: cleaned };
  }
  return null;
}

export function applySmsOptOutTag(
  tags: readonly string[] | null | undefined,
  action: "opt_out" | "opt_in",
): string[] {
  const base = Array.isArray(tags) ? tags.filter((t) => typeof t === "string" && t !== SMS_OPT_OUT_TAG) : [];
  if (action === "opt_out") {
    return [...base, SMS_OPT_OUT_TAG];
  }
  return base;
}

export function isCustomerSmsOptedOut(tags: readonly string[] | null | undefined): boolean {
  return Array.isArray(tags) && tags.includes(SMS_OPT_OUT_TAG);
}
