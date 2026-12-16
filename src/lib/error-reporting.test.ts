import { describe, it, expect } from "vitest";
import { isChunkLoadError, scrubSecretUrl } from "./error-reporting";

describe("isChunkLoadError", () => {
  it("detects vite dynamic import failures", () => {
    expect(isChunkLoadError(new Error("Failed to fetch dynamically imported module: /assets/x.js"))).toBe(true);
    expect(isChunkLoadError(new Error("error loading dynamically imported module"))).toBe(true);
  });

  it("does not treat real app crashes as offline chunk failures", () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false);
    expect(isChunkLoadError(new Error("Rendered more hooks than during the previous render."))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe("scrubSecretUrl", () => {
  it("redacts auth link credentials in the query and the hash, and leaves everything else", () => {
    expect(scrubSecretUrl("/email-confirmed?token_hash=abc123&type=signup")).toBe(
      "/email-confirmed?token_hash=[redacted]&type=signup",
    );
    expect(scrubSecretUrl("https://x.test/accept-invite#access_token=aaa&refresh_token=bbb&type=invite")).toBe(
      "https://x.test/accept-invite#access_token=[redacted]&refresh_token=[redacted]&type=invite",
    );
    expect(scrubSecretUrl("/auth?code=xyz")).toBe("/auth?code=[redacted]");
    expect(scrubSecretUrl("/customers?tab=active&my_token_hash=keep")).toBe("/customers?tab=active&my_token_hash=keep");
  });

  it("redacts path-segment bearer tokens for portal, visit report, and short links", () => {
    expect(scrubSecretUrl("/portal/tok_abc123?quote=q1")).toBe("/portal/[redacted]?quote=q1");
    expect(scrubSecretUrl("https://www.onepolerapp.com/portal/tok_abc123?invoice=i1&token=extra")).toBe(
      "https://www.onepolerapp.com/portal/[redacted]?invoice=i1&token=[redacted]",
    );
    expect(scrubSecretUrl("/r/visit/deadbeef1234")).toBe("/r/visit/[redacted]");
    expect(scrubSecretUrl("https://www.onepolerapp.com/r/visit/deadbeef1234#photos")).toBe(
      "https://www.onepolerapp.com/r/visit/[redacted]#photos",
    );
    expect(scrubSecretUrl("/go/shortToken99")).toBe("/go/[redacted]");
    expect(scrubSecretUrl("https://www.onepolerapp.com/go/shortToken99")).toBe(
      "https://www.onepolerapp.com/go/[redacted]",
    );
    expect(scrubSecretUrl("/customers/portal-settings")).toBe("/customers/portal-settings");
  });
});
