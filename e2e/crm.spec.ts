import { test, expect } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";

/**
 * The rest of the CRM: customers, pools, photos, scheduling.
 *
 * Broad rather than deep, on purpose. Nearly every real defect in this project
 * has been a client asking the database for something that is not there —
 * `visits.location_id`, the `visit-photos` bucket, `v_route_map_stops`,
 * `request_type` after the rename. None produced a visible error; the screen
 * just came up empty. `schemaFailures()` catches that whole class in one line.
 */

const SURFACES = [
  { path: "/customers", name: "Customers", expects: "customers" },
  { path: "/pools", name: "Pools", expects: "properties" },
  { path: "/photos", name: "Photos", expects: "location_photos" },
  { path: "/schedule", name: "Schedule", expects: "visits" },
  { path: "/tasks", name: "Tasks", expects: "tasks" },
  { path: "/expenses", name: "Expenses", expects: "expenses" },
] as const;

for (const s of SURFACES) {
  test(`${s.name} loads and queries ${s.expects}`, async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto(s.path);
    await settle(signedIn);

    expect(net.schemaFailures(), `schema mismatch on ${s.path}:\n${net.schemaFailures().join("\n")}`).toEqual([]);
    expect(net.failures(), `failed calls on ${s.path}:\n${net.failures().join("\n")}`).toEqual([]);
  });
}

test("route map asks for the unified stop view", async ({ signedIn }) => {
  const net = NetworkWatcher.attach(signedIn);
  await signedIn.goto("/map");
  await settle(signedIn);

  // v_route_map_stops did not exist for the life of this page. The query errored,
  // the handler fell back to an empty offline cache, and the map rendered blank —
  // indistinguishable from "no stops today". A 404 here means it is missing again.
  const stops = net.forResource("v_route_map_stops");
  expect(stops.length, "route map never queried v_route_map_stops").toBeGreaterThan(0);
  expect(
    stops.filter((c) => c.status >= 400),
    `v_route_map_stops failed:\n${stops.map((c) => `${c.status} ${c.body ?? ""}`).join("\n")}`,
  ).toEqual([]);
});

test("customer detail opens without a schema mismatch", async ({ signedIn }) => {
  await signedIn.goto("/customers");
  await settle(signedIn);

  const link = signedIn.locator('a[href^="/customer/"]').first();
  if ((await link.count()) === 0) test.skip(true, "No customers on this account");

  const net = NetworkWatcher.attach(signedIn);
  await link.click();
  await settle(signedIn);

  // The detail page fans out across properties, invoices, quotes, jobs, visits
  // and photos, so it exercises more renamed-column surface than any other screen.
  expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
  expect(net.failures(), net.failures().join("\n")).toEqual([]);
});

test("photos page reads through the location_photos compat view", async ({ signedIn }) => {
  const net = NetworkWatcher.attach(signedIn);
  await signedIn.goto("/photos");
  await settle(signedIn);

  // location_photos deliberately keeps the OLD column vocabulary (photo_url,
  // category, request_id) over visit_photos' current names. If someone
  // "modernises" one of those aliases, every photo caller breaks at once and
  // this is where it shows up.
  expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
});

test("no page leaves a hanging 5xx", async ({ signedIn }) => {
  const net = NetworkWatcher.attach(signedIn);
  for (const s of SURFACES) {
    await signedIn.goto(s.path);
    await settle(signedIn, 10_000);
  }
  const serverErrors = net.calls.filter((c) => c.status >= 500);
  expect(
    serverErrors.map((c) => `${c.status} ${c.resource}`),
    "server errors while walking the CRM",
  ).toEqual([]);
});
