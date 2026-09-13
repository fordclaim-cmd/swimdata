// Playwright's fixture API takes a callback whose second argument is named
// `use`, and eslint-plugin-react-hooks matches on the NAME: every fixture in
// this file is reported as a hook called outside a component. There is no
// React here at all. The three pre-existing false positives were carried in
// scripts/lint-baseline.json; adding a fourth fixture would have grown that
// baseline, which is the one thing the ratchet exists to prevent -- so the
// rule is switched off for this file instead of the noise being pinned.
/* eslint-disable react-hooks/rules-of-hooks */
import { test as base, expect, type Page, type BrowserContext } from "@playwright/test";

/**
 * Signed-in fixtures for the E2E suite.
 *
 * CREDENTIALS NEVER APPEAR IN THIS REPO. They come from .env.local (gitignored)
 * and are read here only to type them into the login form. Nothing logs them,
 * and `maskCredential` scrubs every one of them from any assertion message,
 * because a failing test's output is the most common way a password ends up in
 * a CI log.
 *
 * Three of them differ by ROLE, because role is the thing most worth testing
 * and cannot be faked from the client: the app resolves it server-side from the
 * user_roles view. "An admin can see every technician's route" and "a
 * technician cannot reach billing" are only meaningful when a real session of
 * that role asks. All three live in the same test tenant.
 *
 * The fourth differs by TENANT, not by role. `noConnect` is an owner in a
 * second company that has never completed Stripe Connect onboarding, and it
 * exists for exactly one reason: to keep proving that a tenant without a
 * connected account cannot charge a homeowner's card. The main test tenant
 * finished onboarding on 2026-08-27, which silently retired the whole
 * fail-closed half of e2e/money.spec.ts -- six tests skipped themselves and the
 * single most important money assertion in the suite stopped running. A state
 * the suite depends on cannot be a state somebody can click away in the Stripe
 * dashboard, so it gets its own tenant. See e2e/provision-test-no-connect.sql.
 *
 * Every one of them is scoped to a test tenant. A suite that creates and
 * deletes work orders should never be pointed at the account a real pool
 * company runs its business from.
 */

/**
 * The seeded accounts. `owner`/`tech`/`manager` share one tenant and differ by
 * role (e2e/provision-test-staff.sql); `noConnect` is an owner in a SEPARATE,
 * never-onboarded tenant (e2e/provision-test-no-connect.sql).
 */
export type TestRole = "owner" | "tech" | "manager" | "noConnect";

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
  // Same role as `owner`, deliberately. What differs is the company behind it:
  // one with stripe_connect_account_id still null. Owner, because connecting a
  // Stripe account is owner-only (connect-onboarding pins roles:['owner']), so
  // any lesser role would be refused by authorization before it ever reached
  // the Connect gate the money tests are about.
  noConnect: {
    emailVar: "E2E_NOCONNECT_EMAIL",
    passwordVar: "E2E_NOCONNECT_PASSWORD",
    companyRole: "owner",
    appRole: "admin",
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
  /**
   * Owner of a tenant that has NOT completed Stripe Connect onboarding.
   *
   * Every fail-closed money assertion runs here. Skips when not set up — and
   * e2e/money.spec.ts carries a canary that FAILS in that case, because a
   * silent skip is exactly how this coverage went missing the first time.
   */
  signedInWithoutConnect: Page;
}

/**
 * The tech and manager fixtures SKIP rather than fail when their account has no
 * credentials. Those two accounts are optional setup, and a suite that goes red
 * because someone has not created them yet teaches people to ignore red.
 */
/**
 * OFF BY DEFAULT. Set E2E_EXTEND_EXPIRED_TRIAL=1 to use it.
 *
 * The e2e tenant is a trialing company. When its trial lapses, PlanGate
 * replaces the whole app with the paywall and every spec fails on it, which
 * says nothing about the feature under test. PlanGate is a client-only gate:
 * no RLS policy reads trial state. So this rewrites the tenant's `companies`
 * row IN THE TEST BROWSER ONLY, pushing an already-lapsed trial_ends_at 30
 * days out. Nothing in the database changes, and a run without the flag still
 * fails loudly on the paywall, which is the signal that the tenant needs
 * extending (see e2e/README.md).
 */
const trialStubbed = new WeakSet<BrowserContext>();
export async function extendExpiredTrial(context: BrowserContext): Promise<void> {
  if (process.env.E2E_EXTEND_EXPIRED_TRIAL !== "1" || trialStubbed.has(context)) return;
  trialStubbed.add(context);
  await context.route(/\/rest\/v1\/companies(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    // A page that navigates or closes mid-fetch disposes the request; that is
    // the test moving on, not a failure, so the handler just stops.
    const response = await route.fetch().catch(() => null);
    if (!response) return;
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return route.fulfill({ response }).catch(() => undefined);
    }
    const extend = (row: Record<string, unknown> | null) =>
      row &&
      row.status === "trialing" &&
      typeof row.trial_ends_at === "string" &&
      Date.parse(row.trial_ends_at) <= Date.now()
        ? { ...row, trial_ends_at: new Date(Date.now() + 30 * 86_400_000).toISOString() }
        : row;
    const patched = Array.isArray(body)
      ? body.map((r) => extend(r as Record<string, unknown>))
      : extend(body as Record<string, unknown> | null);
    return route.fulfill({ response, json: patched }).catch(() => undefined);
  });
}

export const test = base.extend<RoleFixtures>({
  // Every context -- the default one and the ones specs open themselves --
  // comes from browser.newContext, so the trial stub is applied there once.
  browser: [
    async ({ browser }, use) => {
      if (process.env.E2E_EXTEND_EXPIRED_TRIAL === "1") {
        const original = browser.newContext.bind(browser);
        browser.newContext = async (options) => {
          const context = await original(options);
          await extendExpiredTrial(context);
          return context;
        };
      }
      await use(browser);
    },
    { scope: "worker" },
  ],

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

  // Its own context for the same reason the two above have one: money.spec
  // pairs this session with the owner's in a single test, and two sessions in
  // one context means the second login lands on /auth already signed in and
  // never sees the form.
  signedInWithoutConnect: async ({ browser }, use, testInfo) => {
    testInfo.skip(
      !hasCreds("noConnect"),
      "No un-onboarded tenant configured — set E2E_NOCONNECT_EMAIL / E2E_NOCONNECT_PASSWORD and run e2e/provision-test-no-connect.sql. " +
        "Until then nothing proves a tenant without Stripe Connect cannot charge a homeowner.",
    );
    const context = await browser.newContext();
    const page = await context.newPage();
    await loginAs(page, "noConnect");
    await use(page);
    await context.close();
  },
});

export { expect };
