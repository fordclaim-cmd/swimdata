import { describe, expect, it } from "vitest";
import {
  PORTAL_QUOTE_ANSWERABLE_FROM,
  PORTAL_QUOTE_LISTED_STATUSES,
  portalQuoteAnswer,
  portalQuoteAnswerable,
  portalQuoteDepositOnFile,
  portalQuoteHidden,
  portalQuoteListGroup,
} from "../../../supabase/functions/_shared/portal-quote-answer";
import { portalQuoteDepositStanding } from "../../../supabase/functions/_shared/quote-deposit-open";

/**
 * WHICH QUOTES A HOMEOWNER SEES, AND WHICH THEY MAY ANSWER (QT-08, QT-17).
 *
 * list_quotes had no status filter and get_quote no draft check, so the portal
 * listed and opened quotes the office was still writing, and decline_quote
 * refused only converted, approved and expired, so a draft could be declined.
 * There was no approve action at all, although the send dialogs and the email
 * promise the link lets the customer approve.
 *
 * The rule, in supabase/functions/_shared/portal-quote-answer.ts:
 *   - every status but draft is listed; draft, null and unknown are hidden;
 *   - approve and decline are answered only from sent or viewed; the answer the
 *     quote already has is a no-op; anything else is refused;
 *   - a decline is refused while settled or clearing deposit money is on the
 *     quote, and an unreadable figure counts as money on file.
 */

const QUOTE_STATUS_ENUM = ["draft", "sent", "viewed", "approved", "declined", "expired", "converted"] as const;

describe("portalQuoteHidden: what the homeowner may see", () => {
  it("lists every quote_status value except draft", () => {
    expect([...PORTAL_QUOTE_LISTED_STATUSES].sort()).toEqual(QUOTE_STATUS_ENUM.filter((s) => s !== "draft").sort());
  });

  it("hides a draft, a missing status and one it does not know", () => {
    for (const s of ["draft", null, undefined, "", "archived", "rejected"]) expect(portalQuoteHidden(s), String(s)).toBe(true);
    for (const s of PORTAL_QUOTE_LISTED_STATUSES) expect(portalQuoteHidden(s), s).toBe(false);
  });

  it("agrees with the deposit rule on every enum value, so a quote is never payable but unseen", () => {
    for (const s of QUOTE_STATUS_ENUM) {
      expect(portalQuoteHidden(s), s).toBe(portalQuoteDepositStanding(s).kind === "hidden");
    }
  });
});

describe("portalQuoteAnswer: approving or declining in the portal", () => {
  it("is answerable only from sent or viewed", () => {
    expect([...PORTAL_QUOTE_ANSWERABLE_FROM]).toEqual(["sent", "viewed"]);
    for (const s of QUOTE_STATUS_ENUM) expect(portalQuoteAnswerable(s), s).toBe(s === "sent" || s === "viewed");
    expect(portalQuoteAnswerable(null)).toBe(false);
  });

  it("decline: a draft is hidden, sent and viewed are answered, declined is a no-op, the rest are refused", () => {
    expect(portalQuoteAnswer("draft", "decline")).toEqual({ kind: "hidden" });
    expect(portalQuoteAnswer(null, "decline")).toEqual({ kind: "hidden" });
    expect(portalQuoteAnswer("sent", "decline")).toEqual({ kind: "answer", to: "declined" });
    expect(portalQuoteAnswer("viewed", "decline")).toEqual({ kind: "answer", to: "declined" });
    expect(portalQuoteAnswer("declined", "decline")).toEqual({ kind: "already", status: "declined" });
    for (const s of ["approved", "converted", "expired"]) {
      expect(portalQuoteAnswer(s, "decline"), s).toEqual({ kind: "refused", code: "not_declinable", status: s });
    }
  });

  it("approve: a draft is hidden, sent and viewed are answered, approved is a no-op, the rest are refused", () => {
    expect(portalQuoteAnswer("draft", "approve")).toEqual({ kind: "hidden" });
    expect(portalQuoteAnswer("sent", "approve")).toEqual({ kind: "answer", to: "approved" });
    expect(portalQuoteAnswer("viewed", "approve")).toEqual({ kind: "answer", to: "approved" });
    expect(portalQuoteAnswer("approved", "approve")).toEqual({ kind: "already", status: "approved" });
    for (const s of ["declined", "expired", "converted"]) {
      expect(portalQuoteAnswer(s, "approve"), s).toEqual({ kind: "refused", code: "not_approvable", status: s });
    }
  });
});

describe("portalQuoteDepositOnFile: money that stops an online decline", () => {
  it("is false only when nothing is paid and nothing is clearing", () => {
    expect(portalQuoteDepositOnFile(0, 0)).toBe(false);
    expect(portalQuoteDepositOnFile(1, 0)).toBe(true);
    expect(portalQuoteDepositOnFile(0, 1)).toBe(true);
    expect(portalQuoteDepositOnFile("2500", 0)).toBe(true);
  });

  it("fails closed on a figure it cannot read", () => {
    expect(portalQuoteDepositOnFile(Number.NaN, 0)).toBe(true);
    expect(portalQuoteDepositOnFile(0, undefined)).toBe(true);
    expect(portalQuoteDepositOnFile(Number.POSITIVE_INFINITY, 0)).toBe(true);
  });
});

describe("portalQuoteListGroup: where the portal's quote list files a quote (QT-23)", () => {
  it("a declined quote gets its own section instead of Awaiting Response", () => {
    expect(portalQuoteListGroup("declined")).toBe("declined");
    expect(portalQuoteListGroup("sent")).toBe("awaiting");
    expect(portalQuoteListGroup("viewed")).toBe("awaiting");
    expect(portalQuoteListGroup("approved")).toBe("approved");
    expect(portalQuoteListGroup("converted")).toBe("converted");
    expect(portalQuoteListGroup("accepted")).toBe("converted");
    expect(portalQuoteListGroup("expired")).toBe("archived");
    expect(portalQuoteListGroup("rejected")).toBe("archived");
    expect(portalQuoteListGroup("archived")).toBe("archived");
    expect(portalQuoteListGroup("DECLINED")).toBe("declined");
    expect(portalQuoteListGroup(null)).toBe("awaiting");
  });
});
