import { test, expect, getCreds } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";
import { restSelect } from "./fixtures/api";
import type { Page } from "@playwright/test";

/**
 * The technician's day: route board → stop → the four things they do at a pool.
 *
 * Nothing in this suite had ever opened `/visit/:id`, which is where the field
 * app actually lives. It is also the screen most likely to lie: check-in,
 * check-out, notes and readings all flip the UI OPTIMISTICALLY and persist
 * afterwards, so a rejected write leaves a perfectly correct-looking screen and
 * an unchanged database row. Every assertion below therefore reads the server
 * back, never the DOM state that the click just set.
 *
 * Half of the columns this flow writes — `skip_reason`, `missed_reason`,
 * `no_photo_confirmed`, `created_by`, `navigated_at`, the `gps_*` set — were
 * added in the last day or two, and `navigated_at` has already been dead once
 * before (every tap 42703'd and the day-start report silently read nothing).
 * A schema assertion here is worth more than any markup assertion.
 *
 * Every write is undone in the same test. Two are undone through the app's own
 * controls (Undo Skip, Delete Opportunity), the rest by restoring the exact
 * fields that were touched. Nothing here completes a visit: completion meters
 * the tenant into `billable_property_months` and fires a customer-report draft,
 * neither of which the app can undo.
 */

/** Local date, formatted the way MyRoutes formats it for its `scheduled_date` filter. */
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

interface Session {
  url: string;
  anonKey: string;
  token: string;
}

/**
 * A session good enough to write with.
 *
 * `fixtures/api.ts` is read-only — `restSelect` covers reads and nothing there
 * does a PATCH or a DELETE. These tests need both, because their whole premise
 * is "make the write the tech would make, then put the row back". Rather than
 * change a fixture other specs depend on, the connection is picked up the same
 * way `api.ts` picks it up: off a request the app itself made. That avoids the
 * navigation `api.ts` does to find one, which would yank the page out from
 * under a test mid-flow.
 */
function watchConnection(page: Page): () => Promise<Session> {
  let conn: { url: string; anonKey: string } | null = null;
  page.on("request", (r) => {
    if (conn) return;
    const apikey = r.headers()["apikey"];
    const m = r.url().match(/^(https?:\/\/[^/]+)\/(?:rest|storage|functions)\/v1\//);
    if (apikey && m) conn = { url: m[1], anonKey: apikey };
  });

  return async () => {
    await expect
      .poll(() => conn !== null, { timeout: 20_000, message: "the app never called Supabase" })
      .toBe(true);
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
    return { ...conn!, token };
  };
}

/** PATCH or DELETE a row through the user's own session, so RLS still applies. */
async function restWrite(
  page: Page,
  s: Session,
  method: "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<void> {
  const res = await page.request.fetch(`${s.url}/rest/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${s.token}`,
      apikey: s.anonKey,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    ...(body === undefined ? {} : { data: body }),
    failOnStatusCode: false,
  });
  expect(
    res.status(),
    `cleanup ${method} ${path} failed — the tenant is now dirty: ${(await res.text()).slice(0, 300)}`,
  ).toBeLessThan(400);
}

/** Drop a storage object. Missing objects are fine; derivatives are best-effort. */
async function removeObject(page: Page, s: Session, path: string): Promise<void> {
  await page.request
    .fetch(`${s.url}/storage/v1/object/location-photos/${path}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${s.token}`, apikey: s.anonKey },
      failOnStatusCode: false,
    })
    .catch(() => undefined);
}

interface Stop {
  id: string;
  status: string;
  property_id: string;
  started_at: string | null;
  navigated_at: string | null;
  customerName: string | null;
  /** Street line as MyRoutes prints it in the row — the only per-row handle the board offers. */
  address: string | null;
}

/**
 * The technician's own stops for today, read from the server rather than the
 * board. The board is frequently the thing under test, so a test that sourced
 * its fixture id by clicking a row would be asserting with the same mechanism
 * it is meant to guard.
 */
