import { test, expect } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";
import { restSelect } from "./fixtures/api";
import type { Page } from "@playwright/test";

/**
 * CRM write paths: creating a work order, a task and a lead, and archiving a
 * client.
 *
 * The suite could read every one of these tables and had never written to one,
 * which is how two primary create paths came to be completely dead — POSTing a
 * `location_id` column that the requests→work_orders rename removed — while 128
 * tests reported green. Reads cannot catch that. Only a POST can.
 *
 * Archive is here for the opposite reason: it was broken for months in a way
 * that was invisible even to the user. It updated work orders and jobs with
 * status literals that are not in the enums, so Postgres rejected the update,
 * the error was never inspected, and an archived client's pools stayed on live
 * routes. Every one of the seven cascade writes is asserted below, because six
 * of them still go unchecked in the code.
 *
 * Every test builds its own rows and deletes them again. Nothing here touches
 * the tenant's seeded fixtures: archiving deletes future scheduled visits, and
 * this tenant has three visits today that other specs read.
 */

/* ── REST write helpers ───────────────────────────────────────────────────
 * e2e/fixtures/api.ts exposes only restSelect (GET), and it is shared with
 * other specs, so the write half lives here rather than being bolted onto it.
 * Same session, same headers — RLS and the tenant fence apply exactly as they
 * do in the app.
 */

let conn: { url: string; anonKey: string } | null = null;

/** Project URL and anon key, observed from a request the app itself makes. */
async function connection(page: Page): Promise<{ url: string; anonKey: string }> {
  if (conn) return conn;
  const seen = page.waitForRequest(
    (r) => /\/rest\/v1\//.test(r.url()) && !!r.headers()["apikey"],
    { timeout: 20_000 },
  );
  await page.goto("/customers");
  const req = await seen;
  const m = req.url().match(/^(https?:\/\/[^/]+)/);
  if (!m) throw new Error(`Could not read the project URL from ${req.url()}`);
  conn = { url: m[1], anonKey: req.headers()["apikey"] };
  return conn;
}

/** The app's own access token, as it stored it. */
async function accessToken(page: Page): Promise<string> {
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

async function restCall(
  page: Page,
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ status: number; text: string; rows: Array<Record<string, unknown>> }> {
  const { url, anonKey } = await connection(page);
  const token = await accessToken(page);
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
  const text = await res.text();
  let rows: Array<Record<string, unknown>> = [];
  try {
    const parsed = JSON.parse(text);
    rows = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    // Errors come back as a PostgREST object; the raw text is what matters.
  }
  return { status: res.status(), text, rows };
}

/**
 * Rows to remove after the current test, in the order they must go.
 *
 * Order is not cosmetic. customers→properties/jobs is ON DELETE RESTRICT (409
 * if the customer goes first) while customers→work_orders is SET NULL, which is
 * worse — the child survives as an orphan nobody can trace back. Children first,
 * always.
 */
let trash: string[] = [];
const disposeAfter = (path: string) => trash.push(path);

/**
 * Insert one row, register it for cleanup, and return it.
 *
 * Registration happens HERE, the instant the row exists, rather than at the end
 * of a setup block. It was at the end: seven createRow calls ran before the
 * first disposeAfter, and createRow throws on any non-2xx — so a single NOT NULL
 * or FK rejection midway left the customer, the property and every child already
 * created stranded in the tenant forever, a fresh set on every failing CI run.
 *
 * `trash` is drained newest-first, which also gives the children-before-parents
 * order the FK constraints need, for free.
 */
async function createRow(
  page: Page,
  table: string,
  body: Record<string, unknown>,
): Promise<{ id: string }> {
  const res = await restCall(page, "POST", table, body);
  const id = res.rows[0]?.id;
  if (res.status >= 300 || typeof id !== "string") {
    throw new Error(`Could not seed ${table}: ${res.status} ${res.text.slice(0, 300)}`);
  }
  disposeAfter(`${table}?id=eq.${id}`);
  return { id };
}


test.afterEach(async ({ signedIn }) => {
  // Newest first. createRow registers as it goes, so the list runs
  // parents-then-children in creation order; deleting it forwards would hit the
  // customer while its property and jobs still reference it (ON DELETE RESTRICT
  // → 409, or worse, SET NULL leaving an untraceable orphan). Reversed, children
  // always go before their parents without anyone having to think about it.
  const paths = [...trash].reverse();
  trash = [];
  const stuck: string[] = [];
  for (const path of paths) {
    const res = await restCall(signedIn, "DELETE", path).catch((e) => ({
      status: 599,
      text: String(e),
      rows: [],
    }));
    if (res.status >= 300) stuck.push(`${path} → ${res.status} ${res.text.slice(0, 160)}`);
  }
  // A row left behind every CI run is a defect, so say so rather than letting it
  // accumulate quietly.
  expect(stuck, `cleanup failed:\n${stuck.join("\n")}`).toEqual([]);
});

const tag = (prefix: string) => `${prefix}_${Date.now()}`;

/**
 * Wait for the app's own insert into `table` while `submit` runs.
 *
 * Waiting on the response rather than reading it out of NetworkWatcher
 * afterwards: the watcher drains failure bodies asynchronously, so a POST that
 * 400s can still be in flight when networkidle reports settled — which reads as
 * "the form never submitted" and hides the real error. Returns null when the
 * form refused to submit at all, which is a different failure and deserves a
 * different message.
 */
async function capturePost(
  page: Page,
  table: string,
  submit: () => Promise<void>,
): Promise<{ status: number; body: string } | null> {
  const pending = page
    .waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new RegExp(`/rest/v1/${table}(\\?|$)`).test(r.url()),
      { timeout: 20_000 },
    )
    .catch(() => null);
  await submit();
  const res = await pending;
  if (!res) return null;
  return { status: res.status(), body: await res.text().catch(() => "") };
}

