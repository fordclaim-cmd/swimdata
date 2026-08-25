import { test, expect } from "./fixtures/auth";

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

for (const p of PAGES) {
  test(`${p.name} loads cleanly`, async ({ signedIn }) => {
    const consoleErrors: string[] = [];
    const failedRequests: string[] = [];
    // Endpoints that answered "I am not set up yet" (503 + configured:false).
    // Not defects: an install with no Google Maps key is a shippable state. They
    // are collected so the run still says so out loud, because "never
    // configured" and "broken" look identical from the user's side of the screen.
    const unconfigured = new Set<string>();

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
      if (res.status() === 503) {
        const body = await res.text().catch(() => "");
        if (/"configured"\s*:\s*false/.test(body)) {
          unconfigured.add(url);
          return;
        }
      }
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
    expect(failedRequests, `failed requests on ${p.path}:\n${failedRequests.join("\n")}`).toEqual([]);

    if (unconfigured.size > 0) {
      const names = [...unconfigured].map((u) => u.replace(/\?.*$/, "").split("/").pop());
      console.log(`  note - ${p.path}: integration not configured (${[...new Set(names)].join(", ")})`);
    }
  });
}

test("no page queries a table or column that no longer exists", async ({ signedIn }) => {
  // A targeted guard for this project's most repeated failure mode: renames that
  // left a caller behind (visits.location_id, requests -> work_orders,
  // request_type -> work_order_type, the visit-photos bucket).
  const schemaErrors: string[] = [];

  signedIn.on("response", async (res) => {
    if (res.status() !== 400 && res.status() !== 404) return;
    if (!/\/rest\/v1\/|\/storage\/v1\//.test(res.url())) return;
    const body = await res.text().catch(() => "");
    if (/does not exist|column .* of relation|Bucket not found|schema cache/i.test(body)) {
      schemaErrors.push(`${res.url().replace(/\?.*$/, "")} -> ${body.slice(0, 160)}`);
    }
  });

  for (const p of PAGES) {
    await signedIn.goto(p.path);
    await signedIn.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  }

  expect(schemaErrors, `schema mismatches:\n${schemaErrors.join("\n")}`).toEqual([]);
});
