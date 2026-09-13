import type { Page } from "@playwright/test";
import { test as base, expect } from "./fixtures/auth";
import { settle } from "./fixtures/network";

/**
 * The iOS app, driven as far as it can be without a Mac.
 *
 * Runs only under the `ios` project: WebKit, an iPhone 15 profile, and
 * Capacitor told it is running on iOS. Capacitor reads
 * `window.CapacitorCustomPlatform` before anything else, so with
 * `{ name: "ios" }` there, `Capacitor.getPlatform()` answers "ios",
 * `isNativePlatform()` answers true, and every `isNative()` branch in the app
 * takes its iOS side. Plugins fall back to their web implementations, which
 * is the honest limit of this file: it proves what the shell SHOWS and where
 * it ROUTES, not that a camera, a keychain or a background upload works on a
 * device. Those need Xcode.
 *
 * The rules pinned here come from
 * docs/superpowers/specs/2026-09-04-ios-capacitor-polish-design.md: the iOS
 * build is login-only, offers no signup, no subscription purchase, no billing
 * portal and no Google sign-in (App Store 3.1.1, 5.1.1(v), 4.8).
 */

const COMPANIES = /\/rest\/v1\/companies(\?|$)/;
const NATIVE_PLAN_NOTICE = "Manage your plan from a computer at onepolerapp.com";
/** A web plugin that has no browser implementation says so; on a device the native plugin answers. */
const EMULATION_ONLY = /not implemented/i;

const test = base.extend({
  browser: [
    async ({ browser }, use) => {
      const original = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const context = await original(options);
        await context.addInitScript(() => {
          (window as unknown as { CapacitorCustomPlatform: unknown }).CapacitorCustomPlatform = {
            name: "ios",
            plugins: {},
          };
        });
        return context;
      };
      await use(browser);
    },
    { scope: "worker" },
  ],
});

function collectErrors(page: Page) {
  const real: string[] = [];
  const emulationOnly: string[] = [];
  page.on("pageerror", (e) => (EMULATION_ONLY.test(e.message) ? emulationOnly : real).push(e.message));
  return { real, emulationOnly };
}

/** Rewrites the tenant's companies row as seen by this page only. Nothing is written. */
async function forceTrial(page: Page, endsInDays: number) {
  await page.route(COMPANIES, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    // Navigating away mid-fetch disposes the request; the handler just stops.
    const response = await route.fetch().catch(() => null);
    if (!response) return;
    const body = await response.json().catch(() => null);
    const set = (row: Record<string, unknown> | null) =>
      row
        ? { ...row, status: "trialing", trial_ends_at: new Date(Date.now() + endsInDays * 86_400_000).toISOString() }
        : row;
    await route
      .fulfill({ response, json: Array.isArray(body) ? body.map((r) => set(r)) : set(body) })
      .catch(() => undefined);
  });
}

async function requireApp(page: Page) {
  const paywalled = await page
    .getByText("Your free trial has ended")
    .isVisible({ timeout: 3_000 })
    .catch(() => false);
  if (paywalled) {
    throw new Error(
      "The e2e tenant's trial has lapsed, so the app is behind the paywall. Extend the tenant " +
        "(e2e/README.md) or run with E2E_EXTEND_EXPIRED_TRIAL=1.",
    );
  }
}

