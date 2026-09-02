import { test as base, expect, type Page } from "@playwright/test";

/**
 * Signed-in fixtures for the E2E suite.
 *
 * CREDENTIALS NEVER APPEAR IN THIS REPO. They come from .env.local (gitignored)
 * and are read here only to type them into the login form. Nothing logs them,
 * and `maskCredential` scrubs every one of them from any assertion message,
 * because a failing test's output is the most common way a password ends up in
 * a CI log.
 *
 * Three accounts, because role is the thing most worth testing and cannot be
 * faked from the client: the app resolves it server-side from the user_roles
 * view. "An admin can see every technician's route" and "a technician cannot
 * reach billing" are only meaningful when a real session of that role asks.
 *
 * All three are scoped to the test tenant. A suite that creates and deletes
 * work orders should never be pointed at the account a real pool company runs
 * its business from.
 */

/** The three seeded roles. See e2e/provision-test-staff.sql. */
export type TestRole = "owner" | "tech" | "manager";

export interface TestCreds {
  email: string;
  password: string;
}

/**
 * How each role maps to env vars, and what the app reports for it.
 *
 * company_role is the database enum; `appRole` is what useAuth exposes after
 * the user_roles view translates it. They deliberately differ — there is no
 * "manager" in company_role, dispatcher fills that seat.
 */
const ACCOUNTS: Record<TestRole, {
  emailVar: string;
  passwordVar: string;
  companyRole: string;
  appRole: string;
}> = {
  owner: {
    emailVar: "E2E_EMAIL",
    passwordVar: "E2E_PASSWORD",
    companyRole: "owner",
    appRole: "admin",
  },
  tech: {
    emailVar: "E2E_TECH_EMAIL",
    passwordVar: "E2E_TECH_PASSWORD",
    companyRole: "tech",
    appRole: "agent",
  },
  manager: {
    emailVar: "E2E_MANAGER_EMAIL",
    passwordVar: "E2E_MANAGER_PASSWORD",
    companyRole: "dispatcher",
    appRole: "manager",
  },
};

export const roleInfo = (role: TestRole) => ACCOUNTS[role];

/** True when this role's account has been set up locally. */
export function hasCreds(role: TestRole): boolean {
  const a = ACCOUNTS[role];
  return !!process.env[a.emailVar] && !!process.env[a.passwordVar];
}

export function getCreds(role: TestRole = "owner"): TestCreds {
  const a = ACCOUNTS[role];
  const email = process.env[a.emailVar];
  const password = process.env[a.passwordVar];

  if (!email || !password) {
    throw new Error(
      `${a.emailVar} / ${a.passwordVar} are not set.\n\n` +
        `Create .env.local (it is gitignored) from .env.local.example and fill in\n` +
        `the password you set for this account in the Supabase dashboard.\n\n` +
        `See e2e/README.md for the one-time setup.`,
    );
  }
  return { email, password };
}

/**
 * Replaces every configured password anywhere it might surface in a message.
 *
 * All three, not just the owner's — a manager-role test that fails would
 * otherwise print the manager's password verbatim.
 */
export function maskCredential(text: string): string {
  let out = text;
  for (const a of Object.values(ACCOUNTS)) {
    const pw = process.env[a.passwordVar];
    if (pw) out = out.split(pw).join("********");
  }
  return out;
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

/** Sign in as any seeded role. */
export async function loginAs(page: Page, role: TestRole): Promise<void> {
  await login(page, getCreds(role));
}

interface RoleFixtures {
  /** Owner / admin. The default for most specs. */
  signedIn: Page;
  /** Technician — the field view. Skips when the account is not set up. */
  signedInAsTech: Page;
  /** Manager / dispatcher — runs the crew. Skips when not set up. */
  signedInAsManager: Page;
}

/**
 * The tech and manager fixtures SKIP rather than fail when their account has no
 * credentials. Those two accounts are optional setup, and a suite that goes red
 * because someone has not created them yet teaches people to ignore red.
 */
export const test = base.extend<RoleFixtures>({
  signedIn: async ({ page }, use) => {
    await login(page, getCreds("owner"));
    await use(page);
  },

  // The two staff-role fixtures open their OWN browser context, on purpose.
  // They used to share the one `page` with `signedIn`, so a test that asked
  // for both -- "the office can read it and the tech cannot" is exactly that
  // shape -- logged in as the owner first, then sent the tech to /auth. A
  // signed-in session on /auth is redirected straight back to /home, so
  // `#username` never rendered and the tech login timed out before a single
  // assertion ran. Two roles in one test are two sessions; they need two
  // contexts. A test that uses only one of these fixtures is unaffected.
  signedInAsTech: async ({ browser }, use, testInfo) => {
    testInfo.skip(
      !hasCreds("tech"),
      "No technician account configured — set E2E_TECH_EMAIL / E2E_TECH_PASSWORD and run e2e/provision-test-staff.sql",
    );
    const context = await browser.newContext();
    const page = await context.newPage();
    await loginAs(page, "tech");
    await use(page);
    await context.close();
  },

  signedInAsManager: async ({ browser }, use, testInfo) => {
    testInfo.skip(
      !hasCreds("manager"),
      "No manager account configured — set E2E_MANAGER_EMAIL / E2E_MANAGER_PASSWORD and run e2e/provision-test-staff.sql",
    );
    const context = await browser.newContext();
    const page = await context.newPage();
    await loginAs(page, "manager");
    await use(page);
    await context.close();
  },
});

export { expect };