async function techStops(page: Page): Promise<{ techId: string | null; stops: Stop[]; extrasCount: number }> {
  const email = getCreds("tech").email;
  const profiles = (await restSelect(
    page,
    `profiles?select=id&email=eq.${encodeURIComponent(email)}`,
  )) as Array<{ id: string }>;
  const techId = profiles[0]?.id ?? null;
  if (!techId) return { techId: null, stops: [], extrasCount: 0 };

  // MyRoutes leaves cancelled visits off the board (a moved route's parked
  // rows, a trashed job's visits), so the oracle does too.
  const rows = (await restSelect(
    page,
    `visits?agent_id=eq.${techId}&scheduled_date=eq.${today()}&status=neq.cancelled` +
      `&select=id,status,property_id,started_at,navigated_at,locations(address,customers(name))` +
      `&order=route_order.asc,id.asc`,
  )) as Array<Record<string, any>>;

  // The board's "Today's Stops (N)" is visits PLUS live jobs and open work
  // orders for this tech today -- MyRoutes.tsx builds orderedStops as
  // [...visits, ...extras]. This oracle counted visits alone, which was only
  // ever equal while the tech had no other stops, and the Jobs suite now
  // creates jobs assigned to this tech. Mirror MyRoutes' two extra queries
  // exactly, filters included, so the oracle and the board agree by
  // construction rather than by luck.
  const jobRows = (await restSelect(
    page,
    `jobs?assigned_agent_id=eq.${techId}&scheduled_date=eq.${today()}` +
      `&deleted_at=is.null&status=in.(unscheduled,scheduled,in_progress,complete)&select=id`,
  )) as Array<{ id: string }>;
  const woRows = (await restSelect(
    page,
    `work_orders?assigned_to=eq.${techId}&scheduled_date=eq.${today()}` +
      `&status=not.in.(closed,cancelled)&select=id`,
  )) as Array<{ id: string }>;

  return {
    techId,
    extrasCount: jobRows.length + woRows.length,
    stops: rows.map((r) => ({
      id: r.id,
      status: r.status,
      property_id: r.property_id,
      started_at: r.started_at,
      navigated_at: r.navigated_at,
      customerName: r.locations?.customers?.name ?? null,
      address: r.locations?.address ?? null,
    })),
  };
}

/**
 * Read one visit's day-start stamp with an ALREADY-captured session.
 *
 * `visitRow` reaches the token through `page.evaluate`, which needs a live
 * page. Tapping Navigate on a phone hands off to the maps app and takes the
 * page with it, so every read after that tap goes through `page.request` —
 * which Playwright scopes to the browser context, not the tab.
 */
async function navigatedAt(page: Page, s: Session, id: string): Promise<string | null> {
  const res = await page.request.get(
    `${s.url}/rest/v1/visits?id=eq.${id}&select=navigated_at`,
    { headers: { Authorization: `Bearer ${s.token}`, apikey: s.anonKey }, failOnStatusCode: false },
  );
  const rows = (await res.json()) as Array<{ navigated_at: string | null }>;
  return rows[0]?.navigated_at ?? null;
}

/** Read one visit back, whole, straight from the server. */
async function visitRow(page: Page, id: string): Promise<Record<string, any> | undefined> {
  const rows = (await restSelect(
    page,
    `visits?id=eq.${id}&select=id,status,started_at,completed_at,navigated_at,` +
      `skip_reason,missed_reason,no_photo_confirmed,created_by,` +
      `gps_verified,gps_lat,gps_lng,gps_distance_meters,gps_checked_at`,
  )) as Array<Record<string, any>>;
  return rows[0];
}

/** Toasts are the app's only "did that land?" signal on this screen. */
const toasts = (page: Page) => page.getByRole("status");

/**
 * The "Get directions" control belonging to ONE named stop row.
 *
 * A row is the div that owns that button as a direct child, and the street line
 * it prints is the only per-row handle the board offers. Keyed off the
 * aria-label rather than the row's classes so a restyle cannot quietly re-point
 * this at nothing — and never `.first()`, which is how the day-start test used
 * to tap one record and then assert against another.
 */
