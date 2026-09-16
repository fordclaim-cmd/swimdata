import { describe, it, expect } from "vitest";
import {
  AuthEmailPayloadError,
  buildAuthEmailMessages,
  CONFIRMATION_TYPES,
} from "../../../supabase/functions/_shared/auth-email-messages";
import { CONFIRMATION_LINK_TYPES } from "@/lib/confirmation-links";

/**
 * The auth email hook's recipients and links. The "Confirm your email" link was
 * built here wrongly for months (to a page that never read the token), and the
 * email-change branch mailed the new address's token to the old address.
 */

const APP = "https://www.onepolerapp.com";

describe("auth email messages", () => {
  it("sends a signup confirmation to the one page that verifies it, on the redirect's origin", () => {
    const messages = buildAuthEmailMessages(
      {
        user: { email: "owner@pool.test" },
        email_data: { email_action_type: "signup", token_hash: "h s", token: "123456", redirect_to: "http://localhost:8080/email-confirmed" },
      },
      APP,
    );
    expect(messages).toEqual([
      {
        recipient: "owner@pool.test",
        confirmationUrl: "http://localhost:8080/email-confirmed?token_hash=h%20s&type=signup",
        token: "123456",
        email: "owner@pool.test",
        newEmail: undefined,
      },
    ]);
  });

  it("falls back to the app URL when redirect_to is missing or not a web address", () => {
    for (const redirect_to of [undefined, "capacitor://localhost/profile", "not a url"]) {
      const [message] = buildAuthEmailMessages(
        { user: { email: "owner@pool.test" }, email_data: { email_action_type: "signup", token_hash: "h", redirect_to } },
        `${APP}/`,
      );
      expect(message.confirmationUrl, String(redirect_to)).toBe(`${APP}/email-confirmed?token_hash=h&type=signup`);
    }
  });

  it("sends a secure email change to BOTH addresses, each with its own token", () => {
    const messages = buildAuthEmailMessages(
      {
        user: { email: "old@pool.test", new_email: "new@pool.test" },
        email_data: {
          email_action_type: "email_change",
          // Supabase's names are reversed for email_change.
          token: "111111",
          token_hash: "hash-for-new",
          token_new: "222222",
          token_hash_new: "hash-for-current",
          redirect_to: `${APP}/email-confirmed`,
        },
      },
      APP,
    );
    expect(messages).toHaveLength(2);
    expect(messages.find((m) => m.recipient === "new@pool.test")).toMatchObject({
      confirmationUrl: `${APP}/email-confirmed?token_hash=hash-for-new&type=email_change`,
      token: "111111",
      email: "old@pool.test",
      newEmail: "new@pool.test",
    });
    expect(messages.find((m) => m.recipient === "old@pool.test")).toMatchObject({
      confirmationUrl: `${APP}/email-confirmed?token_hash=hash-for-current&type=email_change`,
      token: "222222",
    });
  });

  it("sends a non-secure email change only to the new address, which is the one that must prove itself", () => {
    const messages = buildAuthEmailMessages(
      {
        user: { email: "old@pool.test", new_email: "new@pool.test" },
        email_data: { email_action_type: "email_change", token_hash: "hash-for-new" },
      },
      APP,
    );
    expect(messages.map((m) => m.recipient)).toEqual(["new@pool.test"]);
  });

  it("refuses an email change with no new address, and any email with no recipient", () => {
    expect(() =>
      buildAuthEmailMessages({ user: { email: "old@pool.test" }, email_data: { email_action_type: "email_change", token_hash: "h" } }, APP),
    ).toThrow(AuthEmailPayloadError);
    expect(() => buildAuthEmailMessages({ user: {}, email_data: { email_action_type: "signup", token_hash: "h" } }, APP)).toThrow(
      AuthEmailPayloadError,
    );
  });

  it("keeps recovery and invite links on their own pages", () => {
    const [recovery] = buildAuthEmailMessages(
      { user: { email: "a@pool.test" }, email_data: { email_action_type: "recovery", token_hash: "r", redirect_to: `${APP}/reset-password` } },
      APP,
    );
    expect(recovery.confirmationUrl).toBe(
      `${APP}/reset-password?token_hash=r&type=recovery&next=${encodeURIComponent(`${APP}/reset-password`)}`,
    );
    const [invite] = buildAuthEmailMessages(
      { user: { email: "a@pool.test" }, email_data: { email_action_type: "invite", token_hash: "i", redirect_to: `${APP}/accept-invite` } },
      APP,
    );
    expect(invite.confirmationUrl.startsWith(`${APP}/accept-invite?token_hash=i&type=invite`)).toBe(true);
  });

  it("agrees with the app about which link types the confirmation page owns", () => {
    expect([...CONFIRMATION_TYPES].sort()).toEqual([...CONFIRMATION_LINK_TYPES].sort());
    expect(CONFIRMATION_TYPES.has("email")).toBe(false);
  });
});
