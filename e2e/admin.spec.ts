import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect, getCreds } from "./fixtures/auth";
import { NetworkWatcher, settle, type CapturedCall } from "./fixtures/network";
import { invokeFunction, restSelect } from "./fixtures/api";

/**
 * The admin surfaces: Settings, team management, and the tokenised client portal.
 *
 * Three things nothing else in this suite touches.
 *
 * Settings is sixteen lazily-loaded sections behind one route. smoke.spec.ts
 * loads /settings, which renders only the default one, so fifteen tabs' queries
 * had never run in CI — the exact shape of this project's recurring failure
 * (a tab reading a renamed column stays green and breaks in production).
 *
 * Team management wraps three edge functions that hold auth-admin power.
 * `auth.admin.listUsers()` and `auth.admin.updateUserById()` are NOT
 * tenant-aware: they see every user on the platform. What keeps one pool
 * company out of another's staff list is a hand-written intersection in
 * list-users and an assertRowInTenant call in update-user. Both are one
 * refactor away from being dropped, and neither fails loudly when it is.
 *
 * The client portal is the whole customer-facing app, authenticated by a single
 * bearer string in a URL with no login behind it. Every refusal in
 * resolveCustomer — unknown, revoked, expired — is the only thing standing
 * between a stale link and a homeowner's invoices and address.
 *
 * NOTHING here sends mail. invite-user is exercised only at the two gates that
 * return before inviteUserByEmail; a valid role would put a real invite in a
 * real inbox and, per the function's own comment, would not even join the
 * tenant.
 *
 * ON TEST GRANULARITY: these are deliberately few and wide. Every fixture signs
 * in through the real form, and Supabase rate-limits that endpoint — a
 * test-per-tab version of this file burned thirty-one sign-ins in ninety
 * seconds and started failing OTHER specs' logins in the same run. Each test
 * below therefore covers one sign-in's worth of ground and accumulates its
 * failures so a single break does not hide the rest.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Settings tabs
// ─────────────────────────────────────────────────────────────────────────────

interface Tab {
  /** The ?tab= id, which Settings.tsx honours for the initial section. */
  id: string;
  /** Heading the section renders once it has actually mounted. */
  heading: RegExp;
  /**
   * The table, view or function this tab exists to read. `null` for a tab that
   * genuinely queries nothing.
   */
  resource: string | null;
  /**
   * Narrows a shared resource down to this tab's own query. Four tabs read
   * company_settings, and so does AppSidebar on every page — without this a tab
   * that never mounted would borrow the sidebar's request and report green.
   */
  query?: RegExp;
}

const TABS: Tab[] = [
  { id: "company-settings", heading: /^company settings$/i, resource: "company_settings", query: /select=\*/ },
  { id: "branding", heading: /^branding$/i, resource: "company_settings", query: /brand_main_color/ },
  { id: "business-profiles", heading: /^business profile/i, resource: "document_settings" },
  { id: "products-services", heading: /^products & services$/i, resource: "products_services" },
  { id: "custom-fields", heading: /^custom fields$/i, resource: "custom_field_definitions" },
  { id: "online-payments", heading: /^online payments$/i, resource: "company_settings", query: /subscription_email_template/ },
  { id: "expense-tracking", heading: /^expense tracking$/i, resource: "expense_categories" },
  { id: "client-hub", heading: /^client hub preview$/i, resource: "customers" },
  { id: "profile", heading: /^profile$/i, resource: "profiles" },
  { id: "users", heading: /^manage team$/i, resource: "list-users" },
  // LocationCoordsBackfill's count query. `lat`, `lng` and `active` on the
  // locations compat view are precisely the kind of column set this repo has
  // renamed out from under a caller before.
  { id: "data", heading: /^import \/ export$/i, resource: "locations", query: /lat\.is\.null/ },
  { id: "duplicates", heading: /^duplicate cleanup$/i, resource: "customers" },
  { id: "integrations", heading: /^integrations$/i, resource: "company_settings", query: /google_ads_webhook_url/ },
  { id: "audit-log", heading: /^audit log$/i, resource: "activity_log" },
  // The date window is the whole point of this query — without it the tab pulls
  // the entire send history.
  { id: "email-log", heading: /^email log$/i, resource: "email_send_log", query: /created_at=gte/ },
  // Deliberately query-less: the notification toggles were removed because none
  // of the preferences had an emission point. Kept in the table so that if
  // somebody re-adds a query here, it gets the same treatment as the rest.
  { id: "notifications", heading: /^notifications$/i, resource: null },
];