function directionsButton(page: Page, street: string) {
  // Start from the street text and climb one XPath step to its row. The
  // earlier `div:has(> button[...]).filter({ hasText })` asked Playwright to
  // measure the inner text of every row on a 400-stop board; in WebKit that
  // took longer than the click timeout, so the iPhone project could never tap
  // the button even though the app rendered it at once.
  return page
    .getByText(street, { exact: false })
    .locator('xpath=ancestor::div[button[@aria-label="Get directions"]][1]')
    .locator('button[aria-label="Get directions"]');
}

test.describe("technician route board", () => {
  test("asks only for this technician's own stops today", async ({ signedInAsTech }) => {
    const { techId, stops, extrasCount } = await techStops(signedInAsTech);
    if (!techId) test.skip(true, "The technician account has no profile in this tenant");

    const net = NetworkWatcher.attach(signedInAsTech);
    await signedInAsTech.goto("/my-routes");
    await settle(signedInAsTech);

    // `visits` RLS is a single tenant-wide policy — there is no row-level fence
    // to the assigned technician. "A tech only sees their own work" is enforced
    // entirely by these two filters in the client query, so losing either one
    // would put the whole crew's day on one tech's phone with no error anywhere.
    const asked = net.forResource("visits").filter((c) => c.method === "GET");
    expect(asked.length, "the route board never asked for visits").toBeGreaterThan(0);
    const scoped = asked.find(
      (c) => c.url.includes(`agent_id=eq.${techId}`) && c.url.includes(`scheduled_date=eq.${today()}`),
    );
    expect(
      scoped,
      `no visits query carried both the agent and the date filter:\n${asked.map((c) => c.url).join("\n")}`,
    ).toBeTruthy();

    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    expect(net.failures(), net.failures().join("\n")).toEqual([]);

    // And the board rendered the count the server actually returned.
    if (stops.length + extrasCount > 0) {
      await expect(
        signedInAsTech.getByText(new RegExp(`Today's Stops \\(${stops.length + extrasCount}\\)`, "i")),
      ).toBeVisible({ timeout: 15_000 });
    }
  });

  test("a stop opens from the board, which has no links to follow", async ({ signedInAsTech }) => {
    const { stops } = await techStops(signedInAsTech);
    if (!stops.length) test.skip(true, "The technician has no stops scheduled today");
    const stop = stops[0];
    if (!stop.customerName) test.skip(true, "This stop's property has no customer to identify the row by");

    await signedInAsTech.goto("/my-routes");
    await settle(signedInAsTech);

    // Every row here is a <button> with onClick+navigate, not an <a href> — the
    // same shape that made six earlier specs match nothing and skip themselves.
    await signedInAsTech.getByRole("button", { name: new RegExp(stop.customerName, "i") }).first().click();
    await expect(signedInAsTech).toHaveURL(new RegExp(`/visit/${stop.id}`));
  });
});

