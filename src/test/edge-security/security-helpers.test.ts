import { describe, expect, it } from "vitest";
import { constantTimeEqual } from "../../../supabase/functions/_shared/secret.ts";
import {
  collectRecipientsOnFile,
  isRecipientOnFile,
  normalizeEmail,
  normalizeUsPhone,
} from "../../../supabase/functions/_shared/recipients.ts";
import {
  applySmsOptOutTag,
  classifySmsConsentKeyword,
  isCustomerSmsOptedOut,
  SMS_OPT_OUT_TAG,
} from "../../../supabase/functions/_shared/sms-consent.ts";

describe("constantTimeEqual", () => {
  it("returns true for identical non-empty strings", () => {
    expect(constantTimeEqual("super-secret-token", "super-secret-token")).toBe(true);
  });

  it("returns false for mismatched strings, different lengths, or empty values", () => {
    expect(constantTimeEqual("secret-a", "secret-b")).toBe(false);
    expect(constantTimeEqual("short", "longer-secret")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(false);
    expect(constantTimeEqual(null, "secret")).toBe(false);
    expect(constantTimeEqual("secret", undefined)).toBe(false);
  });
});

describe("recipients on file", () => {
  it("normalizes valid emails and US phones", () => {
    expect(normalizeEmail("  Jane@Example.COM ")).toBe("jane@example.com");
    expect(normalizeEmail("not-an-email")).toBeNull();
    expect(normalizeUsPhone("(555) 234-5678")).toBe("+15552345678");
    expect(normalizeUsPhone("+1 555-234-5678")).toBe("+15552345678");
    expect(normalizeUsPhone("12345")).toBeNull();
  });

  it("allows customer and contact recipients on file and rejects arbitrary off-file targets", () => {
    const onFile = collectRecipientsOnFile(
      { email: "Owner@Pool.Test", phone: "555-111-2222", alt_phone: "1-555-333-4444" },
      [{ email: "spouse@pool.test", phone: "(555) 999-0000" }],
    );

    expect(isRecipientOnFile("email", "owner@pool.test", onFile)).toBe(true);
    expect(isRecipientOnFile("email", "SPOUSE@POOL.TEST", onFile)).toBe(true);
    expect(isRecipientOnFile("email", "attacker@evil.test", onFile)).toBe(false);

    expect(isRecipientOnFile("phone", "(555) 111-2222", onFile)).toBe(true);
    expect(isRecipientOnFile("phone", "+15553334444", onFile)).toBe(true);
    expect(isRecipientOnFile("phone", "5559990000", onFile)).toBe(true);
    expect(isRecipientOnFile("phone", "+15558887777", onFile)).toBe(false);
  });
});

describe("sms consent keyword handling", () => {
  it("detects standard opt-out and opt-in keywords with punctuation and casing", () => {
    expect(classifySmsConsentKeyword("STOP")).toEqual({ action: "opt_out", keyword: "STOP" });
    expect(classifySmsConsentKeyword("  unsubscribe!  ")).toEqual({ action: "opt_out", keyword: "UNSUBSCRIBE" });
    expect(classifySmsConsentKeyword("Quit.")).toEqual({ action: "opt_out", keyword: "QUIT" });
    expect(classifySmsConsentKeyword("start")).toEqual({ action: "opt_in", keyword: "START" });
    expect(classifySmsConsentKeyword("UNSTOP")).toEqual({ action: "opt_in", keyword: "UNSTOP" });
  });

  it("ignores normal conversational messages", () => {
    expect(classifySmsConsentKeyword("Please stop by after 2pm")).toBeNull();
    expect(classifySmsConsentKeyword("Start with the spa please")).toBeNull();
    expect(classifySmsConsentKeyword("")).toBeNull();
    expect(classifySmsConsentKeyword(null)).toBeNull();
  });

  it("adds and removes sms_opt_out tag idempotently", () => {
    const optedOut = applySmsOptOutTag(["vip"], "opt_out");
    expect(optedOut).toEqual(["vip", SMS_OPT_OUT_TAG]);
    expect(applySmsOptOutTag(optedOut, "opt_out")).toEqual(["vip", SMS_OPT_OUT_TAG]);
    expect(isCustomerSmsOptedOut(optedOut)).toBe(true);

    const optedIn = applySmsOptOutTag(optedOut, "opt_in");
    expect(optedIn).toEqual(["vip"]);
    expect(isCustomerSmsOptedOut(optedIn)).toBe(false);
  });
});