test.describe("iOS app shell", () => {
  test("boots as the iOS platform and sends a signed-out phone straight to login", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/");
    await expect(page).toHaveURL(/\/auth$/);
    const platform = await page.evaluate(() => {
      const cap = (window as unknown as { Capacitor?: { getPlatform(): string; isNativePlatform(): boolean } }).Capacitor;
      return { platform: cap?.getPlatform(), native: cap?.isNativePlatform() };
    });
    expect(
      platform,
      "Capacitor did not take the iOS platform, so nothing in this file is exercising the iOS branches",
    ).toEqual({ platform: "ios", native: true });
    expect(errors.real, errors.real.join("\n")).toEqual([]);
  });

  test("login is the only door: no signup, no Google, no pricing", async ({ page }) => {
    await page.goto("/auth");
    await expect(page.locator("#username")).toBeVisible();
    await expect(page.locator('a[href="/signup"]')).toHaveCount(0);
    await expect(page.getByText(/create an account|get started/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /google/i })).toHaveCount(0);
    for (const path of ["/signup", "/pricing"]) {
      await page.goto(path);
      await expect(page, `${path} is reachable inside the iOS app`).toHaveURL(/\/auth$/);
    }
  });

  test("a technician opens the app onto today's route, with the phone tab bar", async ({ signedInAsTech: page }) => {
    const errors = collectErrors(page);
    await page.goto("/");
    await expect(page).toHaveURL(/\/my-routes/, { timeout: 20_000 });
    await requireApp(page);
    const bar = page.locator("nav.fixed.bottom-0");
    await expect(bar).toBeVisible();
    await expect(bar.getByRole("button", { name: /route/i })).toBeVisible();
    await expect(bar.getByRole("button", { name: /^settings$/i })).toHaveCount(0);
    // The all-photos library is an office tool; a technician on the phone is sent back to the route.
    await page.goto("/photos");
    await expect(page).toHaveURL(/\/my-routes/);
    expect(errors.real, errors.real.join("\n")).toEqual([]);
  });

  test("a trialing owner sees the countdown but no way to buy", async ({ signedIn: page }) => {
    await forceTrial(page, 2);
    await page.goto("/home");
    await expect(page.getByText(/free trial ends in/i)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("link", { name: /choose a plan/i })).toHaveCount(0);
    await expect(page.locator('a[href="/pricing"], a[href*="tab=billing"]')).toHaveCount(0);

    await page.goto("/settings?tab=billing");
    await expect(page.getByText(NATIVE_PLAN_NOTICE)).toBeVisible({ timeout: 20_000 });
    await expect(
      page.getByRole("button", { name: /manage payment|choose|upgrade|checkout|subscribe|stripe/i }),
    ).toHaveCount(0);
  });

  test("the paywall on iOS offers no checkout, and still lets the person sign out", async ({ signedIn: page }) => {
    await forceTrial(page, -1);
    await page.goto("/home");
    await expect(page.getByText("Your free trial has ended")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: /starter|growth|stripe|\$/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /compare plans/i })).toHaveCount(0);
    await expect(page.getByText(NATIVE_PLAN_NOTICE)).toBeVisible();
    await page.getByRole("button", { name: /sign out/i }).click();
    await expect(page).toHaveURL(/\/auth$/, { timeout: 20_000 });
  });

  test("no screen scrolls sideways on the smallest supported iPhone", async ({ signedIn: page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    const offenders: string[] = [];
    for (const path of [
      "/home",
      "/my-routes",
      "/schedule",
      "/customers",
      "/pools",
      "/requests",
      "/quotes",
      "/jobs",
      "/invoices",
      "/payments",
      "/expenses",
      "/tasks",
      "/routes/dashboard",
      "/settings",
    ]) {
      await page.goto(path);
      await settle(page, 8_000);
      if (path === "/home") await requireApp(page);
      const widths = await page.evaluate(() => {
        const main = document.querySelector<HTMLElement>(".app-main");
        return {
          doc: document.documentElement.scrollWidth,
          main: main ? main.scrollWidth - main.clientWidth : 0,
          view: window.innerWidth,
        };
      });
      if (widths.doc > widths.view + 1 || widths.main > 1) {
        offenders.push(`${path}: page ${widths.doc}px in a ${widths.view}px screen, main overflows by ${widths.main}px`);
      }
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  test("losing signal says so, and the banner clears when it comes back", async ({ signedInAsTech: page }) => {
    await page.goto("/my-routes");
    await settle(page, 8_000);
    await requireApp(page);
    const tech = page.context();
    await tech.setOffline(true);
    await expect(page.getByText(/^Offline/)).toBeVisible({ timeout: 15_000 });
    await tech.setOffline(false);
    await expect(page.getByText(/^Offline/)).toHaveCount(0, { timeout: 15_000 });
  });

  test("Stripe links open through the in-app browser, not a dead tab", async ({ signedIn: page }) => {
    await page.goto("/settings?tab=online-payments");
    await requireApp(page);
    const opened = page.waitForEvent("popup", { timeout: 15_000 });
    await page.getByText("Card payment limits").click();
    const popup = await opened;
    expect(popup.url()).toContain("dashboard.stripe.com");
    await popup.close();
  });
});
