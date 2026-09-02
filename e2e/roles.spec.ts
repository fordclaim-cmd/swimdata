import { test, expect, roleInfo } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";

/**
 * What each role can actually reach.
 *
 * This is the one thing the unit suite cannot fake. The app does not decide a
 * role from anything the client holds — `useServerVerifiedPrivilege` asks the
 * server, which reads the `user_roles` view. So "a technician cannot open
 * Import" is only a real assertion when a genuine technician session asks.
 *
 * Roles under test, and the two-step mapping they go through:
 *
 *   account   company_role   user_roles view   useAuth
 *   owner     owner       →  admin          →  isAdmin
 *   manager   dispatcher  →  manager        →  isManager
 *   tech      tech        →  agent          →  (neither)
 *
 * That middle column is the part worth remembering: there is no "manager" value
 * in the company_role enum. Dispatcher is the manager seat.
 *
 * The tech and manager specs skip when those accounts are not configured — see
 * e2e/provision-test-staff.sql.
 */

/** Landing somewhere that is not the requested path means a guard bounced us. */
async function wasBounced(page: import("@playwright/test").Page, from: string): Promise<boolean> {
  await settle(page);
  return !page.url().includes(from);
}

test.describe("role mapping", () => {
  test("the owner account resolves to admin", async ({ signedIn }) => {
    await signedIn.goto("/settings");
    await settle(signedIn);

    // Billing is admin-only, and it is the clearest admin-only marker in the UI.
    await expect(
      signedIn.getByRole("button", { name: /^billing$/i }).first(),
    ).toBeVisible({ timeout: 15_000 });
    expect(roleInfo("owner").appRole).toBe("admin");
  });

  test("the manager account resolves to manager, not admin", async ({ signedInAsManager }) => {
    await signedInAsManager.goto("/settings");
    await settle(signedInAsManager);

    // A manager gets Business Management but NOT Billing or Payments: changing
    // the subscription is the owner's call, and both billing edge functions
    // require the owner company_role anyway. If Billing shows up here, the
    // gating regressed and a dispatcher can reach the company card.
    //
    // The positive half FIRST. An expired session bounced to /auth, or a
    // settings page that threw into an error boundary, also shows zero Billing
    // buttons; without something the manager must see, toHaveCount(0) passes
    // for the wrong reason.
    await expect(
      signedInAsManager.getByRole("button", { name: /^profile$/i }).first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      signedInAsManager.getByRole("button", { name: /^billing$/i }),
    ).toHaveCount(0);
    await expect(
      signedInAsManager.getByRole("button", { name: /^payments$/i }),
    ).toHaveCount(0);
  });
});

test.describe("technician", () => {
  test("can reach their own route", async ({ signedInAsTech }) => {
    const net = NetworkWatcher.attach(signedInAsTech);
    await signedInAsTech.goto("/my-routes");
    await settle(signedInAsTech);

    await expect(signedInAsTech).toHaveURL(/\/my-routes/);
    expect(
      net.schemaFailures(),
      `technician's route board hit a schema error:\n${net.schemaFailures().join("\n")}`,
    ).toEqual([]);
  });

  test("is bounced from Import, which is admin-only", async ({ signedInAsTech }) => {
    await signedInAsTech.goto("/import");
    // VerifiedAdminRoute redirects to /home for anyone who is not admin. This is
    // the server-verified guard, so it is the one that actually matters.
    expect(await wasBounced(signedInAsTech, "/import")).toBe(true);
    await expect(signedInAsTech).toHaveURL(/\/home/);
  });

  test("is bounced from Leads, which is admin or manager", async ({ signedInAsTech }) => {
    await signedInAsTech.goto("/leads");
    expect(await wasBounced(signedInAsTech, "/leads")).toBe(true);
    // AdminManagerRoute sends everyone else to /home. Without this line a
    // session that had dropped to /auth also "was bounced" and the guard
    // never ran.
    await expect(signedInAsTech).toHaveURL(/\/home/);
  });

  test("is not offered Billing in settings", async ({ signedInAsTech }) => {
    await signedInAsTech.goto("/settings");
    await settle(signedInAsTech);

    // Business Management is admin/manager only, so a technician should see
    // neither it nor the billing entry inside it. Profile is what every seat
    // gets; asserting it first is what makes the zero below mean "hidden"
    // rather than "the page never rendered".
    await expect(signedInAsTech.getByRole("button", { name: /^profile$/i }).first()).toBeVisible({ timeout: 15_000 });
    await expect(signedInAsTech.getByRole("button", { name: /^billing$/i })).toHaveCount(0);
  });

  // The money pages are guarded inside the component (canAccess = isAdmin ||
  // isManager, then a redirect) rather than by a route wrapper, so they are
  // reachable by URL and bounce on render. Worth asserting precisely because
  // that guard is easy to lose in a refactor of the page itself.
  for (const path of ["/invoices", "/payments"]) {
    test(`is bounced from ${path}`, async ({ signedInAsTech }) => {
      await signedInAsTech.goto(path);
      expect(
        await wasBounced(signedInAsTech, path),
        `a technician reached ${path} — the in-page canAccess guard is gone`,
      ).toBe(true);
      await expect(signedInAsTech).toHaveURL(/\/home/);
    });
  }

  test("sees no other technician's route on My Routes", async ({ signedInAsTech }) => {
    const net = NetworkWatcher.attach(signedInAsTech);
    await signedInAsTech.goto("/my-routes");
    await settle(signedInAsTech);

    // My Routes filters to the signed-in user. The tenant fence and RLS are
    // asserted server-side; this guards the client half — that the page asks
    // only for its own agent's work and does not 4xx trying.
    expect(net.failures(), net.failures().join("\n")).toEqual([]);
  });
});