test.describe("opening a stop", () => {
  test("the visit screen loads the stop, and every column the field flow writes still exists", async ({
    signedInAsTech,
  }) => {
    const { stops } = await techStops(signedInAsTech);
    if (!stops.length) test.skip(true, "The technician has no stops scheduled today");
    const stop = stops[0];

    // The load-bearing assertion. `skip_reason`, `missed_reason`,
    // `no_photo_confirmed`, `created_by`, `navigated_at` and the five `gps_*`
    // columns are all written by this screen and all landed in the schema
    // within the last two days. A dropped one comes back 42703 and `restSelect`
    // throws with the column name in the message — which is exactly the report
    // you want, because in the app the same failure is invisible: the tech gets
    // a green screen and the row never moves.
    const row = await visitRow(signedInAsTech, stop.id);
    expect(row, `visit ${stop.id} did not come back`).toBeTruthy();
    expect(row!.no_photo_confirmed, "no_photo_confirmed is NOT NULL in the schema").not.toBeNull();

    const net = NetworkWatcher.attach(signedInAsTech);
    await signedInAsTech.goto(`/visit/${stop.id}`);
    await settle(signedInAsTech);

    // It loaded THIS stop, not a skeleton: the customer whose pool it is. The
    // name is rendered in several places, only some of them visible at a given
    // width (the mobile header is `md:hidden`), so this asks for whichever one
    // this viewport actually shows rather than pinning a layout.
    if (stop.customerName) {
      await expect(
        signedInAsTech.getByText(stop.customerName).filter({ visible: true }).first(),
      ).toBeVisible({ timeout: 15_000 });
    }
    expect(
      net.schemaFailures(),
      `the visit screen and the database disagree:\n${net.schemaFailures().join("\n")}`,
    ).toEqual([]);
  });

  test("the Opportunities panel reads its notes, and a technician is not offered Create", async ({
    signedInAsTech,
  }) => {
    const { stops } = await techStops(signedInAsTech);
    if (!stops.length) test.skip(true, "The technician has no stops scheduled today");

    const net = NetworkWatcher.attach(signedInAsTech);
    await signedInAsTech.goto(`/visit/${stops[0].id}`);
    await settle(signedInAsTech);
    await signedInAsTech.getByRole("tab", { name: /^pool$/i }).click();
    await settle(signedInAsTech);

    // The panel fetches `checklist_templates?select=*,checklist_items(*)`. That
    // embed depends on the items→templates FK; if it is ever dropped, PostgREST
    // answers "Could not find a relationship" and the panel renders empty
    // rather than erroring — a whole upsell surface silently blank.
    expect(
      net.forResource("checklist_templates").length,
      "the Opportunities panel never asked for its templates",
    ).toBeGreaterThan(0);
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);

    // Opportunities are gated on canEditFields, which excludes agents. A tech
    // reads them at the pool; they do not author them. Scoped to <main> because
    // the sidebar carries its own global "Create".
    await expect(
      signedInAsTech.locator("main").getByRole("button", { name: /^create$/i }),
      "a technician was offered Create on Opportunities — canEditFields regressed",
    ).toHaveCount(0);
  });
});

test.describe("recording chemistry", () => {
  test("a reading is never reported as logged unless it actually stored", async ({ signedInAsTech }) => {
    const getSession = watchConnection(signedInAsTech);
    const { stops } = await techStops(signedInAsTech);
    if (!stops.length) test.skip(true, "The technician has no stops scheduled today");
    const stop = stops[0];

    const before = (await restSelect(
      signedInAsTech,
      `chemical_readings?visit_id=eq.${stop.id}&select=id`,
    )) as unknown[];

    const net = NetworkWatcher.attach(signedInAsTech);
    await signedInAsTech.goto(`/visit/${stop.id}`);
    await settle(signedInAsTech);
    await signedInAsTech.getByRole("tab", { name: /^pool$/i }).click();
    await signedInAsTech.getByRole("button", { name: /log reading/i }).click();

    const dialog = signedInAsTech.getByRole("dialog", { name: /log chemical reading/i });
    await expect(dialog).toBeVisible();
    // The dialog's labels are shadcn <Label>s with no htmlFor, so they are not
    // wired to their inputs and getByLabel finds nothing. Position is the only
    // handle: the fields render in the declared order, pH second after Free Cl.
    const fields = dialog.locator('input[type="number"]');
    await expect(fields).toHaveCount(7);
    await fields.nth(1).fill("7.4");
    await dialog.getByRole("button", { name: /save reading/i }).click();

    // Chemistry is the most-repeated action on a stop, and this is the write
    // that must never disagree with what the tech is told. Two outcomes are
    // acceptable and one is not: "Reading logged" with nothing stored would be
    // a lost test result the tech believes is on file, and a stored reading
    // hidden behind an error would have them dose the pool twice.
    //
    // Today the app sends `water_body_id`, which `chemical_readings` (a view)
    // does not have, so PostgREST rejects the insert with PGRST204 and the tech
    // is correctly told it failed. That is the honest branch, not the good one
    // — see net.schemaFailures() in the failure message below.
    const outcome = await Promise.race([
      toasts(signedInAsTech)
        .filter({ hasText: /reading logged/i })
        .first()
        .waitFor({ state: "visible", timeout: 20_000 })
        .then(() => "logged" as const)
        .catch(() => null),
      toasts(signedInAsTech)
        .filter({ hasText: /could not save reading|error/i })
        .first()
        .waitFor({ state: "visible", timeout: 20_000 })
        .then(() => "refused" as const)
        .catch(() => null),
    ]);
    expect(outcome, "saving a reading produced no feedback at all").not.toBeNull();

    const after = (await restSelect(
      signedInAsTech,
      `chemical_readings?visit_id=eq.${stop.id}&select=id`,
    )) as unknown[];

    if (outcome === "logged") {
      expect(
        after.length,
        "the tech was told 'Reading logged' and nothing was stored for this stop",
      ).toBeGreaterThan(before.length);

      // Undo: the fan-out rows in public.readings are the real storage, and
      // chemical_readings is a view with no DELETE trigger.
      const s = await getSession();
      await restWrite(signedInAsTech, s, "DELETE", `readings?visit_id=eq.${stop.id}`);
      const cleaned = (await restSelect(
        signedInAsTech,
        `chemical_readings?visit_id=eq.${stop.id}&select=id`,
      )) as unknown[];
      expect(cleaned.length, "the test's own reading survived cleanup").toBe(before.length);
    } else {
      expect(
        after.length,
        "the reading was refused on screen but a row landed anyway",
      ).toBe(before.length);
      expect(
        net.schemaFailures().length,
        "a reading was refused for a reason that is not a schema mismatch — read the failure",
      ).toBeGreaterThan(0);
    }
  });
});