/**
 * ?tab=app-versions, ?tab=payments and ?tab=billing are excluded on purpose:
 * app_versions does not exist in this database, and the two money tabs are
 * already covered by billing.spec.ts.
 */

/**
 * A 406 is PostgREST answering `.single()` with no rows (PGRST116). That is a
 * real, shippable data state — a tenant that has not filled in its document
 * settings yet — not a fault, so it counts as the tab having asked.
 */
function asked(c: CapturedCall): boolean {
  return c.status < 400 || c.status === 406;
}

test("every settings tab loads its own data", async ({ signedIn }) => {
  test.setTimeout(180_000);

  const net = NetworkWatcher.attach(signedIn);
  const problems: string[] = [];

  for (const tab of TABS) {
    net.reset();
    await signedIn.goto(`/settings?tab=${tab.id}`);
    await settle(signedIn);

    // The section is lazy. Its heading appearing is the only proof it mounted
    // at all rather than leaving the suspense fallback on screen — and a tab
    // that never mounts makes every other assertion below vacuously true.
    const mounted = await signedIn
      .getByRole("heading", { name: tab.heading })
      .first()
      .waitFor({ state: "visible", timeout: 20_000 })
      .then(() => true)
      .catch(() => false);

    if (!mounted) {
      problems.push(`?tab=${tab.id}: never rendered its section`);
      continue;
    }

    for (const f of net.schemaFailures()) {
      problems.push(`?tab=${tab.id}: queried something the database does not have — ${f}`);
    }
    for (const c of net.serverErrors()) {
      problems.push(`?tab=${tab.id}: ${c.status} from ${c.resource} — ${(c.body ?? "").slice(0, 200)}`);
    }

    if (!tab.resource) continue;

    // And it actually asked. A tab that silently failed to fetch renders an
    // empty form that looks identical to a tab whose tenant has no data, which
    // is how a broken settings screen survives a release.
    const own = net
      .forResource(tab.resource)
      .filter((c) => !tab.query || tab.query.test(decodeURIComponent(c.url)));

    if (own.length === 0) {
      problems.push(
        `?tab=${tab.id}: never requested ${tab.resource}${tab.query ? ` matching ${tab.query}` : ""}`,
      );
    } else if (!own.some(asked)) {
      problems.push(
        `?tab=${tab.id}: every ${tab.resource} request failed — ` +
          own.map((c) => `${c.status} ${(c.body ?? "").slice(0, 150)}`).join("; "),
      );
    }
  }

  expect(problems, `settings tabs:\n${problems.join("\n")}`).toEqual([]);
});

// ─────────────────────────────────────────────────────────────────────────────
// Team management
// ─────────────────────────────────────────────────────────────────────────────

interface TeamMember {
  user_id: string;
  full_name: string | null;
  email: string;
  role: string;
}