test.describe("manager", () => {
  test("can reach Leads", async ({ signedInAsManager }) => {
    await signedInAsManager.goto("/leads");
    await settle(signedInAsManager);
    await expect(signedInAsManager).toHaveURL(/\/leads/);
  });

  test("is bounced from Import, which stays admin-only", async ({ signedInAsManager }) => {
    await signedInAsManager.goto("/import");
    expect(await wasBounced(signedInAsManager, "/import")).toBe(true);
    await expect(signedInAsManager).toHaveURL(/\/home/);
  });

  test("gets the crew-wide route view, not one technician's", async ({ signedInAsManager }) => {
    await signedInAsManager.goto("/routes/dashboard");
    await settle(signedInAsManager);

    // canViewAllRoutes is isAdmin || isManager, so a manager gets the same
    // crew-wide board an owner does. This is the manager half of the bug where
    // an admin could only ever see a single technician.
    // Non-zero tech count, for the same reason as routes.spec.ts: the badge
    // renders at "0 techs" before the crew list lands, and waiting on it alone
    // makes this test skip itself on a slow run.
    const board = signedInAsManager
      .getByText(/[1-9]\d*\s*techs?\s*-\s*\d+\s*stops?|no active routes for this day|\d+\s*\/\s*\d+\s*done/i)
      .filter({ visible: true });
    await expect(board.first()).toBeVisible({ timeout: 20_000 });

    const allTechs = signedInAsManager.getByRole("button", { name: /all technicians/i });
    if ((await allTechs.count()) === 0) {
      // Two distinct reasons this control can be absent, and they need telling
      // apart — one is a data state to fix, the other is the layout.
      const narrow = (signedInAsManager.viewportSize()?.width ?? 1280) < 768;
      test.skip(
        true,
        narrow
          ? "The technicians panel is desktop-only (hidden md:block) — no tech picker on mobile"
          : "Fewer than two technicians have stops today — run e2e/provision-test-staff.sql",
      );
    }
    await expect(allTechs).toHaveAttribute("aria-pressed", "true");
  });

  test("route board loads without a schema error", async ({ signedInAsManager }) => {
    const net = NetworkWatcher.attach(signedInAsManager);
    await signedInAsManager.goto("/routes/dashboard");
    await settle(signedInAsManager);

    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
  });
});

test.describe("platform console", () => {
  // The console is gated by the platform_admins allow-list, never by a company
  // role, so every seeded account -- owner included -- is an outsider to it.
  // The edge function's own refusal is asserted in admin.spec; this is the UI
  // half: PlatformAdminRoute bounces to /home, and the sidebar box is INVISIBLE
  // rather than disabled (a greyed-out row would announce the screen exists).
  // Each absence is paired with the signed-in shell's nav being visible, so a
  // session that dropped to /auth cannot pass it for the wrong reason.
  const CONSOLE_BOX = /sign-ups, trials & paying customers/i;

  test("the tenant owner is bounced from /platform and never offered it", async ({ signedIn }) => {
    await signedIn.goto("/platform");
    await expect(signedIn).toHaveURL(/\/home/, { timeout: 15_000 });
    await expect(signedIn.locator("nav:visible").first()).toBeVisible();
    await expect(signedIn.getByText(CONSOLE_BOX)).toHaveCount(0);
  });

  test("the manager seat is bounced from /platform and never offered it", async ({ signedInAsManager }) => {
    await signedInAsManager.goto("/platform");
    await expect(signedInAsManager).toHaveURL(/\/home/, { timeout: 15_000 });
    await expect(signedInAsManager.locator("nav:visible").first()).toBeVisible();
    await expect(signedInAsManager.getByText(CONSOLE_BOX)).toHaveCount(0);
  });

  test("a technician is bounced from /platform and never offered it", async ({ signedInAsTech }) => {
    await signedInAsTech.goto("/platform");
    await expect(signedInAsTech).toHaveURL(/\/home/, { timeout: 15_000 });
    await expect(signedInAsTech.locator("nav:visible").first()).toBeVisible();
    await expect(signedInAsTech.getByText(CONSOLE_BOX)).toHaveCount(0);
  });
});
