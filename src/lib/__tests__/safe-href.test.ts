import { describe, it, expect } from "vitest";
import {
  isSafeExternalUrl,
  safeHref,
  safeMailto,
  safeOpenExternal,
} from "../safe-href";

describe("isSafeExternalUrl", () => {
  it("accepts https stripe/google/supabase hosts", () => {
    expect(isSafeExternalUrl("https://checkout.stripe.com/c/pay/x")).toBe(true);
    expect(isSafeExternalUrl("https://abc.supabase.co/storage/v1/object/sign/x")).toBe(true);
    expect(isSafeExternalUrl("https://customer-stories.google.com/y")).toBe(true);
  });
  it("rejects non-https and unknown hosts", () => {
    expect(isSafeExternalUrl("http://checkout.stripe.com/x")).toBe(false);
    expect(isSafeExternalUrl("https://evil.example.com/x")).toBe(false);
  });
  it("rejects javascript:, data:, and garbage", () => {
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("data:text/html,<script>")).toBe(false);
    expect(isSafeExternalUrl("not a url")).toBe(false);
    expect(isSafeExternalUrl(null)).toBe(false);
    expect(isSafeExternalUrl(undefined)).toBe(false);
    expect(isSafeExternalUrl(42)).toBe(false);
    expect(isSafeExternalUrl("")).toBe(false);
  });
  it("rejects absurdly long urls", () => {
    expect(isSafeExternalUrl("https://a.stripe.com/" + "x".repeat(3000))).toBe(false);
  });
});

describe("safeHref", () => {
  it("allows http(s), mailto, tel", () => {
    expect(safeHref("https://x.com/a") ).toBe("https://x.com/a");
    expect(safeHref("mailto:bob@x.com")).toBe("mailto:bob@x.com");
    expect(safeHref("tel:+15551234")).toBe("tel:+15551234");
  });
  it("normalizes scheme tricks", () => {
    // URL parser strips control chars — this must not survive as javascript:
    const out = safeHref("java\tscript:alert(1)");
    expect(out).toBeUndefined();
  });
  it("rejects javascript:/data:/relative junk", () => {
    expect(safeHref("javascript:alert(document.cookie)")).toBeUndefined();
    expect(safeHref("data:text/html;base64,PHNjcmlwdD4=")).toBeUndefined();
    expect(safeHref("/relative/path")).toBeUndefined();
    expect(safeHref("www.no-scheme.com")).toBeUndefined();
  });
});

describe("safeMailto", () => {
  it("builds clean mailto links", () => {
    expect(safeMailto("bob@x.com")).toBe("mailto:bob@x.com");
    expect(safeMailto("bob@x.com", "Hi there")).toBe(
      "mailto:bob@x.com?subject=Hi%20there"
    );
  });
  it("blocks header injection via ? and spaces", () => {
    expect(safeMailto("bob@x.com?bcc=evil@e.com")).toBeUndefined();
    expect(safeMailto('bob"@x.com')).toBeUndefined();
    expect(safeMailto("bob smith@x.com")).toBeUndefined();
  });
  it("rejects non-strings", () => {
    expect(safeMailto(undefined)).toBeUndefined();
  });
});

describe("safeOpenExternal", () => {
  it("does not throw on unsafe input", () => {
    expect(() => safeOpenExternal("javascript:alert(1)")).not.toThrow();
    expect(() => safeOpenExternal(undefined)).not.toThrow();
  });
});