test.describe("team management", () => {
  // list-users pages through auth.admin.listUsers, which is slow on a cold
  // isolate — the first call of a run regularly overruns the 10s default and
  // the same call answers in under two once warm. Raised rather than retried so
  // a function that genuinely hangs still fails inside the test timeout.
  test.use({ actionTimeout: 30_000 });

  test("the team list holds this tenant's staff and nobody else's", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/settings?tab=users");
    await settle(signedIn);

    // AdminUsersTable swallows a list-users failure into a toast, so a broken
    // roster renders as a company with no staff.
    const fromUi = net.forResource("list-users");
    expect(fromUi.length, "Manage Team never called list-users").toBeGreaterThan(0);
    expect(
      fromUi.some((c) => c.status < 400),
      `list-users failed from the UI:\n${fromUi.map((c) => `${c.status} ${(c.body ?? "").slice(0, 200)}`).join("\n")}`,
    ).toBe(true);

    const res = await invokeFunction(signedIn, "list-users", {});
    expect(res.status, `list-users failed: ${res.body.slice(0, 300)}`).toBeLessThan(400);

    const users = res.json as TeamMember[];
    expect(Array.isArray(users), `list-users did not return an array: ${res.body.slice(0, 200)}`).toBe(true);
    expect(users.length, "list-users returned nobody — the tenant has at least the owner").toBeGreaterThan(0);

    // The tenant fence, asserted from the other side. `profiles` read through
    // the owner's own session is RLS-scoped to this company, so anyone
    // list-users returns who is not in it came out of the platform-wide
    // auth.admin.listUsers() call and is another pool company's employee.
    const mine = new Set(
      ((await restSelect(signedIn, "profiles?select=user_id")) as Array<{ user_id: string }>).map(
        (p) => p.user_id,
      ),
    );
    expect(
      users.filter((u) => !mine.has(u.user_id)).map((u) => `${u.full_name ?? "?"} <${u.email}>`),
      "list-users leaked users from outside the caller's company",
    ).toEqual([]);

    // Emails must be populated. This endpoint returned "Database error finding
    // users" for months while still answering 200: every row rendered a blank
    // email and a false "Pending" badge, and nothing anywhere said why.
    expect(
      users.filter((u) => !u.email).map((u) => u.full_name ?? u.user_id),
      "list-users returned members with no email — auth.admin.listUsers is failing silently again",
    ).toEqual([]);

    // Access level, not job title. The Role column used to fall through to
    // agent_type, so it showed "Technician" for techs and "Admin" for everyone
    // else — two different vocabularies in one column.
    const owner = users.find((u) => u.email.toLowerCase() === getCreds("owner").email.toLowerCase());
    expect(owner, "the signed-in owner is missing from their own team list").toBeTruthy();
    expect(owner!.role, "the owner is not reported as admin").toBe("admin");
  });

  test("update-user and invite-user refuse a bad body before they write or send", async ({ signedIn }) => {
    await signedIn.goto("/home");

    // Every case below returns before auth.admin.* is reached, so no real staff
    // account is touched and no mail leaves. The ids are random precisely so
    // that a regression which reorders these checks after the write cannot land
    // on a real user.
    const stranger = randomUUID();

    const badId = await invokeFunction(signedIn, "update-user", { user_id: "not-a-uuid" });
    expect(badId.status, `non-UUID user_id was not rejected: ${badId.body.slice(0, 200)}`).toBe(400);
    expect(badId.body).toMatch(/Invalid user_id format/i);

    // "hr" was removed from the vocabulary on purpose: it is not a company_role,
    // and the user_roles write trigger silently mapped it to 'tech', so saving
    // someone as HR quietly DEMOTED them to technician with no error shown.
    const badRole = await invokeFunction(signedIn, "update-user", { user_id: stranger, role: "hr" });
    expect(badRole.status, `role "hr" was accepted: ${badRole.body.slice(0, 200)}`).toBe(400);
    expect(badRole.body).toMatch(/Invalid role value/i);

    const shortPw = await invokeFunction(signedIn, "update-user", { user_id: stranger, password: "abc" });
    expect(shortPw.status, `a 3-character password was accepted: ${shortPw.body.slice(0, 200)}`).toBe(400);

    // The tenant fence. auth.admin.updateUserById has no idea what a company is,
    // so without assertRowInTenant an admin of one pool company could set the
    // password of any user on the platform. The 404 is deliberately
    // indistinguishable from "no such user" so it cannot be used to probe which
    // ids exist.
    const outsider = await invokeFunction(signedIn, "update-user", { user_id: stranger });
    expect(
      outsider.status,
      `update-user reached a user outside the tenant: ${outsider.body.slice(0, 200)}`,
    ).toBe(404);

    // Same "hr" trap on the invite path. validRoles is the last check before
    // inviteUserByEmail, so this is the deepest this suite may go: a VALID role
    // here would send a genuine invite to a genuine mailbox.
    const badInvite = await invokeFunction(signedIn, "invite-user", {
      email: "nobody@example.invalid",
      role: "hr",
    });
    expect(badInvite.status, `invite-user accepted role "hr": ${badInvite.body.slice(0, 200)}`).toBe(400);
    expect(badInvite.body).toMatch(/Invalid role/i);
    expect(badInvite.body, "the error should name the roles that are valid").toMatch(
      /admin.*manager.*office/i,
    );
  });

  test("list-users is closed to a technician", async ({ signedInAsTech }) => {
    await signedInAsTech.goto("/home");
    const res = await invokeFunction(signedInAsTech, "list-users", {});

    // The function wraps a 403 into a 400 carrying this exact string, which the
    // frontend matches on. Both halves matter.
    expect(res.status, `a technician got ${res.status} from list-users: ${res.body.slice(0, 200)}`).toBe(400);
    expect(res.body).toMatch(/Admin access required/i);
  });

  test("the manager seat reads the roster but cannot change it", async ({ signedInAsManager }) => {
    await signedInAsManager.goto("/home");

    // Read access is deliberate: a dispatcher needs the roster to send a
    // password reset to a technician. Losing it would break Manage Team for
    // every manager without anyone noticing.
    const list = await invokeFunction(signedInAsManager, "list-users", {});
    expect(list.status, `a manager was refused the team list: ${list.body.slice(0, 200)}`).toBeLessThan(400);
    expect(Array.isArray(list.json)).toBe(true);

    // Write access is not. Both gates fire in requireTenant, before the body is
    // parsed — so the manager's own e-mail address never even reaches
    // inviteUserByEmail on the second call.
    const update = await invokeFunction(signedInAsManager, "update-user", { user_id: randomUUID() });
    expect(update.status, `a manager reached update-user: ${update.body.slice(0, 200)}`).toBe(403);
    expect(update.body).toMatch(/Admin access required/i);

    const invite = await invokeFunction(signedInAsManager, "invite-user", {
      email: "nobody@example.invalid",
      role: "admin",
    });
    expect(invite.status, `a manager reached invite-user: ${invite.body.slice(0, 200)}`).toBe(403);
    expect(invite.body).toMatch(/Admin access required/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Client portal tokens
// ─────────────────────────────────────────────────────────────────────────────

/**
 * These tests mint and destroy their own portal token rather than borrowing one
 * the tenant already has, so a mid-test failure can never leave a link that is
 * sitting in somebody's inbox revoked or expired.
 *
 * restSelect only reads, and the shared fixtures are off limits while other
 * specs are being written against them, so the same session discovery is
 * repeated here in miniature.
 */

let conn: { url: string; anonKey: string } | null = null;

async function restConn(page: Page): Promise<{ url: string; anonKey: string }> {
  if (conn) return conn;
  const seen = page.waitForRequest(
    (r) => /\/rest\/v1\//.test(r.url()) && !!r.headers()["apikey"],
    { timeout: 20_000 },
  );
  await page.goto("/customers");
  const req = await seen;
  conn = { url: new URL(req.url()).origin, anonKey: req.headers()["apikey"] };
  return conn;
}

async function sessionToken(page: Page): Promise<string> {
  const token = await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !/^sb-.+-auth-token$/.test(k)) continue;
      try {
        const v = JSON.parse(localStorage.getItem(k) ?? "");
        const t = v?.access_token ?? v?.currentSession?.access_token;
        if (typeof t === "string" && t.length > 0) return t;
      } catch {
        // Not the session blob; keep looking.
      }
    }
    return null;
  });
  if (!token) throw new Error("No Supabase session in localStorage — is the fixture signed in?");
  return token;
}