test.describe("photos", () => {
  // A 1x1 JPEG. Kept inline rather than as a fixture file so this spec adds no
  // binary to the repo; the app compresses and re-encodes it either way.
  const JPEG = Buffer.from(
    "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a" +
      "HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAA" +
      "AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
    "base64",
  );

  test("a photo taken at the stop lands inside the tenant fence and on this visit", async ({
    signedInAsTech,
  }) => {
    const getSession = watchConnection(signedInAsTech);
    const { stops } = await techStops(signedInAsTech);
    if (!stops.length) test.skip(true, "The technician has no stops scheduled today");
    const stop = stops[0];

    // RLS returns exactly the caller's own tenant, so this is the company id
    // storage will demand as the first path segment.
    const companies = (await restSelect(signedInAsTech, "companies?select=id")) as Array<{ id: string }>;
    expect(companies.length, "the technician's session resolved no company").toBe(1);
    const companyId = companies[0].id;

    const existing = (await restSelect(
      signedInAsTech,
      `visit_photos?visit_id=eq.${stop.id}&select=id`,
    )) as Array<{ id: string }>;
    const known = new Set(existing.map((p) => p.id));

    const net = NetworkWatcher.attach(signedInAsTech);
    await signedInAsTech.goto(`/visit/${stop.id}`);
    await settle(signedInAsTech);

    // The picker is a hidden <input type=file multiple> the screen clicks for
    // the tech; setting it fires the real onChange, which uploads immediately.
    const picker = signedInAsTech.locator('input[type="file"][multiple]');
    await expect(picker).toHaveCount(1);
    await picker.setInputFiles({ name: "e2e-stop.jpg", mimeType: "image/jpeg", buffer: JPEG });

    let photo: Record<string, any> | undefined;
    await expect
      .poll(
        async () => {
          const rows = (await restSelect(
            signedInAsTech,
            `visit_photos?visit_id=eq.${stop.id}&select=id,storage_path,phase,property_id,visit_id`,
          )) as Array<Record<string, any>>;
          photo = rows.find((r) => !known.has(r.id));
          return photo ? 1 : 0;
        },
        { timeout: 45_000, message: "the photo never reached visit_photos" },
      )
      .toBe(1);

    const s = await getSession();
    try {
      // Storage RLS fences `location-photos` on the FIRST path segment being
      // the company id. camera.ts documents the version of this bug that
      // shipped: photos uploaded to a bucket that did not exist, with no tenant
      // prefix, so every checklist photo on every visit was lost after the
      // bytes had already been burned. The exact path is the assertion.
      expect(photo!.storage_path).toBe(
        `location-photos/${companyId}/${stop.property_id}/${photo!.id}.jpg`,
      );
      // `visit_photos_phase_check` allows only before/after/issue/equipment/other.
      // "general" used to fail it and lose the row after a successful upload.
      expect(photo!.phase, "phase must be a value the CHECK constraint allows").toBe("other");
      expect(photo!.visit_id, "the photo was not attached to this stop").toBe(stop.id);

      const storageFailures = net
        .failures()
        .filter((f) => f.includes("object/location-photos"));
      expect(storageFailures, storageFailures.join("\n")).toEqual([]);
    } finally {
      // Undo, in both places. A row without its bytes is a broken thumbnail;
      // bytes without a row are invisible and accumulate one per CI run. The
      // d320/d1200 ladder hangs off the company folder, not the property one.
      await restWrite(signedInAsTech, s, "DELETE", `visit_photos?id=eq.${photo!.id}`);
      await removeObject(signedInAsTech, s, `${companyId}/${stop.property_id}/${photo!.id}.jpg`);
      await removeObject(signedInAsTech, s, `${companyId}/d320/${photo!.id}.jpg`);
      await removeObject(signedInAsTech, s, `${companyId}/d1200/${photo!.id}.jpg`);
    }

    const left = (await restSelect(
      signedInAsTech,
      `visit_photos?visit_id=eq.${stop.id}&select=id`,
    )) as Array<{ id: string }>;
    expect(left.map((p) => p.id).sort(), "the test's own photo survived cleanup").toEqual(
      [...known].sort(),
    );
  });
});

