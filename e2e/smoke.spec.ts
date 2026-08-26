import { test, expect } from "./fixtures/auth";
import { restSelect } from "./fixtures/api";
import type { Page } from "@playwright/test";

/**
 * Every significant page loads, with no console errors and no failed requests.
 *
 * Deliberately shallow and wide. Most of what has broken in this project was not
 * subtle logic — it was a page querying a column that had been renamed, a bucket
 * that did not exist, or a status value absent from an enum. All of those show
 * up as a red console line or a 4xx the moment the page mounts, and none of them
 * were caught by the unit suite.
 */

const PAGES: Array<{ path: string; name: string; adminOnly?: boolean }> = [
  { path: "/home", name: "Home" },
  { path: "/my-routes", name: "My Routes" },
  { path: "/routes/dashboard", name: "Route Dashboard" },
  { path: "/requests", name: "Work Orders" },
  { path: "/jobs", name: "Jobs" },
  { path: "/quotes", name: "Quotes", adminOnly: true },
  { path: "/invoices", name: "Invoices", adminOnly: true },
  { path: "/customers", name: "Customers", adminOnly: true },
  { path: "/pools", name: "Pools", adminOnly: true },
  { path: "/photos", name: "Photos", adminOnly: true },
  { path: "/settings", name: "Settings", adminOnly: true },
  { path: "/tasks", name: "Tasks" },
  { path: "/map", name: "Map" },
];

/** Console noise that is not a defect. */
const IGNORED = [
  /favicon/i,
  /Download the React DevTools/i,
  /Missing `Description` or `aria-describedby`/i, // radix a11y warning, not a failure
  /ResizeObserver loop/i,
  /\[vite\]/i,
];

// ─────────────────────────────────────────────────────────────────────────────
// Schema drift: what it looks like on the wire.
//
// PostgREST hands back a JSON body carrying the SQLSTATE (or its own PGRST*
// code) plus a message. Matching on both is deliberate — the codes are stable
// across PostgREST versions and the prose is not, but the prose is what makes a
// failure readable, and older/self-hosted gateways have shipped one without the
// other.
//
// 22P02 is on this list for a reason that is easy to miss: `customers.status =
// 'client'` is not a column mistake at all, it is a value absent from an enum.
// A checker that only knows about columns walks straight past it.
// ─────────────────────────────────────────────────────────────────────────────

const DRIFT_CODES = [
  "42703", // undefined column        — select=location_id on a table that has property_id
  "42P01", // undefined table
  "22P02", // invalid text representation — includes "invalid input value for enum"
  "PGRST200", // no relationship between two resources (a bad embed)
  "PGRST202", // no such function (a renamed or dropped RPC)
  "PGRST204", // no such column, on a write
  "PGRST205", // no such table in the schema cache
];

const DRIFT_PROSE = [
  /column .+ does not exist/i,
  /column .+ of relation .+ does not exist/i,
  /relation .+ does not exist/i,
  /could not find (the (table|function|column)|a relationship)/i,
  /invalid input value for enum/i,
  /schema cache/i,
  /Bucket not found/i,
];

/**
 * Names the drift in a response body, or returns null.
 *
 * Null for anything that is merely a failure — a unique-violation, an RLS
 * refusal, a bad argument. Those are the app disagreeing with itself or with a
 * user, not the app disagreeing with the database's shape, and folding them in
 * here would make this signal mean nothing.
 */
function schemaDrift(body: string): string | null {
  if (!body) return null;
  let code: string | null = null;
  try {
    const parsed = JSON.parse(body) as { code?: unknown; message?: unknown };
    if (typeof parsed.code === "string") code = parsed.code;
  } catch {
    // Not JSON — fall through to the prose match.
  }
  if (code && DRIFT_CODES.includes(code)) return `${code}: ${body.slice(0, 200)}`;
  const hit = DRIFT_PROSE.find((re) => re.test(body));
  return hit ? body.slice(0, 200) : null;
}

