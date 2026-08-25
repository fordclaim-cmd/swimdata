import { test as base, expect, type Page } from "@playwright/test";

/**
 * Signed-in fixtures for the E2E suite.
 *
 * CREDENTIALS NEVER APPEAR IN THIS REPO. They come from .env.local (gitignored)
 * and are read here only to type them into the login form. Nothing logs them,
 * and `maskCredential` scrubs them from any assertion message, because a failing
 * test's output is the most common way a password ends up in a CI log.
 *
 * The test account is deliberately scoped to the DEMO tenant. A suite that
 * creates and deletes work orders should never be pointed at the account a real
 * pool company runs its business from.
 */

export interface TestCreds {
  email: string;
  password: string;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(
      `${name} is not set.\n\n` +
        `Create .env.local (it is gitignored) with:\n` +
        `  E2E_EMAIL=e2e@onepolerapp.com\n` +
        `  E2E_PASSWORD=<the password you set in the Supabase dashboard>\n\n` +
        `See e2e/README.md for the one-time setup.`,
    );
  }
  return v;
}

export function getCreds(): TestCreds {
  return { email: required("E2E_EMAIL"), password: required("E2E_PASSWORD") };
}

/** Replaces the password anywhere it might surface in a message. */
export function maskCredential(text: string): string {
  const pw = process.env.E2E_PASSWORD;
  return pw ? text.split(pw).join("********") : text;
}

/**
 * Signs in through the real form rather than injecting a session.
 *
 * Deliberate: the login path is itself a thing that breaks, and a suite that
 * skips it would have missed the auth regressions this project has already had.
 */
export async function login(page: Page, creds: TestCreds = getCreds()): Promise<void> {
  await page.goto("/auth");

  await page.locator("#username").fill(creds.email);
  await page.locator("#password").fill(creds.password);
  await page.getByRole("button", { name: /continue|signing in/i }).click();

  // Either we land in the app, or the form reports why not. Waiting on both
  // turns "timed out after 45s" into an actual error message.
  const landed = page.waitForURL((url) => !url.pathname.startsWith("/auth"), { timeout: 20_000 });
  const failed = page.getByTestId("login-error").waitFor({ state: "visible", timeout: 20_000 });

  const outcome = await Promise.race([
    landed.then(() => "ok" as const).catch(() => "timeout" as const),
    failed.then(() => "error" as const).catch(() => "timeout" as const),
  ]);

  if (outcome === "error") {
    const msg = (await page.getByTestId("login-error").textContent()) ?? "unknown";
    throw new Error(maskCredential(`Login failed for ${creds.email}: ${msg}`));
  }
  if (outcome === "timeout") {
    throw new Error(
      maskCredential(
        `Login neither succeeded nor reported an error for ${creds.email}. ` +
          `Still at ${page.url()}.`,
      ),
    );
  }
}

/** `test` with the app already signed in. */
export const test = base.extend<{ signedIn: Page }>({
  signedIn: async ({ page }, use) => {
    await login(page);
    await use(page);
  },
});

export { expect };
