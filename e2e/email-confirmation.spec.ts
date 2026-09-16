import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures/auth";

/**
 * The "Confirm your email" link and the staff invite link, end to end in a real
 * browser, against the real Supabase project. No account is created: every
 * successful verification is answered in the browser, and the failure paths
 * use tokens that do not exist, which Supabase rejects without side effects.
 *
 * Until 2026-09-16 the confirmation link carried ?token_hash=…&type=signup to a
 * page that never read it, so a new owner who clicked "Confirm" was left
 * unconfirmed on the marketing home page. Invite links had the same problem on
 * /accept-invite.
 */

const FAKE_SESSION = {
  access_token: "e2e-not-a-real-token",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  refresh_token: "e2e-not-a-real-refresh-token",
  user: {
    id: "00000000-0000-4000-8000-000000000000",
    aud: "authenticated",
    role: "authenticated",
    email: "confirmed-owner@example.com",
    email_confirmed_at: new Date().toISOString(),
    app_metadata: {},
    user_metadata: { full_name: "Invited Tech" },
    created_at: new Date().toISOString(),
  },
};

/** Answers /verify in the browser and records what the page sent. */
async function answerVerify(page: Page, body: unknown, status = 200) {
  const sent: Array<Record<string, unknown>> = [];
  await page.route("**/auth/v1/verify**", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  return sent;
}

test.describe("email confirmation link", () => {
  test("waits for a press, verifies the token, thanks the person, and sends them to log in with their email filled in", async ({ page }) => {
    const sent = await answerVerify(page, FAKE_SESSION);
    let loggedOut = false;
    await page.route("**/auth/v1/logout**", async (route) => {
      loggedOut = true;
      await route.fulfill({ status: 204, body: "" });
    });

    await page.goto("/email-confirmed?token_hash=e2e-token-hash&type=signup");
    const confirm = page.getByRole("button", { name: "Confirm my email" });
    await expect(confirm).toBeVisible({ timeout: 20_000 });
    expect(new URL(page.url()).search, "the one-time token was left in the address bar").toBe("");
    // A mail filter that opens the link and runs the page's scripts gets this far and no further.
    await page.waitForTimeout(500);
    expect(sent, "the token was used before anyone pressed the button").toHaveLength(0);

    await confirm.click();
    await expect(page.getByRole("heading", { name: "Thanks for confirming your email" })).toBeVisible({ timeout: 20_000 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ token_hash: "e2e-token-hash", type: "signup" });
    await expect.poll(() => loggedOut, { message: "the verification session was not revoked" }).toBe(true);
    await expect(page).toHaveTitle(/^Email confirmed/);
    // The verification never became the app's session.
    const stored = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes("auth-token")));
    expect(stored).toEqual([]);

    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page).toHaveURL(/\/auth$/);
    await expect(page.locator("#username")).toHaveValue("confirmed-owner@example.com");
  });

  test("a used or expired link says so and offers login and a fresh link", async ({ page }) => {
    await page.goto("/email-confirmed?token_hash=e2e-this-token-does-not-exist&type=signup");
    await page.getByRole("button", { name: "Confirm my email" }).click({ timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "This link can't be used" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
    await expect(page.getByLabel("Need a new confirmation link?")).toBeVisible();
  });

  test("the first of a secure email change's two links says 'almost done'", async ({ page }) => {
    // The body GoTrue returns for the first half: a message, no user, no session.
    await answerVerify(page, { msg: "Confirmation link accepted. Please proceed to confirm link sent to the other email", code: 200 });
    await page.goto("/email-confirmed?token_hash=e2e-first-half&type=email_change");
    await page.getByRole("button", { name: "Confirm email change" }).click({ timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "Almost done" })).toBeVisible({ timeout: 20_000 });
  });

  for (const legacy of ["/", "/auth", "/profile"]) {
    test(`a link already sent to ${legacy} still reaches the confirmation page with its token`, async ({ page }) => {
      const sent = await answerVerify(page, { code: 403, error_code: "otp_expired", msg: "Email link is invalid or has expired" }, 403);
      await page.goto(`${legacy}?token_hash=e2e-legacy-${legacy.replace(/\W/g, "") || "root"}&type=signup`);
      await expect(page).toHaveURL(/\/email-confirmed/, { timeout: 20_000 });
      await page.getByRole("button", { name: "Confirm my email" }).click({ timeout: 20_000 });
      await expect(page.getByRole("heading", { name: "This link can't be used" })).toBeVisible({ timeout: 20_000 });
      expect(sent[0], "the token did not survive the redirect").toMatchObject({
        token_hash: `e2e-legacy-${legacy.replace(/\W/g, "") || "root"}`,
        type: "signup",
      });
    });
  }

  test("an old /auth link opened by someone already signed in still reaches the confirmation page", async ({ signedIn: page }) => {
    await page.goto("/auth?token_hash=e2e-signed-in-legacy&type=signup");
    await expect(page.getByRole("button", { name: "Confirm my email" })).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/email-confirmed$/);
  });

  test("a password-reset link is not captured by the confirmation page", async ({ page }) => {
    await page.goto("/reset-password?token_hash=e2e-this-token-does-not-exist&type=recovery");
    await page.waitForLoadState("load");
    await expect(page).toHaveURL(/\/reset-password/);
    await expect(page.getByRole("button", { name: "Confirm my email" })).toHaveCount(0);
  });
});

test.describe("staff invite link", () => {
  test("waits for Accept, verifies the invite token, and opens the set-password form", async ({ page }) => {
    const sent = await answerVerify(page, FAKE_SESSION);
    // Anything the signed-in form reads must not reach real data with a fake token.
    await page.route("**/rest/v1/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }));

    await page.goto("/accept-invite?token_hash=e2e-invite-hash&type=invite");
    const accept = page.getByRole("button", { name: "Accept invitation" });
    await expect(accept).toBeVisible({ timeout: 20_000 });
    expect(new URL(page.url()).search).toBe("");
    expect(sent).toHaveLength(0);

    await accept.click();
    await expect(page.getByRole("heading", { name: "Welcome to the team!" })).toBeVisible({ timeout: 20_000 });
    expect(sent[0]).toMatchObject({ token_hash: "e2e-invite-hash", type: "invite" });
    await expect(page.locator('input[type="email"]')).toHaveValue("confirmed-owner@example.com");
  });

  test("a used invite link says so", async ({ page }) => {
    await page.goto("/accept-invite?token_hash=e2e-this-invite-does-not-exist&type=invite");
    await page.getByRole("button", { name: "Accept invitation" }).click({ timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "Link no longer valid" })).toBeVisible({ timeout: 20_000 });
  });
});