test.describe("skipping a stop", () => {
  // Skip Stop and Undo Skip live only in the sticky action bar, which is
  // `md:hidden` — on a desktop viewport they are in the DOM and invisible, so
  // this block runs at a phone width on both projects rather than skipping.
  test.use({ viewport: { width: 412, height: 915 } });

  test("skipping demands a real reason, stores it, and Undo Skip puts the stop back", async ({
    signedInAsTech,
  }) => {
    const { stops } = await techStops(signedInAsTech);
    if (!stops.length) test.skip(true, "The technician has no stops scheduled today");
    const stop = stops[0];
    if (stop.status !== "scheduled" && stop.status !== "in_progress") {
      test.skip(true, `This stop is already '${stop.status}', so there is nothing to skip`);
    }

    const net = NetworkWatcher.attach(signedInAsTech);
    await signedInAsTech.goto(`/visit/${stop.id}`);
    await settle(signedInAsTech);

    const reason = "E2E — gate locked, restored by this test";
    await signedInAsTech.getByRole("button", { name: /skip stop/i }).click();
    const dialog = signedInAsTech.getByRole("alertdialog", { name: /skip this stop\?/i });
    await expect(dialog).toBeVisible();

    // The length guard is the point of the dialog. A skipped stop is the only
    // outcome on this screen the office cannot reconstruct from anything else,
    // so "ok" or a stray keypress must not be able to close it.
    const confirm = dialog.getByRole("button", { name: /^skip$/i });
    await dialog.getByRole("textbox").fill("ab");
    await expect(confirm, "a two-character reason was accepted").toBeDisabled();
    await dialog.getByRole("textbox").fill(reason);
    await expect(confirm).toBeEnabled();
    await confirm.click();

    // Unlike every other write on this screen, the skip does NOT go through the
    // offline outbox — it is a bare update. A skip taken with no signal is lost,
    // which makes landing it worth asserting on the server rather than on the
    // button that just changed to "Undo Skip".
    await expect
      .poll(async () => (await visitRow(signedInAsTech, stop.id))?.status, { timeout: 20_000 })
      .toBe("skipped");
    expect((await visitRow(signedInAsTech, stop.id))?.skip_reason).toBe(reason);

    // The app's own undo is the cleanup — and is itself worth guarding, because
    // it must clear the reason as well as the status. A stop left 'scheduled'
    // with a stale skip_reason reads as skipped to every report that joins on it.
    await signedInAsTech.getByRole("button", { name: /undo skip/i }).click();
    await expect
      .poll(async () => (await visitRow(signedInAsTech, stop.id))?.status, { timeout: 20_000 })
      .toBe("scheduled");

    const restored = await visitRow(signedInAsTech, stop.id);
    expect(restored?.skip_reason, "Undo Skip left the skip reason behind").toBeNull();
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
  });
});