/* ── Work orders ─────────────────────────────────────────────────────────── */

test.describe("creating a work order", () => {
  test("the new-work-order form actually writes a row", async ({ signedIn }) => {
    // Driven through the real form on purpose. The payload is assembled
    // client-side in RequestCreate.handleSave, so a POST built by the test
    // instead of by the app would prove nothing about whether the app can
    // create a work order.
    const locations = (await restSelect(
      signedIn,
      "locations?select=id,name,address,customer_id&order=name&limit=50",
    )) as Array<{ id: string; name: string | null; address: string | null; customer_id: string }>;
    const customers = (await restSelect(signedIn, "customers?select=id,name")) as Array<{
      id: string;
      name: string;
    }>;
    const target = locations.find(
      (l) => !!l.name?.trim() && !!l.address?.trim() && customers.some((c) => c.id === l.customer_id),
    );
    if (!target) test.skip(true, "No customer property with an address on this account");

    const note = tag("E2E_WO");
    await signedIn.goto("/requests/new");
    await settle(signedIn);

    // Work order type.
    await signedIn.getByRole("combobox").first().click();
    await signedIn.getByRole("option", { name: "Service Call" }).click();

    // Customer - Location. Every option is a <button> with onClick — there is
    // no anchor to follow.
    await signedIn.getByRole("button", { name: /^Select\.\.\./ }).click();
    await signedIn.getByPlaceholder("Search customers or locations...").fill(target!.name!);
    await signedIn.getByRole("button").filter({ hasText: target!.name! }).first().click();

    await signedIn.getByPlaceholder("Describe the work needed...").fill(note);

    // Service date — required, and the save is refused without it.
    await signedIn.getByRole("button", { name: /^Select date$/ }).click();
    const today = new Date().getDate();
    await signedIn
      .locator('button[name="day"]:not(.day-outside)')
      .filter({ hasText: new RegExp(`^${today}$`) })
      .first()
      .click();

    // Assigned tech — also required.
    const techSelect = signedIn.getByRole("combobox").last();
    await techSelect.click();
    const techs = signedIn.getByRole("option");
    if ((await techs.count()) === 0) {
      test.skip(true, "No route technicians on this account — run e2e/provision-test-staff.sql");
    }
    await techs.first().click();

    const post = await capturePost(signedIn, "work_orders", async () => {
      await signedIn.getByRole("button", { name: /save work order/i }).click();
    });
    await settle(signedIn);

    expect(post, "the form never POSTed to work_orders — a validation guard blocked it").not.toBeNull();

    // The assertion this test exists for. work_orders has property_id and no
    // location_id; PostgREST rejects an unknown column whatever its value, so a
    // 400 here means no work order can be created from the UI at all.
    expect(
      post!.status,
      `POST /work_orders was rejected — see RequestCreate.tsx handleSave:\n  ${post!.body.slice(0, 300)}`,
    ).toBeLessThan(300);

    const rows = (await restSelect(
      signedIn,
      `work_orders?select=id,title,property_id,customer_id,status&description=eq.${note}`,
    )) as Array<{ id: string; property_id: string | null; customer_id: string | null; status: string }>;
    expect(rows.length, "the work order did not land in the database").toBe(1);
    disposeAfter(`work_orders?id=eq.${rows[0].id}`);

    // The property the picker chose has to survive the round trip: dropping it
    // is how a work order ends up with no address and never reaches a route.
    expect(rows[0].property_id).toBe(target!.id);
    expect(rows[0].customer_id).toBe(target!.customer_id);
    expect(rows[0].status).toBe("new");
  });
});