for (const p of PAGES) {
  test(`${p.name} loads cleanly`, async ({ signedIn }) => {
    const consoleErrors: string[] = [];
    const failedRequests: string[] = [];
    // Endpoints that answered "I am not set up yet" (503 + configured:false).
    // Not defects: an install with no Google Maps key is a shippable state. They
    // are collected so the run still says so out loud, because "never
    // configured" and "broken" look identical from the user's side of the screen.
    const unconfigured = new Set<string>();
    // A subset of failedRequests, kept separately only so the message can say
    // "this is a rename, go and look at the select string" rather than leaving
    // someone to read a status code and guess.
    const drift: string[] = [];

    // Captured with their source URL and filtered at assertion time, not here.
    // The response handler has to await res.text() to classify a 503, so the
    // console event for the same request always arrives first -- deciding at
    // capture time would race and let the line through.
    const rawConsole: Array<{ text: string; url: string }> = [];

    signedIn.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text();
      if (IGNORED.some((re) => re.test(text))) return;
      // Chrome logs a bare "Failed to load resource" for every non-2xx, with no
      // URL in the text; the URL is on the location.
      rawConsole.push({ text, url: msg.location()?.url ?? "" });
    });

    signedIn.on("response", async (res) => {
      if (res.status() < 400) return;
      const url = res.url();
      if (IGNORED.some((re) => re.test(url))) return;
      const body = await res.text().catch(() => "");
      if (res.status() === 503 && /"configured"\s*:\s*false/.test(body)) {
        unconfigured.add(url);
        return;
      }
      const named = schemaDrift(body);
      if (named) drift.push(`${url.replace(/\?.*$/, "")} -> ${named}`);
      // 401/403 on a page this account cannot see is the guard working, not a
      // bug — those are asserted separately below via the redirect.
      failedRequests.push(`${res.status()} ${url.replace(/\?.*$/, "")}`);
    });

    await signedIn.goto(p.path);
    // Let queries settle; these pages fire several in parallel on mount.
    await signedIn.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});

    // Now that every response has been classified, drop the console lines that
    // are just the browser narrating an endpoint we already know is unconfigured.
    consoleErrors.push(...rawConsole.filter((c) => !c.url || !unconfigured.has(c.url)).map((c) => c.text));

    expect(consoleErrors, `console errors on ${p.path}:\n${consoleErrors.join("\n")}`).toEqual([]);
    expect(
      failedRequests,
      `failed requests on ${p.path}:\n${failedRequests.join("\n")}` +
        (drift.length ? `\n\nSCHEMA DRIFT — the query names something the database does not have:\n${drift.join("\n")}` : ""),
    ).toEqual([]);

    if (unconfigured.size > 0) {
      const names = [...unconfigured].map((u) => u.replace(/\?.*$/, "").split("/").pop());
      console.log(`  note - ${p.path}: integration not configured (${[...new Set(names)].join(", ")})`);
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// WHAT A BROWSER WALK CAN AND CANNOT SEE
//
// There used to be a test here called "no page queries a table or column that
// no longer exists". It walked the thirteen PAGES above watching for a 400/404
// whose body said "does not exist", and it caught NONE of the ten schema-drift
// defects found in this codebase. Four separate reasons, all structural:
//
//   1. EDGE FUNCTIONS ARE INVISIBLE. `visits.location_id` in
//      analyze-visit-photos and process-automations is queried by Deno on
//      Supabase's side. No response ever reaches the browser, so no listener on
//      a Playwright Page can ever observe it. This is not a gap that a longer
//      walk closes.
//   2. MOST ROUTES ARE NEVER OPENED. src/App.tsx declares about forty
//      authenticated routes; PAGES lists thirteen. `invoices.location_id` is on
//      /invoices/new, `equipment.*` on a pool detail, `company_settings.email`
//      on a settings tab nobody navigated to.
//   3. MOUNT IS NOT THE ONLY TIME QUERIES FIRE. The InvoiceCreate link read and
//      the archive-customer cascade both run behind a click. A page that loads
//      cleanly says nothing about them.
//   4. IT DID NOT KNOW WHAT IT WAS LOOKING AT. `customers.status = 'client'`
//      answers 22P02 "invalid input value for enum" — no "does not exist"
//      anywhere in it — so even a request the walk DID observe was let through.
//
// And on its own thirteen pages it asserted a strict subset of what the
// per-page tests above already assert (any 4xx at all), for a second full walk
// and 34.8s of a 45s budget. A test whose name promises a class it structurally
// cannot cover is worse than no test: it is the reason nobody went looking for
// the ten defects.
//
// So the walk is narrowed to what a browser genuinely proves — the screens
// listed below, at mount, in a real session — and the sweep of every select
// string in the repo against information_schema belongs to the static schema
// audit, which is the only thing that can see all four cases above.
// ─────────────────────────────────────────────────────────────────────────────

/** apikey, bearer and origin, observed from a request the app itself made. */
async function pageCredentials(page: Page): Promise<{ url: string; apikey: string; token: string }> {
  const seen = page.waitForRequest(
    (r) => /\/rest\/v1\//.test(r.url()) && !!r.headers()["apikey"],
    { timeout: 20_000 },
  );
  await page.goto("/customers");
  const req = await seen;
  const origin = req.url().match(/^(https?:\/\/[^/]+)/);
  if (!origin) throw new Error("could not read the project origin from a live request");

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
  return { url: origin[1], apikey: req.headers()["apikey"], token };
}

/**
 * Issue one PostgREST GET *from inside the page*.
 *
 * Not page.request.get: that goes out on Playwright's own context and never
 * touches the page's network stack, so the `response` listener under test would
 * never see it. Firing it through the page's own fetch means the probe travels
 * exactly the path a real query travels, and the detector is proven end to end
 * rather than as a regex over a hand-written string.
 */
async function probeFromPage(
  page: Page,
  creds: { url: string; apikey: string; token: string },
  path: string,
): Promise<void> {
  await page.evaluate(
    async (a) => {
      await fetch(`${a.url}/rest/v1/${a.path}`, {
        headers: { apikey: a.apikey, Authorization: `Bearer ${a.token}` },
      }).catch(() => undefined);
    },
    { ...creds, path },
  );
}

test("the schema-drift detector recognises the drift this project has actually shipped", async ({
  signedIn,
}) => {
  // A guard nobody tested is theatre, and the guard this replaced was theatre.
  // Every probe below is a query that WAS in this codebase and was rejected in
  // production while `npx tsc --noEmit` exited 0 — a PostgREST select string is
  // an opaque string to TypeScript, so naming a column that does not exist
  // typechecks perfectly and fails only when someone opens the screen.
  const creds = await pageCredentials(signedIn);

  const caught = new Map<string, string>();
  const observed = new Set<string>();
  signedIn.on("response", async (res) => {
    if (!/\/rest\/v1\//.test(res.url())) return;
    const path = decodeURIComponent(res.url().split("/rest/v1/")[1] ?? "");
    observed.add(path);
    if (res.status() < 400) return;
    const named = schemaDrift(await res.text().catch(() => ""));
    if (named) caught.set(path, named);
  });

  // Real defects, verbatim. The last one is the case a column-only checker
  // cannot see: the column exists, the VALUE is not in the enum.
  const shouldBeCaught = [
    "visits?select=location_id&limit=1",
    "invoices?select=location_id&limit=1",
    "route_assignments?select=location_id&limit=1",
    "invoice_locations?select=location_id&limit=1",
    "tasks?select=location_id&limit=1",
    "company_settings?select=company_email&limit=1",
    "email_send_state?select=batch_size&limit=1",
    "customers?select=id&status=eq.client&limit=1",
  ];
  // The same tables and the same screens' real columns. If the detector fired
  // on any of these it would cry drift on every green run and be switched off
  // inside a week.
  const shouldBeClean = [
    "visits?select=id,property_id,agent_id&limit=1",
    "invoices?select=id,property_id&limit=1",
    "route_assignments?select=id,property_id&limit=1",
    "customers?select=id&status=eq.active&limit=1",
  ];

  for (const p of [...shouldBeCaught, ...shouldBeClean]) await probeFromPage(signedIn, creds, p);
  await signedIn.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});

  const missed = shouldBeCaught.filter((p) => !caught.has(p));
  expect(
    missed,
    `the detector let a KNOWN defect through. These were requested and either never observed ` +
      `or not classified as drift:\n  ${missed.join("\n  ")}\n` +
      `observed paths: ${[...observed].join(", ")}`,
  ).toEqual([]);

  const falsePositives = shouldBeClean.filter((p) => caught.has(p));
  expect(
    falsePositives,
    `the detector called a perfectly valid query schema drift:\n` +
      falsePositives.map((p) => `  ${p} -> ${caught.get(p)}`).join("\n"),
  ).toEqual([]);

  // And the failures this project produces that are NOT drift. These are real
  // response bodies from this database; classifying any of them as drift would
  // send someone hunting a rename that never happened.
  for (const body of [
    '{"code":"23505","details":"Key (company_id, route_assignment_id, scheduled_date) already exists.","message":"duplicate key value violates unique constraint \\"visits_assignment_date_uk\\""}',
    '{"code":"42501","message":"new row violates row-level security policy for table \\"visits\\""}',
    '{"code":"23503","message":"insert or update on table \\"visits\\" violates foreign key constraint \\"visits_property_id_fkey\\""}',
    '{"error":"Connect a Stripe account before taking card payments.","code":"not_connected"}',
    "",
  ]) {
    expect(schemaDrift(body), `classified a non-schema failure as drift: ${body.slice(0, 120)}`).toBeNull();
  }
});