test.describe("starting the day", () => {
  test("tapping Navigate stamps the day start once and never moves it", async ({ signedInAsTech }) => {
    const getSession = watchConnection(signedInAsTech);
    const { stops } = await techStops(signedInAsTech);
    if (!stops.length) test.skip(true, "The technician has no stops scheduled today");

    // NOT stops[0], and not `.first()`.
    //
    // This test used to tap the first "Get directions" on the board and then
    // poll stops[0]. Those are different rows, for two reasons the board makes
    // no secret of. MyRoutes renders a MERGED list — visits + jobs + work
    // orders — so the first row need not be a visit at all; and it renders the
    // directions button only for `!isDone && stop.address`, so a completed
    // first stop has no button and `.first()` silently slides down the list.
    // MEASURED on the volume tenant: this technician's stops[0] (route_order 1)
    // was `completed`, and the first button on screen belonged to the visit at
    // route_order 3 — which still carried a navigated_at from an earlier run of
    // this test, stamped there and then never cleaned up because the finally
    // block restored stops[0] instead.
    //
    // So pick a stop that will certainly render a button, then click THAT row's
    // button, addressed by the street line the row prints.
    const streetCount = new Map<string, number>();
    for (const v of stops) {
      if (v.address) streetCount.set(v.address, (streetCount.get(v.address) ?? 0) + 1);
    }
    const target = stops.find(
      (v) =>
        v.status !== "completed" &&
        !v.navigated_at &&
        !!v.address &&
        streetCount.get(v.address) === 1,
    );
    if (!target) test.skip(true, "No unstamped, uncompleted stop with a distinct address today");
    const stop = target!;
    const street = stop.address!;

    // On a desktop UA openNavigation aims window.open at Google Maps. Stub it:
    // the subject is the stamp, and the run must not chase a maps host (whose
    // referrer is not on the owner's API key allowlist anyway).
    await signedInAsTech.addInitScript(() => {
      window.open = () => null;
    });

    await signedInAsTech.goto("/my-routes");
    await settle(signedInAsTech);

    const directions = directionsButton(signedInAsTech, street);

    // If the street line ever stops identifying exactly one row, this test is
    // back to guessing which record it tapped — which is the whole defect.
    await expect(directions, `"${street}" does not name exactly one stop row`).toHaveCount(1, {
      timeout: 20_000,
    });

    const s = await getSession();
    try {
      await directions.click();

      // visits.navigated_at is where the tech's day start comes from — payroll
      // and day-length reporting read it, falling back to started_at. This write
      // was dead for a stretch (the column did not exist, every tap 42703'd) and
      // it is deliberately best-effort, so a failure is swallowed and nothing on
      // screen changes. The server is the only witness.
      await expect
        .poll(async () => await navigatedAt(signedInAsTech, s, stop.id), {
          timeout: 20_000,
          message: "tapping Navigate never stamped navigated_at",
        })
        .not.toBeNull();
      const first = await navigatedAt(signedInAsTech, s, stop.id);

      // First tap wins: the update carries `.is('navigated_at', null)`. Without
      // it, a tech who re-opens directions mid-route pushes their recorded start
      // later and loses the front of their day. The in-memory guard is per page
      // load, so the second tap needs a fresh load to reach the server.
      //
      // A fresh PAGE, not reload(). On an Android user agent getNavigationUrl
      // returns `google.navigation:q=…` and openNavigation assigns it to
      // window.location — the handset hands off to Google Maps and the tech
      // leaves the app, which is correct. Chromium has no handler for that
      // scheme, so the tab detaches and reload() dies with "Not attached to an
      // active page". Coming back on a new page is what the tech does anyway,
      // and it keeps the first tap's real hand-off in the test instead of
      // stubbing the behaviour under test out of the mobile project.
      const again = await signedInAsTech.context().newPage();
      await again.addInitScript(() => {
        window.open = () => null;
      });
      await again.goto("/my-routes");
      await settle(again);
      const directionsAgain = directionsButton(again, street);
      await expect(directionsAgain).toHaveCount(1, { timeout: 20_000 });
      await directionsAgain.click();
      await again.waitForTimeout(2_000);
      expect(
        await navigatedAt(again, s, stop.id),
        "a second tap moved the day start",
      ).toBe(first);
    } finally {
      await restWrite(signedInAsTech, s, "PATCH", `visits?id=eq.${stop.id}`, { navigated_at: null });
    }
  });
});