/* ── Tasks ───────────────────────────────────────────────────────────────── */

test.describe("creating a task", () => {
  test("the new-task form actually writes a row", async ({ signedIn }) => {
    // Same shape of defect as work orders, same reason for going through the
    // form: TaskCreate builds the insert body itself.
    const subject = tag("E2E_TASK");

    await signedIn.goto("/tasks/new");
    await settle(signedIn);
    await expect(signedIn).toHaveURL(/\/tasks\/new/);

    // Scoped to main: the sidebar carries its own "Create" button.
    const form = signedIn.getByRole("main");
    await form.getByPlaceholder("Title").fill(subject);

    const post = await capturePost(signedIn, "tasks", async () => {
      await form.getByRole("button", { name: /^Create$/ }).click();
    });
    await settle(signedIn);

    expect(post, "the form never POSTed to tasks").not.toBeNull();
    expect(
      post!.status,
      `POST /tasks was rejected — see TaskCreate.tsx handleSave:\n  ${post!.body.slice(0, 300)}`,
    ).toBeLessThan(300);

    const rows = (await restSelect(
      signedIn,
      `tasks?select=id,subject,status,priority,property_id&subject=eq.${subject}`,
    )) as Array<{ id: string; status: string; priority: string; property_id: string | null }>;
    expect(rows.length, "the task did not land in the database").toBe(1);
    disposeAfter(`tasks?id=eq.${rows[0].id}`);

    // Both are enums. The form sends these literals unquoted by any type check,
    // so pin them: anything else 400s with 22P02 and the task silently vanishes
    // from every filtered list.
    expect(rows[0].status).toBe("open");
    expect(rows[0].priority).toBe("normal");
  });
});

/* ── Leads ───────────────────────────────────────────────────────────────── */