test("the screens this suite opens fire no mount-time query the database rejects as unknown", async ({
  signedIn,
}) => {
  // Deliberately generous: this walks roughly three times the routes the old
  // version did, including the detail and settings screens where four of the
  // ten known defects actually lived, and each page is given time to settle.
  // The 45s default was ~10s of headroom over a 34.8s walk, which is what made
  // it flake whenever the dev server was busy — the fix is to state the real
  // budget rather than to walk less.
  test.setTimeout(300_000);

  const drift: string[] = [];
  const canaryDrift: string[] = [];
  const seen = new Set<string>();
  // Anti-vacuity. A sweep that observes nothing passes exactly as loudly as one
  // that observes everything, and this test's whole predecessor was a green row
  // that proved nothing for months.
  let apiResponses = 0;
  /** Bucket for the deliberate probe at the end. See THE CANARY below. */
  const CANARY = "visits?select=location_id&limit=1";

  signedIn.on("response", async (res) => {
    if (!/\/rest\/v1\/|\/storage\/v1\/|\/functions\/v1\//.test(res.url())) return;
    apiResponses++;
    if (res.status() < 400) return;
    const named = schemaDrift(await res.text().catch(() => ""));
    if (!named) return;
    const key = `${res.url().replace(/\?.*$/, "")} -> ${named}`;
    // Matched on the exact probe rather than on the table, so a genuine defect
    // on /visits can never be mistaken for the canary and quietly excused.
    if (decodeURIComponent(res.url()).includes(CANARY)) {
      canaryDrift.push(key);
      return;
    }
    if (seen.has(key)) return;
    seen.add(key);
    drift.push(key);
  });

  // Ids for the detail routes, read up front. A detail screen with no row to
  // open renders its empty state and queries nothing, which would look like a
  // pass — so what was resolvable is reported alongside the result.
  // Resolved one at a time and never fatal: a table this account cannot read is
  // a reason to skip that detail screen, not to fail the sweep before it starts.
  const first = async (path: string): Promise<string | null> => {
    try {
      const rows = (await restSelect(signedIn, path)) as Array<{ id: string }>;
      return rows[0]?.id ?? null;
    } catch {
      return null;
    }
  };
  const invoiceId = await first("invoices?select=id&limit=1");
  const customerId = await first("customers?select=id&limit=1");
  const propertyId = await first("properties?select=id&limit=1");
  const quoteId = await first("quotes?select=id&limit=1");
  const jobId = await first("jobs?select=id&limit=1");
  const requestId = await first("work_orders?select=id&limit=1");
  const visitId = await first("visits?select=id&limit=1");

  const routes: string[] = [
    ...PAGES.map((p) => p.path),
    // The rest of src/App.tsx's authenticated surface that needs no id.
    "/schedule",
    "/routes/builder",
    "/routes/assignments",
    "/payments",
    "/expenses",
    "/leads",
    "/reports",
    "/reports/comms",
    "/reports/customer-reports",
    "/photos/pending",
    "/notifications",
    "/profile",
    "/search",
    "/invoices/new",
    "/quotes/new",
    "/requests/new",
    "/jobs/new",
    "/tasks/new",
    "/add",
    // Every settings tab. Settings mounts ONE tab at a time, so /settings on
    // its own proves nothing about the other seventeen — and one of the ten
    // known defects (company_settings.company_email) lived on exactly such a
    // tab.
    ...[
      "company-settings", "branding", "business-profiles", "products-services",
      "custom-fields", "online-payments", "expense-tracking", "client-hub",
      "payments", "billing", "profile", "users", "notifications", "data",
      "duplicates", "integrations", "app-versions", "audit-log", "email-log",
    ].map((t) => `/settings?tab=${t}`),
    // Detail screens, which is where a select string gets long enough to drift.
    ...(invoiceId ? [`/invoices/${invoiceId}`, `/invoices/${invoiceId}/collect-payment`] : []),
    ...(customerId ? [`/customer/${customerId}`] : []),
    ...(propertyId ? [`/location/${propertyId}`] : []),
    ...(quoteId ? [`/quotes/${quoteId}`, `/quotes/${quoteId}/collect-deposit`] : []),
    ...(jobId ? [`/jobs/${jobId}`] : []),
    ...(requestId ? [`/requests/${requestId}`] : []),
    ...(visitId ? [`/visit/${visitId}`] : []),
  ];

  for (const path of routes) {
    await signedIn.goto(path);
    // 8s, not 20s: nothing here waits for a screen to be USABLE, only for its
    // mount-time queries to have gone out and come back. Several of these
    // screens poll, so networkidle would spend its whole budget on them.
    await signedIn.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
  }

  // THE CANARY. One query naming a column that has not existed since the rename
  // to property_id, fired through the page's own fetch at the end of the walk.
  //
  // Without it, "no drift found" and "the listener never ran" are the same
  // green row — which is exactly how the test this replaced stayed green for
  // months over ten live defects. The canary makes the wiring assert itself:
  // the response has to reach the listener, be classified, and land in `drift`,
  // or this test fails whatever the screens did.
  await probeFromPage(signedIn, await pageCredentials(signedIn), CANARY);
  await signedIn.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});

  expect(
    canaryDrift,
    `a deliberately broken query (${CANARY}) was fired through the page and this test did not ` +
      `notice. The listener, the classifier or the URL matching is broken, so a clean result here ` +
      `means nothing at all.`,
  ).not.toEqual([]);

  const unresolved = Object.entries({ invoiceId, customerId, propertyId, quoteId, jobId, requestId, visitId })
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (unresolved.length) {
    console.log(`  note - no row to open for: ${unresolved.join(", ")} — those detail screens were not walked`);
  }

  expect(
    apiResponses,
    `${routes.length} screens were walked and only ${apiResponses} Supabase responses were seen. ` +
      `Either the listener stopped matching the project's URLs or the screens stopped querying — ` +
      `either way this test is no longer looking at anything.`,
  ).toBeGreaterThan(routes.length);

  expect(
    drift,
    `${routes.length} screens walked, ${apiResponses} Supabase responses observed. These asked the ` +
      `database for something it does not have:\n` + drift.join("\n"),
  ).toEqual([]);
});
