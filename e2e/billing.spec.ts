import { test, expect } from "./fixtures/auth";
import { restSelect } from "./fixtures/api";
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
    // The view is fenced to the caller's own tenant by its own WHERE clause --
    // it is NOT security_invoker, so RLS does not apply to it. A 4xx would mean
    // the fence broke. The fence itself is asserted server-side by
    // supabase/tests/tenant_isolation.sql (assertions 10-12), and the
    // row-count half of it by the next test.
    expect(usage.every((c) => c.status < 400), net.failures().join("\n")).toBe(true);
  });

  test("shows pool usage the way this tenant's plan renders it", async ({ signedIn }) => {
    // READ BEFORE NAVIGATING. restSelect's first call in a worker observes the
    // project URL and anon key from a live request, and it does that by
    // navigating to /customers. Called after the panel was on screen it walked
    // the browser off the page mid-test, and every assertion below then failed
    // looking for a <main> that belongs to a different screen.
    const usageRows = (await restSelect(
      signedIn,
      "v_company_usage?select=plan,pool_limit,pool_count",
    )) as Array<{ plan: string; pool_limit: number | null; pool_count: number }>;
    // EXACTLY one. This view runs as its owner, not as the caller, so the only
    // thing between this tenant and every other tenant's plan is the WHERE in
    // its body. Taking rows[0] would pass with two rows and never say which
    // tenant it was looking at.
    expect(
      usageRows.length,
      `v_company_usage must return exactly the signed-in tenant's row, got ${usageRows.length}`,
    ).toBe(1);
    const [usage] = usageRows;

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
    //
    // This used to demand /^\d+\s*\/\s*\d+$/ — "used / limit" — which is only
    // one of the two shapes BillingTab renders. plan_pool_limit() returns NULL
    // for an uncapped plan and the screen then reads "1,420 · unlimited", so
    // the day the tenant moved onto Growth the assertion failed on a screen
    // that was working perfectly. A capped plan is not the general case; it is
    // one branch of two, and there is no reason to guess which one a deployment
    // is on when the same view the screen reads will say.
    //
    // The SHAPE is pinned, not the exact count. Pools are created and
    // deactivated in this tenant while the suite runs — the number moved by
    // over two hundred between two runs of this file — so an assertion on the
    // literal count races the data rather than testing the screen. Which of the
    // two shapes is rendered is the thing that was actually wrong, and that is
    // decided by the plan, which does not move under a test.
    const NUM = String.raw`\d{1,3}(?:,\d{3})*`;
    const expected =
      usage.pool_limit === null
        ? new RegExp(`^\\s*${NUM}\\s*·\\s*unlimited\\s*$`, "i")
        : new RegExp(`^\\s*${NUM}\\s*/\\s*${NUM}\\s*$`);

    // Read from the row rather than searched for across <main>: a bare text
    // search reports "element(s) not found" and leaves you guessing what the
    // screen actually said. Anchoring on the "Pools" label puts the real text
    // in the failure message.
    const usageRow = signedIn
      .locator("main")
      .getByText(/^pools$/i)
      .filter({ visible: true })
      .first()
      .locator("xpath=..");
    const shown = (await usageRow.innerText()).replace(/\s+/g, " ").trim();
    const value = shown.replace(/^pools\s*/i, "");

    expect(
      value,
      `on plan "${usage.plan}" (pool_limit ${usage.pool_limit ?? "null"}, pool_count ` +
        `${usage.pool_count}) the usage line should read "N · unlimited" for an uncapped plan and ` +
        `"N / limit" for a capped one. The row reads: "${shown}"`,
    ).toMatch(expected);
    expect(
      Number((value.match(/^[\d,]+/)?.[0] ?? "0").replace(/,/g, "")),
      `the usage line shows no pool count at all: "${shown}"`,
    ).toBeGreaterThan(0);

    // The other half of the branch, asserted structurally rather than by text:
    // the usage bar is drawn ONLY when there is a cap to draw against. A bar on
    // an uncapped plan would be a progress meter with no denominator, and its
    // absence on a capped one is the tenant losing the only warning they get
    // before they are over the limit.
    const meter = signedIn.getByRole("progressbar", { name: /pools used against your plan limit/i });
    if (usage.pool_limit === null) {
      await expect(meter, "an uncapped plan drew a usage bar with nothing to fill").toHaveCount(0);
    } else {
      await expect(meter.first(), "a capped plan drew no usage bar").toBeVisible({ timeout: 15_000 });
    }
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
  test("shows the Connect state this tenant is actually in, and the action that fits it", async ({
    signedIn,
  }) => {
    const net = NetworkWatcher.attach(signedIn);

    // Warm-up read, discarded. restSelect's first call in a worker navigates to
    // /customers to observe the anon key from a live request; doing that later
    // in this test would walk the browser off the panel being asserted on. The
    // read that matters is the one after the panel has loaded.
    await restSelect(signedIn, "companies?select=id&limit=1");

    await signedIn.goto("/settings?tab=payments");
    await settle(signedIn);

    await expect(signedIn.getByRole("heading", { name: /^payments$/i }).first()).toBeVisible({ timeout: 15_000 });

    // PaymentsTab has THREE states, not two. This test accepted only the first
    // and the third — "Connect with Stripe" or "accepting card payments" — and
    // went red the day the tenant entered the middle one: an account created,
    // Stripe still verifying it. That state is the normal outcome of clicking
    // Connect and then walking away, so it is the state a real tenant is most
    // likely to be sitting in when they come back and ask why nothing works.
    //
    // Read AFTER the page has loaded: connect-onboarding `status` asks Stripe
    // and writes connect_charges_enabled back, so the columns are only current
    // once the panel has fetched.
    const [company] = (await restSelect(
      signedIn,
      "companies?select=stripe_connect_account_id,connect_charges_enabled&limit=1",
    )) as Array<{ stripe_connect_account_id: string | null; connect_charges_enabled: boolean | null }>;
    const hasAccount = !!company?.stripe_connect_account_id;
    const chargesEnabled = company?.connect_charges_enabled === true;

    // connect-onboarding `status` makes a live Stripe call, so the card sits on
    // a spinner for as long as that takes. Waiting for the card's own title
    // rather than for a state string keeps a slow Stripe from being reported as
    // the wrong state.
    // `.filter({ visible: true }).first()` because Settings renders two <main>
    // elements — the mobile shell keeps its own — and only one is on screen.
    // Reading "main" unscoped is a strict-mode violation, and picking .first()
    // blindly reads the hidden one on whichever project it happens to be.
    const panel = signedIn.locator("main").filter({ visible: true }).first();
    await expect(panel.getByText(/card payments/i).first()).toBeVisible({ timeout: 25_000 });

    // Asserted against the panel's text rather than by hunting for locators, so
    // a failure prints what the screen actually said. "element(s) not found"
    // tells whoever reads the CI log nothing about which of the three states it
    // rendered instead.
    const shown = (await panel.innerText()).replace(/\s+/g, " ").trim();
    const where =
      `companies.stripe_connect_account_id=${company?.stripe_connect_account_id ?? "null"}, ` +
      `connect_charges_enabled=${chargesEnabled}. The panel reads: "${shown}"`;

    if (!hasAccount) {
      expect(shown, `no connected account, but the panel did not offer to create one. ${where}`)
        .toMatch(/connect with stripe/i);
      expect(shown, `no connected account, but the panel is not badged "Not set up". ${where}`)
        .toMatch(/not set up/i);
    } else if (!chargesEnabled) {
      // The dangerous mis-render: offering "Connect with Stripe" here would
      // start a SECOND onboarding for an account that already exists, and an
      // orphaned Connect account cannot be deleted once onboarding has begun.
      expect(
        shown,
        `an account exists but charges are not enabled — the panel should offer to FINISH ` +
          `onboarding. ${where}`,
      ).toMatch(/finish setup on stripe/i);
      expect(
        shown,
        `the panel offered to CREATE an account for a tenant that already has one. ${where}`,
      ).not.toMatch(/connect with stripe/i);
      expect(shown, `the middle state is not badged "Verifying". ${where}`).toMatch(/verifying/i);
    } else {
      expect(
        shown,
        `charges are enabled but the panel does not say the tenant can take cards. ${where}`,
      ).toMatch(/accepting card payments/i);
      expect(shown, `a live account was still being offered onboarding. ${where}`)
        .not.toMatch(/connect with stripe/i);
    }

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