test.describe("creating a lead", () => {
  test("saves a lead with no property and leaves it in the lead pipeline", async ({ signedIn }) => {
    // status 'lead' + lead_pipeline_status 'lead' is the distinction the whole
    // pipeline turns on, and it is set in client code with no constraint behind
    // it. A lead that saves as 'active' silently becomes a billable client.
    const name = tag("E2E_LEAD");
    const email = `e2e+${Date.now()}@example.invalid`;

    await signedIn.goto("/leads");
    await settle(signedIn);
    await signedIn.getByRole("button", { name: /new lead/i }).click();

    await signedIn.getByPlaceholder("Name", { exact: true }).fill(name);
    await signedIn.getByPlaceholder("email@example.com").fill(email);
    await signedIn.getByPlaceholder("(555) 123-4567").fill("5615550123");
    await signedIn.getByPlaceholder("123 Main St").fill("77 Test Harness Way");
    await signedIn.locator("label", { hasText: /^City$/ }).locator("+ input").fill("Jupiter");
    await signedIn.locator("label", { hasText: /^State$/ }).locator("+ input").fill("FL");
    await signedIn.locator("label", { hasText: /^Zip$/ }).locator("+ input").fill("33458");
    await signedIn.getByPlaceholder("Select or type a service...").fill("Weekly Cleaning");

    // The panel's only native <select> is the lead source, which is required.
    await signedIn.locator("select").first().selectOption({ index: 1 });

    const post = await capturePost(signedIn, "customers", async () => {
      await signedIn.getByRole("button", { name: /save lead/i }).click();
    });
    await settle(signedIn);

    expect(post, "the panel never POSTed to customers").not.toBeNull();
    expect(post!.status, `POST /customers was rejected:\n  ${post!.body.slice(0, 300)}`).toBeLessThan(300);

    const rows = (await restSelect(
      signedIn,
      `customers?select=id,name,status,lead_pipeline_status,address,zip&email=eq.${encodeURIComponent(email)}`,
    )) as Array<{
      id: string;
      status: string;
      lead_pipeline_status: string | null;
      address: string | null;
      zip: string | null;
    }>;
    expect(rows.length, "the lead did not land in the database").toBe(1);
    disposeAfter(`customers?id=eq.${rows[0].id}`);

    expect(rows[0].status).toBe("lead");
    expect(rows[0].lead_pipeline_status).toBe("lead");
    // The address stays on the customer row; a lead has no property yet, which
    // is exactly why the lead-with-address work-order branch exists at all.
    expect(rows[0].address).toBe("77 Test Harness Way");
    expect(rows[0].zip).toBe("33458");

    const props = (await restSelect(
      signedIn,
      `properties?select=id&customer_id=eq.${rows[0].id}`,
    )) as unknown[];
    expect(props.length, "a lead must not get a property row").toBe(0);
  });
});

/* ── Archiving ───────────────────────────────────────────────────────────── */

