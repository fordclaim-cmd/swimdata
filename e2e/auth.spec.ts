import { test as base, expect } from "@playwright/test";
import { test, login, getCreds } from "./fixtures/auth";

/**
 * The login path itself.
 *
 * Worth its own spec because every other test depends on it: when auth breaks,
 * a suite without these tests reports twenty confusing failures instead of one
 * clear one.
 */

base("rejects a wrong password without signing in", async ({ page }) => {
  await page.goto("/auth");
  await page.locator("#username").fill("e2e-nobody@onepolerapp.test");
  await page.locator("#password").fill("definitely-not-the-password");
  await page.getByRole("button", { name: /continue/i }).click();

  await expect(page.getByTestId("login-error")).toBeVisible();
  // The important half: a failed login must not leave the app reachable.
  await expect(page).toHaveURL(/\/auth/);
});

base("keeps protected pages behind auth", async ({ page }) => {
  await page.goto("/routes/dashboard");
  // Unauthenticated users are bounced to /auth rather than shown an empty shell.
  await expect(page).toHaveURL(/\/auth/, { timeout: 15_000 });
});

test("signs in and lands in the app", async ({ signedIn }) => {
  await expect(signedIn).not.toHaveURL(/\/auth/);
  // A real session, not just a redirect: the app shell has to have rendered.
  // `body` is visible on every document there is, an error page included, so
  // it proved nothing; the sidebar nav exists only inside the signed-in shell.
  await expect(signedIn.locator("nav:visible").first()).toBeVisible({ timeout: 15_000 });
});

base("survives a reload without asking to log in again", async ({ page }) => {
  await login(page, getCreds());
  await page.reload();
  await expect(page).not.toHaveURL(/\/auth/);
});
