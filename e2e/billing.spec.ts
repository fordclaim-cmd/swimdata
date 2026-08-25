import { test, expect } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";

/**
 * Settings → Billing and Settings → Payments.
 *
 * Two separate money flows that are easy to conflate:
 *   Billing  — the pool company paying US for their subscription (platform account)
 *   Payments — a homeowner paying THE POOL COMPANY (their connected account)
 *
 * Mixing them is not a cosmetic error. Before Stripe Connect existed here, every
 * tenant's customer payments would have landed in the platform account.
 */

// Headings are matched with .first(): on mobile the section name appears twice,
// as the MobileHeader <h1> and again as the panel's own <h2>. Both are correct
// chrome, so the assertion is "the panel is on screen", not "exactly one node
// says Billing".
test.describe("settings → billing", () => {
  test("opens via ?tab=billing, which is where Stripe redirects back to", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/settings?tab=billing");
    await settle(signedIn);

    // Checkout and the billing portal both return to /settings?tab=billing.
    // Before Settings honoured `?tab`, a customer who had just paid landed on
    // Company Settings with no sign anything had happened.
    await expect(signedIn.getByRole("heading", { name: /^billing$/i }).first()).toBeVisible({ timeout: 15_000 });
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
  });

  test("reads plan and usage from v_company_usage", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/settings?tab=billing");
    await settle(signedIn);

    const usage = net.forResource("v_company_usage");
    expect(usage.length, "billing did not query v_company_usage").toBeGreaterThan(0);
    // The view is fenced to the caller's own tenant. A 4xx would mean the fence
    // broke; the fence itself is asserted server-side, not here.
    expect(usage.every((c) => c.status < 400), net.failures().join("\n")).toBe(true);
  });

  test("shows pool usage against the plan cap", async ({ signedIn }) => {
    await signedIn.goto("/settings?tab=billing");
    await settle(signedIn);

    // Pools is the metered unit — it decides both the bill and the cap, so it
    // has to be on screen. Deactivated pools are excluded from that count.
    //
    // Scoped to <main> and filtered to what is actually visible: on mobile the
    // bottom nav also has a "Pools" label, and it sorts first in the DOM, so a
    // bare .first() asserted on a hidden nav item and never looked at billing.
    const poolsLabel = signedIn.locator("main").getByText(/^pools$/i).filter({ visible: true });
    await expect(poolsLabel.first()).toBeVisible({ timeout: 15_000 });

    // And the number beside it, which is the part that decides the bill.
    await expect(
      signedIn.locator("main").getByText(/^\s*\d+\s*\/\s*\d+\s*$/).filter({ visible: true }).first(),
      "pool usage should read as used / limit",
    ).toBeVisible({ timeout: 15_000 });
  });

  test("checkout stays unavailable rather than erroring when unconfigured", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/settings?tab=billing");
    await settle(signedIn);

    // With no STRIPE_PRICE_* secrets the edge function answers 503 "Billing is
    // not configured yet", which the tab surfaces as a notice. An unconfigured
    // install is the normal state of a fresh deployment, not a crash — so the
    // page itself must still render.
    await expect(signedIn.getByRole("heading", { name: /^billing$/i }).first()).toBeVisible();
  });
});

test.describe("settings → payments (Stripe Connect)", () => {
  test("offers Connect onboarding when no account is linked", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/settings?tab=payments");
    await settle(signedIn);

    await expect(signedIn.getByRole("heading", { name: /^payments$/i }).first()).toBeVisible({ timeout: 15_000 });

    // Either the connect prompt (not yet onboarded) or an active state. Both are
    // valid; a blank panel is not.
    const prompt = signedIn.getByRole("button", { name: /connect with stripe/i });
    const active = signedIn.getByText(/accepting card payments/i);
    await expect(prompt.or(active).first()).toBeVisible({ timeout: 15_000 });

    expect(net.failures(), net.failures().join("\n")).toEqual([]);
  });

  test("states plainly that no platform fee is taken", async ({ signedIn }) => {
    await signedIn.goto("/settings?tab=payments");
    await settle(signedIn);

    // A deliberate product promise, and a competitive one. If it ever stops
    // being true this test should fail loudly rather than the copy quietly
    // drifting out of line with what Stripe is actually charging.
    await expect(signedIn.getByText(/does not take a percentage/i)).toBeVisible({ timeout: 15_000 });
  });

  test("billing and payments are distinct screens", async ({ signedIn }) => {
    await signedIn.goto("/settings?tab=billing");
    await settle(signedIn);
    await expect(signedIn.getByRole("heading", { name: /^billing$/i }).first()).toBeVisible({ timeout: 15_000 });

    await signedIn.goto("/settings?tab=payments");
    await settle(signedIn);
    await expect(signedIn.getByRole("heading", { name: /^payments$/i }).first()).toBeVisible({ timeout: 15_000 });

    // Guards against a future refactor merging them: one is money going out to
    // us, the other is money coming in to the customer, and they settle into
    // different Stripe accounts.
    await expect(signedIn.getByRole("heading", { name: /^billing$/i }).first()).toBeHidden();
  });
});