/** Write through PostgREST with the signed-in session, so RLS still applies. */
async function restWrite(
  page: Page,
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ status: number; body: string }> {
  const { url, anonKey } = await restConn(page);
  const token = await sessionToken(page);
  const res = await page.request.fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: anonKey,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    data: body ?? undefined,
    failOnStatusCode: false,
  });
  return { status: res.status(), body: await res.text() };
}

interface MintedToken {
  id: string;
  token: string;
  customerId: string;
}

async function mintPortalToken(page: Page): Promise<MintedToken> {
  const customers = (await restSelect(page, "customers?select=id&order=name&limit=50")) as Array<{
    id: string;
  }>;
  expect(customers.length, "the test tenant has no customers to mint a portal token for").toBeGreaterThan(0);

  const taken = new Set(
    ((await restSelect(page, "client_portal_tokens?select=customer_id")) as Array<{
      customer_id: string;
    }>).map((r) => r.customer_id),
  );
  const free = customers.find((c) => !taken.has(c.id));
  expect(
    free,
    "every customer already holds a portal token, so this spec cannot mint one of its own " +
      "without mutating a link that may already be in a customer's inbox",
  ).toBeTruthy();

  const token = `e2e${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}`;
  const res = await restWrite(page, "POST", "client_portal_tokens", {
    customer_id: free!.id,
    token,
    revoked: false,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  expect(res.status, `could not mint a portal token: ${res.body.slice(0, 300)}`).toBeLessThan(400);

  const row = (JSON.parse(res.body) as Array<{ id: string }>)[0];
  return { id: row.id, token, customerId: free!.id };
}

async function patchToken(page: Page, id: string, patch: Record<string, unknown>): Promise<void> {
  const res = await restWrite(page, "PATCH", `client_portal_tokens?id=eq.${id}`, patch);
  // Asserted, because a PATCH that silently did nothing would turn the next
  // assertion into a claim about a row that never changed.
  expect(res.status, `could not patch portal token ${id}: ${res.body.slice(0, 200)}`).toBeLessThan(400);
  expect(
    (JSON.parse(res.body) as unknown[]).length,
    `patching portal token ${id} matched no row`,
  ).toBe(1);
}

async function dropPortalToken(page: Page, id: string): Promise<void> {
  const res = await restWrite(page, "DELETE", `client_portal_tokens?id=eq.${id}`);
  expect(res.status, `could not clean up portal token ${id}: ${res.body.slice(0, 200)}`).toBeLessThan(400);
}

/**
 * Call the portal the way a homeowner's browser does.
 *
 * invokeFunction carries the signed-in owner's JWT, which the function ignores
 * entirely — client-portal runs with verify_jwt disabled and a service-role
 * client, and the body's `token` is the only credential it consults. The
 * positive control below is what proves that: the same JWT that gets a 401 with
 * a bad portal token gets a 200 with a good one, so every refusal here is
 * attributable to the portal token and nothing else.
 */
async function portal(page: Page, body: Record<string, unknown>) {
  return invokeFunction(page, "client-portal", body);
}

test.describe("client portal tokens", () => {
  // Same cold-start allowance as the team block: bootstrap signs a logo URL
  // through storage, which is not fast on a first hit.
  test.use({ actionTimeout: 30_000 });

  test("a portal link is worth exactly what its token is worth", async ({ signedIn }) => {
    test.setTimeout(120_000);
    await signedIn.goto("/home");

    const noToken = await portal(signedIn, { action: "bootstrap" });
    expect(noToken.status, `a tokenless bootstrap returned ${noToken.status}`).toBe(400);
    expect(noToken.body).toMatch(/token and action required/i);

    // A guessed or fabricated link must never resolve to a customer. This is
    // the entire authentication story for the customer-facing app.
    const unknown = await portal(signedIn, {
      token: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""),
      action: "bootstrap",
    });
    expect(unknown.status, `a fabricated token returned ${unknown.status}: ${unknown.body.slice(0, 300)}`).toBe(401);
    expect(unknown.body).toMatch(/Invalid or expired link/i);
    expect(unknown.body, "the refusal leaked customer data").not.toMatch(/"customer"/);

    const minted = await mintPortalToken(signedIn);
    try {
      // The positive control for every 401 in this test. Without it, a function
      // that refused unconditionally would pass all of them.
      const good = await portal(signedIn, { token: minted.token, action: "bootstrap" });
      expect(good.status, `a freshly minted token was refused: ${good.body.slice(0, 300)}`).toBe(200);
      expect(
        (good.json as { customer?: { id?: string } }).customer?.id,
        "bootstrap resolved the token to the wrong customer",
      ).toBe(minted.customerId);

      // Revocation is how a link that was forwarded, or mailed to the wrong
      // address, gets shut off.
      await patchToken(signedIn, minted.id, { revoked: true });
      const revoked = await portal(signedIn, { token: minted.token, action: "bootstrap" });
      expect(
        revoked.status,
        `a revoked token still resolved (${revoked.status}): ${revoked.body.slice(0, 300)}`,
      ).toBe(401);

      // Flipping it back proves that 401 came from the flag and not from
      // something incidental about the row.
      await patchToken(signedIn, minted.id, { revoked: false });
      const restored = await portal(signedIn, { token: minted.token, action: "bootstrap" });
      expect(restored.status, `un-revoking did not restore access: ${restored.body.slice(0, 300)}`).toBe(200);

      // Expiry is the second revocation mechanism, and the only one the visit
      // report tokens have at all. A link mailed a year ago must stop working.
      await patchToken(signedIn, minted.id, {
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      });
      const expired = await portal(signedIn, { token: minted.token, action: "bootstrap" });
      expect(
        expired.status,
        `an expired token still resolved (${expired.status}): ${expired.body.slice(0, 300)}`,
      ).toBe(401);
    } finally {
      await dropPortalToken(signedIn, minted.id);
    }
  });

  test("one customer's token cannot read another customer's invoice", async ({ signedIn }) => {
    await signedIn.goto("/home");

    const invoices = (await restSelect(
      signedIn,
      "invoices?select=id,customer_id&limit=50",
    )) as Array<{ id: string; customer_id: string | null }>;

    const minted = await mintPortalToken(signedIn);
    try {
      const other = invoices.find((i) => i.customer_id && i.customer_id !== minted.customerId);
      if (!other) {
        test.skip(
          true,
          "No invoice belongs to a customer other than the one this token was minted for",
        );
      }

      const res = await portal(signedIn, {
        token: minted.token,
        action: "get_invoice",
        invoice_id: other!.id,
      });

      // Every portal read is additionally scoped `.eq("customer_id", customerId)`.
      // Without that, a valid link plus a guessed invoice id would hand one
      // homeowner another's balance, address and line items.
      expect(
        res.status,
        `a portal token read an invoice belonging to a different customer: ${res.body.slice(0, 300)}`,
      ).toBe(404);
      expect(res.body).toMatch(/Invoice not found/i);
      expect(res.body, "the 404 leaked the invoice anyway").not.toMatch(/amount_due/);
    } finally {
      await dropPortalToken(signedIn, minted.id);
    }
  });

  test("a technician cannot read the token table, and the office still can", async ({
    signedIn,
    signedInAsTech,
  }) => {
    test.setTimeout(120_000);
    await signedIn.goto("/home");

    // A portal token is a password for a customer's quotes, invoices and pay
    // button. Before role_fence_select, SELECT on client_portal_tokens was open
    // to every role in the tenant: a technician -- or somebody still holding a
    // session on their last day -- could GET the whole table and walk out with
    // a live link to every customer's billing surface. The rows are also worth
    // more than they look because the legacy anon key is public by design.
    const minted = await mintPortalToken(signedIn);
    try {
      // POSITIVE HALF FIRST, because "the tech sees nothing" is also true of a
      // fence that refuses everyone, and of an empty table. The owner reading
      // the row it just wrote is what makes the tech's empty answer mean
      // something. Settings -> Client Hub Preview is this read in the product.
      const asOwner = (await restSelect(
        signedIn,
        `client_portal_tokens?select=id&id=eq.${minted.id}`,
      )) as Array<{ id: string }>;
      expect(
        asOwner.map((r) => r.id),
        "the owner lost the read that Settings -> Client Hub Preview depends on",
      ).toContain(minted.id);

      await signedInAsTech.goto("/home");
      const asTech = (await restSelect(
        signedInAsTech,
        "client_portal_tokens?select=id,token",
      )) as Array<{ id: string }>;

      // A RESTRICTIVE policy filters rows rather than erroring, so the shape of
      // the pass is an empty array from a 200 -- not a 403.
      expect(
        asTech.length,
        `a technician read ${asTech.length} portal token(s); role_fence_select has regressed`,
      ).toBe(0);
    } finally {
      await dropPortalToken(signedIn, minted.id);
    }
  });

  test("a minted token cannot be immortal", async ({ signedIn }) => {
    await signedIn.goto("/home");

    // Every INSERT mint path omitted expires_at, the column defaulted to NULL,
    // and client-portal's `if (data.expires_at && ...)` then skipped the expiry
    // check for exactly those rows. A link mailed to a homeowner worked
    // forever. The column is now NOT NULL with a 90-day default and
    // client_portal_token_guard() caps anything longer, so the two ways to ask
    // for an immortal token -- say nothing, or ask for a decade -- both land on
    // a date inside three months.
    const customers = (await restSelect(signedIn, "customers?select=id&limit=50")) as Array<{
      id: string;
    }>;
    const taken = new Set(
      ((await restSelect(signedIn, "client_portal_tokens?select=customer_id")) as Array<{
        customer_id: string;
      }>).map((r) => r.customer_id),
    );
    const free = customers.find((c) => !taken.has(c.id));
    if (!free) test.skip(true, "every customer already holds a portal token");

    const silent = await restWrite(signedIn, "POST", "client_portal_tokens", {
      customer_id: free!.id,
      token: `e2e${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}`,
    });
    expect(silent.status, `minting without an expiry failed: ${silent.body.slice(0, 300)}`).toBeLessThan(400);
    const row = (JSON.parse(silent.body) as Array<{ id: string; expires_at: string | null }>)[0];

    try {
      expect(row.expires_at, "a token was minted with no expiry at all").not.toBeNull();
      const days = (new Date(row.expires_at!).getTime() - Date.now()) / 86_400_000;
      expect(days, `a silent mint got a ${Math.round(days)}-day link`).toBeGreaterThan(1);
      expect(days, `a silent mint got a ${Math.round(days)}-day link`).toBeLessThanOrEqual(91);

      // And the confident caller does not get to override it either.
      await patchToken(signedIn, row.id, {
        expires_at: new Date(Date.now() + 3650 * 86_400_000).toISOString(),
      });
      const after = (await restSelect(
        signedIn,
        `client_portal_tokens?select=expires_at&id=eq.${row.id}`,
      )) as Array<{ expires_at: string }>;
      const cappedDays = (new Date(after[0].expires_at).getTime() - Date.now()) / 86_400_000;
      expect(
        cappedDays,
        `a ten-year expiry was accepted as ${Math.round(cappedDays)} days`,
      ).toBeLessThanOrEqual(91);
    } finally {
      await dropPortalToken(signedIn, row.id);
    }
  });

  test("the portal page says so when the link is dead", async ({ signedIn }) => {
    // A homeowner with a stale link must get an explanation, not a spinner that
    // never resolves or a blank shell that looks like an outage.
    await signedIn.goto(`/portal/${randomUUID().replace(/-/g, "")}`);

    await expect(
      signedIn.getByRole("heading", { name: /link unavailable/i }),
    ).toBeVisible({ timeout: 20_000 });
  });
});

test.describe("platform console", () => {
  // The only endpoint on the platform that reads across every tenant. Its
  // refusal of an ordinary tenant account lived in the function alone and was
  // executed by nothing: the unit test mocks usePlatformAdmin and proves only
  // that the sidebar entry hides. These drive the real function with real
  // sessions. Each must be a 403 -- and a 403 whose body carries none of the
  // roster. If the allow-list read ever fails OPEN, the status is the least of
  // what leaks.
  const ROSTER_FIELDS = /"mrr"|"pool_count"|"plan"|"companies"/i;

  test("refuses the tenant owner", async ({ signedIn }) => {
    await signedIn.goto("/home");
    const res = await invokeFunction(signedIn, "platform-console", { action: "overview" });
    expect(res.status, `the tenant owner reached the platform console: ${res.body.slice(0, 200)}`).toBe(403);
    expect(res.body).not.toMatch(ROSTER_FIELDS);
  });

  test("refuses the manager seat", async ({ signedInAsManager }) => {
    await signedInAsManager.goto("/home");
    const res = await invokeFunction(signedInAsManager, "platform-console", { action: "overview" });
    expect(res.status, `a manager reached the platform console: ${res.body.slice(0, 200)}`).toBe(403);
    expect(res.body).not.toMatch(ROSTER_FIELDS);
  });

  test("refuses a technician", async ({ signedInAsTech }) => {
    await signedInAsTech.goto("/home");
    const res = await invokeFunction(signedInAsTech, "platform-console", { action: "overview" });
    expect(res.status, `a technician reached the platform console: ${res.body.slice(0, 200)}`).toBe(403);
    expect(res.body).not.toMatch(ROSTER_FIELDS);
  });
});
