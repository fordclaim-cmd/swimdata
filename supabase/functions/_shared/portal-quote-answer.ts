/**
 * WHICH QUOTES A HOMEOWNER SEES IN THE PORTAL, AND WHICH THEY MAY ANSWER (QT-08, QT-17).
 *
 * list_quotes had no status filter and get_quote no draft check, so the portal
 * listed and opened quotes the office was still writing, and decline_quote
 * refused only converted, approved and expired, so a draft the homeowner was
 * never sent could be declined. There was no approve action at all, although
 * the send dialogs and the customer email say the link lets them approve.
 *
 * The rules, and the product decisions behind them:
 *
 *   - A draft is the office still working on it. It is hidden everywhere in the
 *     portal and answers exactly as a quote that does not exist, the way
 *     list_invoices and get_invoice treat a draft invoice. A status this file
 *     does not know is hidden too.
 *   - Approve and decline are answered only from sent or viewed. A quote that
 *     already carries the answer asked for is a no-op, so a double click or a
 *     second tab is not an error. Declined, expired and converted cannot be
 *     approved online, and approved, expired and converted cannot be declined:
 *     the homeowner is told to contact the company, which matches the office's
 *     own "mark it Approved first" rule for deposits (quote-deposit-open.ts).
 *   - A decline is refused while any deposit money is settled or clearing on the
 *     quote. Nothing refunds it when a quote is declined, the office refuses a
 *     deposit on a declined quote (officeDepositRefusal), and once a paid deposit
 *     approves the quote (QT-09, fix/stripe-money) a bank deposit that settles
 *     after a decline would never do so. The homeowner is told to contact the
 *     company to cancel, so the office handles the refund.
 *
 * It sits under supabase/functions/_shared/ with no imports, so client-portal
 * and ClientPortal.tsx load the same file.
 * src/test/edge-security/portal-quote-answer.test.ts tests it directly and
 * portal-quote-answer-wiring.test.ts holds the callers to asking it.
 */

/**
 * Every quote_status the portal lists. list_quotes passes the same values as a
 * literal, so schema:audit can check them against the enum.
 */
export const PORTAL_QUOTE_LISTED_STATUSES = ["sent", "viewed", "approved", "declined", "expired", "converted"] as const;

/** True for a quote the homeowner must not see: a draft, no status, or one this file does not know. */
export function portalQuoteHidden(status: string | null | undefined): boolean {
  return !(typeof status === "string" && (PORTAL_QUOTE_LISTED_STATUSES as readonly string[]).includes(status));
}

/**
 * The statuses a homeowner may approve or decline from. This must match QT-09's
 * DEPOSIT_APPROVES_FROM (fix/stripe-money), the statuses a settled deposit
 * approves a quote from, or a quote could be answerable here and never approved
 * by its deposit.
 */
export const PORTAL_QUOTE_ANSWERABLE_FROM = ["sent", "viewed"] as const;

/** Whether the portal offers Approve and Decline on a quote with this status. */
export function portalQuoteAnswerable(status: string | null | undefined): boolean {
  return typeof status === "string" && (PORTAL_QUOTE_ANSWERABLE_FROM as readonly string[]).includes(status);
}

export type PortalQuoteAnswerKind = "approve" | "decline";

export type PortalQuoteAnswer =
  | { kind: "hidden" }
  | { kind: "answer"; to: "approved" | "declined" }
  | { kind: "already"; status: string }
  | { kind: "refused"; code: "not_approvable" | "not_declinable"; status: string };

/** What approve_quote or decline_quote does with a quote in this status. */
export function portalQuoteAnswer(status: string | null | undefined, answer: PortalQuoteAnswerKind): PortalQuoteAnswer {
  if (portalQuoteHidden(status)) return { kind: "hidden" };
  const to = answer === "approve" ? "approved" : "declined";
  if (portalQuoteAnswerable(status)) return { kind: "answer", to };
  // portalQuoteHidden has already refused anything that is not a listed string.
  const known = status as string;
  if (known === to) return { kind: "already", status: known };
  return { kind: "refused", code: answer === "approve" ? "not_approvable" : "not_declinable", status: known };
}

/**
 * Whether deposit money is settled or clearing on a quote, which stops an online
 * decline. Either figure that is above zero or cannot be read as a finite number
 * counts as money on file: a figure nobody could read must not be the one that
 * lets a quote holding the homeowner's money be declined.
 */
export function portalQuoteDepositOnFile(paidCents: unknown, heldCents: unknown): boolean {
  const onFile = (v: unknown) => {
    const n = Number(v);
    return !Number.isFinite(n) || n > 0;
  };
  return onFile(paidCents) || onFile(heldCents);
}

export type PortalQuoteListGroup = "approved" | "awaiting" | "converted" | "declined" | "archived";

/**
 * The section of the portal's quote list a quote is filed under (QT-23). A
 * declined quote used to fall through to "Awaiting Response", which told the
 * homeowner the company was still waiting on an answer they had already given.
 * It gets its own section, so the list says what they did.
 */
export function portalQuoteListGroup(status: string | null | undefined): PortalQuoteListGroup {
  const s = (status || "").toLowerCase();
  if (s === "approved") return "approved";
  if (s === "converted" || s === "accepted") return "converted";
  if (s === "declined") return "declined";
  if (s === "archived" || s === "rejected" || s === "expired") return "archived";
  return "awaiting";
}