test.describe("capturing an opportunity", () => {
  /**
   * FIXED DEFECT — this test is what caught it, so it stays.
   *
   * `saveChecklist` (VisitDetail.tsx) inserted `requires_photo` and `photo_path`
   * into `checklist_items`, which had neither column — both were lost in the
   * Aug-2 rebuild. PostgREST rejected the whole insert with PGRST204, the result
   * was never destructured, and so the template row landed with ZERO items while
   * the technician was told "Opportunity created". An upsell typed at the
   * poolside was discarded on the way to the database, silently.
   *
   * LocationDetail did the same insert without those two fields, which is why
   * the identical action worked from the property page and not from a visit.
   *
   * The columns are restored and the insert now checks its error. This asserts
   * the notes actually survive the round trip.
   *
   * Runs as the owner: Opportunities are gated on canEditFields, which excludes
   * agents, so the technician fixture can never reach this button.
   */

  test("an opportunity keeps the notes the tech typed with it", async ({ signedIn }) => {
    const getSession = watchConnection(signedIn);
    const stops = (await restSelect(
      signedIn,
      `visits?scheduled_date=eq.${today()}&select=id,property_id&limit=1`,
    )) as Array<{ id: string; property_id: string }>;
    if (!stops.length) test.skip(true, "No stops scheduled today in this tenant");
    const stop = stops[0];

    const name = `E2E opportunity ${Date.now()}`;
    const note = "E2E — replace the cartridge filter";

    await signedIn.goto(`/visit/${stop.id}`);
    await settle(signedIn);
    await signedIn.getByRole("tab", { name: /^pool$/i }).click();
    // Scoped to <main>: the sidebar has a global "Create" of its own.
    await signedIn.locator("main").getByRole("button", { name: /^create$/i }).click();

    const dialog = signedIn.getByRole("dialog", { name: /create opportunity/i });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox").first().fill(name);
    await dialog.getByRole("textbox").nth(1).fill(note);
    await dialog.getByRole("button", { name: /^create$/i }).click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });

    let templateId: string | undefined;
    try {
      const rows = (await restSelect(
        signedIn,
        `checklist_templates?property_id=eq.${stop.property_id}` +
          `&name=eq.${encodeURIComponent(name)}&select=id,name,checklist_items(id,label)`,
      )) as Array<{ id: string; checklist_items: Array<{ label: string }> }>;
      expect(rows.length, "the opportunity itself was not stored").toBe(1);
      templateId = rows[0].id;

      expect(
        rows[0].checklist_items.map((i) => i.label),
        "the tech was told the opportunity was created and its notes were discarded",
      ).toEqual([note]);
    } finally {
      if (templateId) {
        // Undo. checklist_items cascade off the template.
        const s = await getSession();
        await restWrite(signedIn, s, "DELETE", `checklist_templates?id=eq.${templateId}`);
      }
    }
  });
});