test.describe("archiving a client", () => {
  test("cascades to every table it claims to, not just the customer row", async ({ signedIn }) => {
    test.setTimeout(120_000);

    // Build the whole fixture. Never a seeded customer: archiving DELETEs their
    // future scheduled visits and that is not undone by un-archiving.
    const customer = await createRow(signedIn, "customers", {
      name: tag("E2E_ARCHIVE"),
      status: "active",
      email: `e2e+arch${Date.now()}@example.invalid`,
    });
    const property = await createRow(signedIn, "properties", {
      customer_id: customer.id,
      nickname: "Archive Test Pool",
      line1: "77 Test Harness Way",
      city: "Jupiter",
      state: "FL",
      postal_code: "33458",
    });

    const profiles = (await restSelect(signedIn, "profiles?select=user_id&limit=1")) as Array<{
      user_id: string;
    }>;
    const assignment = await createRow(signedIn, "route_assignments", {
      property_id: property.id,
      agent_id: profiles[0]?.user_id ?? null,
      day_of_week: 1,
      active: true,
    });
    const agreement = await createRow(signedIn, "service_agreements", {
      customer_id: customer.id,
      property_id: property.id,
      rate_cents: 12500,
      status: "active",
    });
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const visit = await createRow(signedIn, "visits", {
      property_id: property.id,
      scheduled_date: future,
      status: "scheduled",
    });
    const workOrder = await createRow(signedIn, "work_orders", {
      customer_id: customer.id,
      property_id: property.id,
      title: "E2E archive cascade work order",
      status: "new",
    });
    const job = await createRow(signedIn, "jobs", {
      customer_id: customer.id,
      property_id: property.id,
      title: "E2E archive cascade job",
      status: "scheduled",
    });

    // Child-first. The property takes route_assignments, service_agreements,
    // bodies_of_water and any surviving visits with it.

    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto(`/customer/${customer.id}`);
    await settle(signedIn);

    // The real two-step dialog, because the confirmation gate is the product's
    // stated contract: an archived client can never keep pools on live routes.
    // Desktop labels the trigger "More Actions"; the phone layout renders an
    // icon-only button with no accessible name, and both are in the DOM at all
    // times. Take whichever one is actually visible so this covers the device a
    // dispatcher really archives from.
    const named = signedIn.getByRole("button", { name: /more actions/i }).filter({ visible: true });
    const trigger =
      (await named.count()) > 0
        ? named.first()
        : signedIn.getByRole("main").locator('[aria-haspopup="menu"]').filter({ visible: true }).first();
    await trigger.click();
    await signedIn.getByRole("menuitem", { name: /archive client/i }).click();

    const dialog = signedIn.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox").click();
    await signedIn.getByRole("option", { name: "Duplicate record" }).click();
    await dialog.getByRole("textbox").fill("E2E archive cascade check");
    await dialog.getByRole("button", { name: /^continue$/i }).click();
    await dialog.getByRole("button", { name: /yes, archive everything/i }).click();

    // The page navigates away only after archiveCustomers resolves.
    await signedIn.waitForURL(/\/customers/, { timeout: 30_000 });
    await settle(signedIn);

    const [after] = (await restSelect(
      signedIn,
      `customers?select=status,archive_reason,archive_notes,archived_at,archived_by&id=eq.${customer.id}`,
    )) as Array<{
      status: string;
      archive_reason: string | null;
      archive_notes: string | null;
      archived_at: string | null;
      archived_by: string | null;
    }>;
    expect(after.status).toBe("archived");
    // The reason is the only record of why a client left; a blank one is a hole
    // in the churn report nobody can reconstruct later.
    expect(after.archive_reason).toBe("Duplicate record");
    expect(after.archive_notes).toBe("E2E archive cascade check");
    expect(after.archived_at).not.toBeNull();
    expect(after.archived_by).not.toBeNull();

    const [ra] = (await restSelect(
      signedIn,
      `route_assignments?select=active&id=eq.${assignment.id}`,
    )) as Array<{ active: boolean }>;
    expect(ra?.active, "the pool is still on a live route").toBe(false);

    const [sa] = (await restSelect(
      signedIn,
      `service_agreements?select=status&id=eq.${agreement.id}`,
    )) as Array<{ status: string }>;
    expect(sa?.status, "the agreement still bills monthly").toBe("cancelled");

    const [prop] = (await restSelect(
      signedIn,
      `properties?select=active&id=eq.${property.id}`,
    )) as Array<{ active: boolean }>;
    expect(prop?.active).toBe(false);

    const remainingVisits = (await restSelect(
      signedIn,
      `visits?select=id&id=eq.${visit.id}`,
    )) as unknown[];
    expect(remainingVisits.length, "a future stop survived the archive").toBe(0);

    // These two are the ones that were broken. archiveCustomers used to send
    // 'archived'/'assessment_complete'/'overdue'/'unscheduled' to work_orders
    // and 'pending'/'on_hold' to jobs — none of which exist in the enums — so
    // Postgres raised 22P02, the unchecked error was discarded, and the client's
    // open work stayed open. Asserted separately, never folded into a loop.
    const [wo] = (await restSelect(
      signedIn,
      `work_orders?select=status&id=eq.${workOrder.id}`,
    )) as Array<{ status: string }>;
    expect(wo?.status, "an archived client kept an open work order").toBe("closed");

    const [jb] = (await restSelect(signedIn, `jobs?select=status&id=eq.${job.id}`)) as Array<{
      status: string;
    }>;
    expect(jb?.status, "an archived client kept an open job").toBe("cancelled");

    // A 22P02 on the wire looks like this. If the enum literals drift again,
    // the cascade goes quiet and only the network shows it.
    expect(
      net.failures().filter((f) => /work_orders|jobs|route_assignments|service_agreements|visits/.test(f)),
      "the cascade hit an error the code never inspects",
    ).toEqual([]);
  });
});
