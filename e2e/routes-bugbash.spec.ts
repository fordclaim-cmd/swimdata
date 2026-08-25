import type { Page, Locator } from "@playwright/test";
import { test as test_, expect } from "./fixtures/auth";
import { restSelect, restWrite } from "./fixtures/api";
import { NetworkWatcher, settle } from "./fixtures/network";

/**
 * Route bug bash — the owner's report, driven through the real screens.
 *
 * "Ran into a lot of issues moving around routes … moving routes, swapping
 * whole days, back and forth, making sure no duplicates are created."
 *
 * Everything here asserts on the NETWORK (which RPC fired, how many times, and
 * what it answered) and on the ROWS afterwards. This app has one data-testid,
 * so a selector-shaped assertion would rot and then get switched off; and the
 * bugs being hunted — a duplicated visit, an orphaned assignment, a stop that
 * silently never comes back — are all invisible in the DOM anyway. The screen
 * cheerfully says "Removed from route" either way.
 *
 * TENANCY. Every row written here is created through the signed-in owner's own
 * JWT, so `set_company_id` stamps the test tenant on it and RLS makes the live
 * company unreachable. `tenantFenceIntact` proves that rather than assuming it.
 * Nothing in this file may touch Florida's Best Pools.
 *
 * CLEANUP. The tenant's route baseline is *zero* route_assignments and exactly
 * the fixture visits. So teardown does not track ids — it captures the baseline
 * id set before the test and deletes everything in the tenant that is not in
 * it. That is deliberately stronger than tracking: the operations under test
 * CREATE rows of their own (a re-materialized visit, a replacement assignment),
 * and an id-tracking teardown would strand exactly those — a fresh set on every
 * failing run. The sweep is scoped by `company_id=eq.<test tenant>` on the wire,
 * so it cannot reach past the fence even if the baseline capture were wrong.
 */

const TEST_TENANT = "b3e9ffcb-5f2f-43bd-a2de-01b3b3698833";
/** Florida's Best Pools — a live business. Never written to, only asserted against. */
const LIVE_TENANT = "533b743b-0551-4b86-866b-dc602e6b0c2f";

const NO_UUID = "00000000-0000-0000-0000-000000000000";

// ─────────────────────────────────────────────────────────────────────────────
// Dates. All local, all yyyy-MM-dd, matching what the app writes.
// ─────────────────────────────────────────────────────────────────────────────

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const plusDays = (d: Date, n: number) => {
  const c = new Date(d);
  c.setDate(c.getDate() + n);
  return c;
};

/**
 * The board is always seeded two days out, never on today.
 *
 * Half the route RPCs are gated on `scheduled_date > current_date`, so a board
 * that includes today mixes "the RPC deliberately leaves today alone" into
 * every result. Those today-only breaks are real but they are RPC-surface
 * findings; this spec is hunting what the SCREENS do, and it wants a board
 * where every guard passes so that anything left over is the screen's fault.
 */
const TODAY = new Date();
const D1 = plusDays(TODAY, 2); // this week's occurrence of the board's weekday
const D2 = plusDays(TODAY, 9); // next week's
const BOARD_DOW = D1.getDay();
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const BOARD_DAY_NAME = DAY_NAMES[BOARD_DOW];

// ─────────────────────────────────────────────────────────────────────────────
// Rows
// ─────────────────────────────────────────────────────────────────────────────

interface Assignment {
  id: string;
  property_id: string;
  agent_id: string | null;
  day_of_week: number;
  route_order: number | null;
  active: boolean;
  end_date: string | null;
  company_id: string;
}

interface Visit {
  id: string;
  property_id: string;
  route_assignment_id: string | null;
  agent_id: string | null;
  scheduled_date: string;
  status: string;
  route_order: number | null;
  visit_type: string;
  job_id: string | null;
  company_id: string;
}

const assignments = (page: Page, query: string) =>
  restSelect(page, `route_assignments?${query}`) as Promise<unknown[]> as Promise<Assignment[]>;

const visits = (page: Page, query: string) =>
  restSelect(page, `visits?${query}`) as Promise<unknown[]> as Promise<Visit[]>;

const ASSIGNMENT_COLS = "select=id,property_id,agent_id,day_of_week,route_order,active,end_date,company_id";
const VISIT_COLS =
  "select=id,property_id,route_assignment_id,agent_id,scheduled_date,status,route_order,visit_type,job_id,company_id";

/**
 * Every query, every assertion and every delete is scoped to the four fixture
 * properties this spec plays with — never to "the tenant".
 *
 * The test tenant is shared. Another run can be creating its own scratch pools
 * in it at the same moment, and a tenant-wide sweep would delete them, while a
 * tenant-wide invariant check would blame this spec for their rows. Scoping to
 * an explicit property set is what makes both the findings and the cleanup
 * attributable.
 */
const scope = (ids: string[]) => `property_id=in.(${ids.join(",")})`;

const boardAssignments = (page: Page, ids: string[]) =>
  assignments(
    page,
    `${ASSIGNMENT_COLS}&company_id=eq.${TEST_TENANT}&${scope(ids)}&order=day_of_week,route_order`,
  );

const boardVisits = (page: Page, ids: string[]) =>
  visits(
    page,
    `${VISIT_COLS}&company_id=eq.${TEST_TENANT}&${scope(ids)}&scheduled_date=gte.${ymd(TODAY)}` +
      `&order=scheduled_date,route_order`,
  );

// ─────────────────────────────────────────────────────────────────────────────
// The scratch board
// ─────────────────────────────────────────────────────────────────────────────

interface Cast {
  props: { id: string; label: string }[];
  techId: string;
  techName: string;
  mgrId: string;
  mgrName: string;
}

class Scratch {
  baselineVisitIds: string[] = [];
  baselineAssignmentIds: string[] = [];
  cast!: Cast;
  /** Rows registered the instant they are created, purely so a failure message can name them. */
  readonly created: string[] = [];

  constructor(private page: Page) {}

  get propIds(): string[] {
    return this.cast.props.map((p) => p.id);
  }

  /** Read this board's baseline, and prove the live company is out of reach. */
  async capture(): Promise<void> {
    const v = (await restSelect(
      this.page,
      `visits?select=id&company_id=eq.${TEST_TENANT}&${scope(this.propIds)}`,
    )) as { id: string }[];
    const a = (await restSelect(
      this.page,
      `route_assignments?select=id&company_id=eq.${TEST_TENANT}&${scope(this.propIds)}`,
    )) as { id: string }[];
    this.baselineVisitIds = v.map((r) => r.id);
    this.baselineAssignmentIds = a.map((r) => r.id);

    // The fence, asserted rather than assumed, before a single write happens.
    const leak = await restSelect(this.page, `route_assignments?select=id&company_id=eq.${LIVE_TENANT}&limit=1`);
    expect(
      leak.length,
      "RLS let the test session see Florida's Best Pools route rows — STOP, do not write anything",
    ).toBe(0);
    const leakV = await restSelect(this.page, `visits?select=id&company_id=eq.${LIVE_TENANT}&limit=1`);
    expect(leakV.length, "RLS let the test session see Florida's Best Pools visits — STOP").toBe(0);
  }

  /** Resolve the fixture properties and staff by name. Skips on a real data shortage. */
  async resolveCast(): Promise<Cast> {
    const props = (await restSelect(
      this.page,
      // Oldest first: the four seeded fixture pools. A concurrent run's scratch
      // pools are always newer, so they can never displace one of ours here.
      `properties?select=id,nickname,line1,created_at&company_id=eq.${TEST_TENANT}` +
        `&active=eq.true&order=created_at.asc`,
    )) as { id: string; nickname: string | null; line1: string | null }[];
    const staff = (await restSelect(
      this.page,
      `profiles?select=user_id,full_name&company_id=eq.${TEST_TENANT}`,
    )) as { user_id: string; full_name: string | null }[];

    const tech = staff.find((s) => (s.full_name ?? "").trim() === "E2E Technician");
    const mgr = staff.find((s) => (s.full_name ?? "").trim() === "E2E Manager");

    if (props.length < 4 || !tech || !mgr) {
      test_.skip(
        true,
        `Fixture tenant is short: ${props.length} active properties, tech=${!!tech}, manager=${!!mgr}. ` +
          `Run e2e/provision-test-staff.sql.`,
      );
    }

    this.cast = {
      props: props.slice(0, 4).map((p) => ({ id: p.id, label: (p.nickname || p.line1 || p.id).trim() })),
      techId: tech!.user_id,
      techName: (tech!.full_name ?? "").trim(),
      mgrId: mgr!.user_id,
      mgrName: (mgr!.full_name ?? "").trim(),
    };
    return this.cast;
  }

  /**
   * Insert one assignment and, optionally, its two materialized visits.
   *
   * Registration is the insert itself: the sweep in `restore` covers anything
   * that is not in the captured baseline, so a row is covered from the moment
   * PostgREST commits it — including a partial seed that throws on the next
   * line. Nothing can be stranded by a mid-setup failure.
   */
  async seedStop(opts: {
    propertyId: string;
    agentId: string | null;
    dayOfWeek: number;
    routeOrder: number;
    dates: string[];
  }): Promise<{ assignmentId: string; visitIds: string[] }> {
    const ra = await restWrite(this.page, "POST", "route_assignments", {
      property_id: opts.propertyId,
      agent_id: opts.agentId,
      day_of_week: opts.dayOfWeek,
      route_order: opts.routeOrder,
      visit_frequency: "weekly",
      anchor_date: opts.dates[0],
      active: true,
    });
    expect(ra.status, `seeding an assignment failed: ${ra.text}`).toBeLessThan(300);
    const assignmentId = (ra.json as Assignment[])[0].id;
    this.created.push(`route_assignments/${assignmentId}`);
    expect((ra.json as Assignment[])[0].company_id, "seed landed outside the test tenant").toBe(TEST_TENANT);

    const visitIds: string[] = [];
    for (const date of opts.dates) {
      const v = await restWrite(this.page, "POST", "visits", {
        property_id: opts.propertyId,
        route_assignment_id: assignmentId,
        agent_id: opts.agentId,
        scheduled_date: date,
        status: "scheduled",
        visit_type: "recurring",
        route_order: opts.routeOrder,
      });
      expect(v.status, `seeding a visit failed: ${v.text}`).toBeLessThan(300);
      const row = (v.json as Visit[])[0];
      visitIds.push(row.id);
      this.created.push(`visits/${row.id}`);
      expect(row.company_id, "seeded visit landed outside the test tenant").toBe(TEST_TENANT);
    }
    return { assignmentId, visitIds };
  }

  /** An ad-hoc visit with no assignment behind it — what Schedule → Add Visit produces. */
  async seedLooseVisit(propertyId: string, agentId: string, date: string): Promise<string> {
    const v = await restWrite(this.page, "POST", "visits", {
      property_id: propertyId,
      agent_id: agentId,
      scheduled_date: date,
      status: "scheduled",
      visit_type: "recurring",
      route_order: 1,
    });
    expect(v.status, `seeding a loose visit failed: ${v.text}`).toBeLessThan(300);
    const row = (v.json as Visit[])[0];
    this.created.push(`visits/${row.id}`);
    expect(row.company_id, "seeded visit landed outside the test tenant").toBe(TEST_TENANT);
    return row.id;
  }

  /**
   * Delete everything on THIS BOARD that was not there when the test started.
   *
   * The statuses are returned, not swallowed. A teardown that fails quietly is
   * how a suite starts every subsequent run against a dirty board and then
   * blames the code under test — the first version of this file did exactly
   * that and produced fifteen identical false "duplicate key" failures.
   */
  async restore(): Promise<string[]> {
    const ids = this.propIds;
    const keepV = this.baselineVisitIds.length ? this.baselineVisitIds.join(",") : NO_UUID;
    const keepA = this.baselineAssignmentIds.length ? this.baselineAssignmentIds.join(",") : NO_UUID;
    const problems: string[] = [];

    const run = async (label: string, path: string) => {
      const r = await restWrite(this.page, "DELETE", path);
      if (r.status >= 300) problems.push(`${label}: ${r.status} ${r.text.slice(0, 200)}`);
    };

    // Visits first: route_assignments is their parent.
    await run(
      "visits",
      `visits?company_id=eq.${TEST_TENANT}&${scope(ids)}&id=not.in.(${keepV})`,
    );
    await run(
      "route_assignments",
      `route_assignments?company_id=eq.${TEST_TENANT}&${scope(ids)}&id=not.in.(${keepA})`,
    );
    // The RPCs' audit trail and advisory locks. Scoped to this board's techs so
    // a concurrent run's rows are left alone.
    const agents = [this.cast.techId, this.cast.mgrId].join(",");
    await run(
      "route_edit_locks",
      `route_edit_locks?company_id=eq.${TEST_TENANT}&agent_id=in.(${agents})`,
    );
    await run(
      "route_change_log",
      `route_change_log?company_id=eq.${TEST_TENANT}&${scope(ids)}`,
    );
    return problems;
  }

  /** Prove the restore actually landed, on this board only. */
  async proveRestored(): Promise<{ visits: number; assignments: number }> {
    const ids = this.propIds;
    const v = (await restSelect(
      this.page,
      `visits?select=id&company_id=eq.${TEST_TENANT}&${scope(ids)}`,
    )) as { id: string }[];
    const a = (await restSelect(
      this.page,
      `route_assignments?select=id&company_id=eq.${TEST_TENANT}&${scope(ids)}`,
    )) as { id: string }[];
    return { visits: v.length, assignments: a.length };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Invariants, run against the test tenant only.
// ─────────────────────────────────────────────────────────────────────────────

/** Two live, non-job visits for one pool on one date. The owner's actual complaint. */
function duplicateVisits(rows: Visit[]): string[] {
  const seen = new Map<string, Visit[]>();
  for (const v of rows) {
    if (v.status === "cancelled" || v.job_id) continue;
    const k = `${v.property_id}|${v.scheduled_date}`;
    seen.set(k, [...(seen.get(k) ?? []), v]);
  }
  return [...seen.entries()]
    .filter(([, vs]) => vs.length > 1)
    .map(
      ([k, vs]) =>
        `${k} → ${vs.length} visits [${vs
          .map((v) => `${v.id.slice(0, 8)} ra=${v.route_assignment_id?.slice(0, 8) ?? "NULL"} agent=${v.agent_id?.slice(0, 8) ?? "NULL"}`)
          .join(" | ")}]`,
    );
}

/** A future scheduled visit whose assignment is missing, dead, or from another tenant. */
function orphanVisits(rows: Visit[], live: Assignment[]): string[] {
  const byId = new Map(live.map((a) => [a.id, a]));
  return rows
    .filter((v) => v.status === "scheduled" && !v.job_id && v.route_assignment_id !== null)
    .filter((v) => {
      const a = byId.get(v.route_assignment_id!);
      return !a || !a.active || a.company_id !== v.company_id;
    })
    .map((v) => `visit ${v.id.slice(0, 8)} ${v.scheduled_date} → assignment ${v.route_assignment_id!.slice(0, 8)}`);
}

/** route_order must be a contiguous 1..n with no ties inside one active agent-day. */
function rankBreaks(live: Assignment[]): string[] {
  const groups = new Map<string, Assignment[]>();
  for (const a of live) {
    if (!a.active || !a.agent_id) continue;
    const k = `${a.agent_id}|${a.day_of_week}`;
    groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  const out: string[] = [];
  for (const [k, rows] of groups) {
    const orders = rows.map((r) => r.route_order ?? -1).sort((x, y) => x - y);
    const distinct = new Set(orders);
    const contiguous = orders.every((o, i) => o === i + 1);
    if (distinct.size !== orders.length || !contiguous) {
      out.push(`${k} → route_order [${orders.join(",")}] for ${rows.length} stops`);
    }
  }
  return out;
}

/** A visit whose weekday disagrees with the assignment it still points at. */
function dowDrift(rows: Visit[], live: Assignment[]): string[] {
  const byId = new Map(live.map((a) => [a.id, a]));
  return rows
    .filter((v) => v.status === "scheduled" && v.route_assignment_id)
    .flatMap((v) => {
      const a = byId.get(v.route_assignment_id!);
      if (!a) return [];
      const vd = new Date(`${v.scheduled_date}T12:00:00`).getDay();
      return vd !== a.day_of_week
        ? [`visit ${v.id.slice(0, 8)} on ${v.scheduled_date} (dow ${vd}) → assignment day_of_week ${a.day_of_week}`]
        : [];
    });
}

/** A visit assigned to a different tech than the assignment behind it. */
function techDrift(rows: Visit[], live: Assignment[]): string[] {
  const byId = new Map(live.map((a) => [a.id, a]));
  return rows
    .filter((v) => v.status === "scheduled" && v.route_assignment_id)
    .flatMap((v) => {
      const a = byId.get(v.route_assignment_id!);
      if (!a) return [];
      return a.agent_id !== v.agent_id
        ? [`visit ${v.id.slice(0, 8)} agent=${v.agent_id?.slice(0, 8) ?? "NULL"} vs assignment agent=${a.agent_id?.slice(0, 8) ?? "NULL"}`]
        : [];
    });
}

/** Nothing may ever carry the live company's id. */
function tenantBreaks(rows: Array<{ company_id: string; id: string }>): string[] {
  return rows.filter((r) => r.company_id !== TEST_TENANT).map((r) => `${r.id} → company ${r.company_id}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// A tape of RPC / edge-function traffic, with bodies.
//
// NetworkWatcher only drains bodies for failures, which is right for it and
// wrong here: half the evidence in this file is what a *successful* dry run
// answered, and how many times a control fired the same RPC.
// ─────────────────────────────────────────────────────────────────────────────

interface TapedCall {
  name: string;
  method: string;
  status: number;
  request: unknown;
  response: string;
}

class RpcTape {
  readonly calls: TapedCall[] = [];

  static attach(page: Page): RpcTape {
    const t = new RpcTape();
    page.on("response", async (res) => {
      const m = res.url().match(/\/(?:rest\/v1\/rpc|functions\/v1)\/([^?/]+)/);
      const rest = res.url().match(/\/rest\/v1\/([^?/]+)/);
      const name = m ? m[1] : rest ? rest[1] : null;
      if (!name) return;
      let request: unknown = null;
      try {
        request = JSON.parse(res.request().postData() ?? "null");
      } catch {
        request = res.request().postData();
      }
      const body = await res.text().catch(() => "");
      t.calls.push({
        name,
        method: res.request().method(),
        status: res.status(),
        request,
        response: body.slice(0, 4000),
      });
    });
    return t;
  }

  of(name: string): TapedCall[] {
    return this.calls.filter((c) => c.name === name);
  }

  /** Writes only — a GET to `visits` is the board loading, not a mutation. */
  writesTo(name: string): TapedCall[] {
    return this.calls.filter((c) => c.name === name && c.method !== "GET" && c.method !== "HEAD");
  }

  summary(): string {
    return this.calls
      .filter((c) => c.method !== "GET" && c.method !== "HEAD")
      .map((c) => `${c.method} ${c.name} → ${c.status}`)
      .join("\n");
  }

  reset(): void {
    this.calls.length = 0;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Screen drivers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Radix `Select` triggers are `role=combobox`. In Route Builder the first two
 * on the page are, in DOM order, the technician and the weekday — everything
 * else (Assign-all, the location filter, Start On, Stop After) renders after
 * them. Asserting the trigger's own text after the pick is what makes this
 * safe: if the order ever changes, the assertion fails loudly instead of the
 * test quietly driving the wrong control.
 */
async function pickFromSelect(trigger: Locator, optionName: string | RegExp): Promise<void> {
  await trigger.click();
  const page = trigger.page();
  await page.getByRole("option", { name: optionName, exact: typeof optionName === "string" }).first().click();
}

async function openRouteBuilder(page: Page, techName: string, dayName: string): Promise<void> {
  await page.goto("/routes/builder");
  await settle(page);

  const combos = page.getByRole("combobox");
  await expect(combos.first()).toBeVisible({ timeout: 20_000 });

  const techTrigger = combos.nth(0);
  const dayTrigger = combos.nth(1);

  await pickFromSelect(techTrigger, techName);
  await expect(techTrigger, "the first combobox is not the technician picker any more").toHaveText(
    new RegExp(techName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );

  await pickFromSelect(dayTrigger, dayName);
  await expect(dayTrigger, "the second combobox is not the weekday picker any more").toHaveText(
    new RegExp(dayName),
  );

  await settle(page);
}

const dragHandles = (page: Page) => page.getByRole("button", { name: "Drag to reorder" });

/**
 * Drag one stop onto another's position.
 *
 * dnd-kit's PointerSensor has `activationConstraint: { distance: 6 }`, so a
 * single mouse.move never starts a drag — the nudge below is load-bearing, not
 * decoration. Two settling moves at the destination let the sortable strategy
 * commit its layout before the pointer comes up.
 */
async function dragStop(page: Page, fromIndex: number, toIndex: number): Promise<void> {
  const handles = dragHandles(page);
  const from = await handles.nth(fromIndex).boundingBox();
  const to = await handles.nth(toIndex).boundingBox();
  if (!from || !to) throw new Error(`drag handles ${fromIndex}/${toIndex} are not on screen`);

  const x = from.x + from.width / 2;
  await page.mouse.move(x, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, from.y + from.height / 2 + 12, { steps: 4 });
  await page.mouse.move(x, to.y + to.height / 2, { steps: 12 });
  await page.mouse.move(x, to.y + to.height / 2, { steps: 2 });
  await page.mouse.up();
}

/** Click the weekday button for `date` on the dashboard's week strip. */
async function pickDashboardDate(page: Page, date: Date): Promise<void> {
  const label = new RegExp(
    `^${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getDay()]}\\s*${date.getDate()}$`,
  );
  for (let attempt = 0; attempt < 3; attempt++) {
    const btn = page.getByRole("button", { name: label }).filter({ visible: true }).first();
    if (await btn.count()) {
      await btn.click();
      await settle(page);
      return;
    }
    await page.getByRole("button", { name: "Next week" }).filter({ visible: true }).first().click();
    await settle(page);
  }
  throw new Error(`the dashboard week strip never showed ${ymd(date)}`);
}

// ─────────────────────────────────────────────────────────────────────────────

let scratch: Scratch;
let tape: RpcTape;
let watcher: NetworkWatcher;

test_.describe("route bug bash — RouteBuilder and RouteDashboard", () => {
  // The Route Builder's stop list, its drag handles, the Day Crews dialog and
  // the dashboard's technician panel are all inside `hidden md:block` desktop
  // branches. On a phone the owner gets a different, much smaller surface —
  // worth knowing, but not the surface this spec is about.
  test_.skip(
    ({ viewport }) => (viewport?.width ?? 1280) < 768,
    "Route Builder's stop list and the dashboard's tech panel are desktop-only (hidden md:block)",
  );

  test_.beforeEach(async ({ signedIn }) => {
    scratch = new Scratch(signedIn);
    tape = RpcTape.attach(signedIn);
    watcher = NetworkWatcher.attach(signedIn);
    // The cast has to be resolved first — the baseline is scoped to its pools.
    await scratch.resolveCast();
    await scratch.capture();
  });

  test_.afterEach(async () => {
    const problems = await scratch.restore();
    expect(problems, "teardown could not delete its own rows").toEqual([]);
    const left = await scratch.proveRestored();
    expect(
      left.assignments,
      `teardown left ${left.assignments} route_assignments in the test tenant (baseline ${scratch.baselineAssignmentIds.length})`,
    ).toBe(scratch.baselineAssignmentIds.length);
    expect(
      left.visits,
      `teardown left ${left.visits} visits in the test tenant (baseline ${scratch.baselineVisitIds.length})`,
    ).toBe(scratch.baselineVisitIds.length);
  });

  /** Three stops for the tech, one for the manager, all on the board's weekday. */
  async function seedBoard(page: Page) {
    const { props, techId, mgrId } = scratch.cast;
    const dates = [ymd(D1), ymd(D2)];
    const a1 = await scratch.seedStop({ propertyId: props[0].id, agentId: techId, dayOfWeek: BOARD_DOW, routeOrder: 1, dates });
    const a2 = await scratch.seedStop({ propertyId: props[1].id, agentId: techId, dayOfWeek: BOARD_DOW, routeOrder: 2, dates });
    const a3 = await scratch.seedStop({ propertyId: props[2].id, agentId: techId, dayOfWeek: BOARD_DOW, routeOrder: 3, dates });
    const a4 = await scratch.seedStop({ propertyId: props[3].id, agentId: mgrId, dayOfWeek: BOARD_DOW, routeOrder: 1, dates });

    // The seed must itself be clean, or every finding below is contaminated.
    const live = await boardAssignments(page, scratch.propIds);
    const fut = await boardVisits(page, scratch.propIds);
    expect(tenantBreaks(live), "seeded assignments crossed the tenant fence").toEqual([]);
    expect(tenantBreaks(fut), "seeded visits crossed the tenant fence").toEqual([]);
    expect(duplicateVisits(fut), "the seed itself already contains duplicate visits").toEqual([]);
    expect(rankBreaks(live), "the seed itself has broken route_order").toEqual([]);

    return { a1, a2, a3, a4 };
  }

  // ───────────────────────────────────────────────────────────────────────────

  test_("adding a stop: the second click of a double-click fires a second insert", async ({ signedIn }) => {
    const page = signedIn;
    await seedBoard(page);
    const { props, techName } = scratch.cast;

    // A weekday the board is NOT on, so the pool is genuinely free there and the
    // unique index cannot be what rejects it.
    const spareDayName = DAY_NAMES[(BOARD_DOW + 1) % 7];
    await openRouteBuilder(page, techName, spareDayName);

    // Pick a pool. The filter has to be "Assigned" because all four fixture
    // properties are on the board — an honest reflection of a 4-property tenant.
    const filterTrigger = page.getByRole("combobox").filter({ hasText: /Unassigned|Assigned/ }).first();
    await pickFromSelect(filterTrigger, "Assigned");
    await page.getByRole("combobox", { name: /select location/i }).click().catch(async () => {
      await page.getByRole("button", { name: /select location/i }).click();
    });
    await page.getByRole("option", { name: new RegExp(props[0].label.slice(0, 12), "i") }).first().click();
    await settle(page);

    tape.reset();

    const addButton = page.getByRole("button", { name: /add route assignment/i });
    await expect(addButton).toBeEnabled();

    // The owner's finger, on a slow link: two clicks before the first answer.
    await addButton.dblclick({ delay: 40 });
    await settle(page);
    await page.waitForTimeout(2_000);

    const inserts = tape.calls.filter((c) => c.name === "route_assignments" && c.method === "POST");

    // Whatever the server did with them, the QUESTION is whether the control has
    // an in-flight guard. Two POSTs from one double-click is the finding even if
    // the unique index happens to absorb the second.
    expect(
      inserts.length,
      `Add Route Assignment issued ${inserts.length} inserts from one double-click.\n` +
        `Responses: ${inserts.map((i) => `${i.status} ${i.response.slice(0, 200)}`).join("\n")}`,
    ).toBeLessThanOrEqual(1);

    // And whatever happened, the tenant must not now hold a duplicate.
    const fut = await boardVisits(page, scratch.propIds);
    expect(duplicateVisits(fut), "adding a stop produced duplicate visits").toEqual([]);
  });

  test_("adding a stop at all: the insert the screen sends must be one the database accepts", async ({ signedIn }) => {
    const page = signedIn;
    await seedBoard(page);
    const { props, techName } = scratch.cast;

    const spareDayName = DAY_NAMES[(BOARD_DOW + 1) % 7];
    await openRouteBuilder(page, techName, spareDayName);

    const filterTrigger = page.getByRole("combobox").filter({ hasText: /Unassigned|Assigned/ }).first();
    await pickFromSelect(filterTrigger, "Assigned");
    await page.getByRole("button", { name: /select location/i }).click();
    await page.getByRole("option", { name: new RegExp(props[0].label.slice(0, 12), "i") }).first().click();
    await settle(page);

    tape.reset();
    await page.getByRole("button", { name: /add route assignment/i }).click();
    await settle(page);
    await page.waitForTimeout(2_500);

    const inserts = tape.calls.filter((c) => c.name === "route_assignments" && c.method === "POST");
    expect(inserts.length, "the Add button never reached route_assignments").toBeGreaterThan(0);

    const rejected = inserts.filter((i) => i.status >= 400);
    expect(
      rejected.map((r) => `${r.status} ${r.response.slice(0, 300)}`),
      `Add Route Assignment was rejected by the database. Payload: ${JSON.stringify(inserts[0].request)}`,
    ).toEqual([]);

    // If the row landed, the follow-up visit backfill must land too — an
    // assignment with no visits is a stop that exists on the board and on
    // nobody's day.
    const created = (await boardAssignments(page, scratch.propIds)).filter((a) => a.day_of_week === (BOARD_DOW + 1) % 7);
    if (created.length) {
      const upserts = tape.calls.filter((c) => c.name === "visits" && c.method === "POST");
      expect(
        upserts.filter((u) => u.status >= 400).map((u) => `${u.status} ${u.response.slice(0, 300)}`),
        "the assignment was created but its visit backfill was rejected — the stop exists with no visits",
      ).toEqual([]);
    }
  });

  test_("drag-reorder writes exactly one RPC and leaves a contiguous 1..n", async ({ signedIn }) => {
    const page = signedIn;
    const { a1, a2, a3 } = await seedBoard(page);
    const { techName } = scratch.cast;

    await openRouteBuilder(page, techName, BOARD_DAY_NAME);
    await expect(dragHandles(page)).toHaveCount(3, { timeout: 20_000 });

    tape.reset();
    await dragStop(page, 2, 0); // last stop to the top
    await settle(page);
    await page.waitForTimeout(1_500);

    const reorders = tape.of("reorder_route_stops");
    expect(reorders.length, `one drag fired ${reorders.length} reorder_route_stops calls`).toBe(1);
    expect(reorders[0].status, `reorder_route_stops answered ${reorders[0].response.slice(0, 300)}`).toBeLessThan(300);

    const live = await boardAssignments(page, scratch.propIds);
    const rank = (id: string) => live.find((a) => a.id === id)?.route_order ?? null;

    // [1,2,3] with the third dragged to the top must become [2,3,1].
    expect(
      { first: rank(a3.assignmentId), second: rank(a1.assignmentId), third: rank(a2.assignmentId) },
      "the saved order does not match the order the screen showed",
    ).toEqual({ first: 1, second: 2, third: 3 });

    expect(rankBreaks(live), "reorder left duplicate or non-contiguous route_order").toEqual([]);

    // The tech app reads visits.route_order, the board reads assignments.route_order.
    const fut = await boardVisits(page, scratch.propIds);
    const drift = fut
      .filter((v) => v.route_assignment_id && v.status === "scheduled")
      .filter((v) => v.route_order !== rank(v.route_assignment_id!))
      .map((v) => `visit ${v.id.slice(0, 8)} ${v.scheduled_date} order ${v.route_order} vs assignment ${rank(v.route_assignment_id!)}`);
    expect(drift, "the tech's stop numbers no longer match the dispatcher's after a reorder").toEqual([]);
    expect(duplicateVisits(fut), "a reorder created duplicate visits").toEqual([]);
  });

  test_("a drag out and back leaves the board byte-identical", async ({ signedIn }) => {
    const page = signedIn;
    const { a1, a2, a3 } = await seedBoard(page);
    const { techName } = scratch.cast;

    const before = await boardAssignments(page, scratch.propIds);
    const beforeVisits = await boardVisits(page, scratch.propIds);

    await openRouteBuilder(page, techName, BOARD_DAY_NAME);
    await expect(dragHandles(page)).toHaveCount(3, { timeout: 20_000 });

    tape.reset();
    await dragStop(page, 2, 0); // [1,2,3] → [3,1,2]
    await settle(page);
    await page.waitForTimeout(1_200);
    await dragStop(page, 0, 2); // [3,1,2] → [1,2,3]
    await settle(page);
    await page.waitForTimeout(1_500);

    expect(tape.of("reorder_route_stops").length, "two drags should be two RPCs").toBe(2);

    const after = await boardAssignments(page, scratch.propIds);
    const rankOf = (rows: Assignment[], id: string) => rows.find((a) => a.id === id)?.route_order ?? null;

    for (const id of [a1.assignmentId, a2.assignmentId, a3.assignmentId]) {
      expect(
        rankOf(after, id),
        `stop ${id.slice(0, 8)} did not come back to its original position after a there-and-back drag`,
      ).toBe(rankOf(before, id));
    }
    expect(after.length, "a there-and-back drag changed how many assignments exist").toBe(before.length);

    const afterVisits = await boardVisits(page, scratch.propIds);
    expect(afterVisits.length, "a there-and-back drag changed how many visits exist").toBe(beforeVisits.length);
    expect(duplicateVisits(afterVisits), "a there-and-back drag produced duplicates").toEqual([]);
    expect(rankBreaks(after), "a there-and-back drag left broken route_order").toEqual([]);
  });

  test_("two drags before the first answer land the order the screen ended on", async ({ signedIn }) => {
    const page = signedIn;
    const { a1, a2, a3 } = await seedBoard(page);
    const { techName } = scratch.cast;

    await openRouteBuilder(page, techName, BOARD_DAY_NAME);
    await expect(dragHandles(page)).toHaveCount(3, { timeout: 20_000 });

    tape.reset();
    // No settle between them: the second RPC is issued while the first is still
    // in flight. The this-week path has no in-flight guard and no chain — only
    // the next-week (edge function) path is serialized.
    await dragStop(page, 2, 0); // [1,2,3] → [3,1,2]
    await dragStop(page, 2, 1); // [3,1,2] → [3,2,1]
    await settle(page);
    await page.waitForTimeout(2_500);

    const calls = tape.of("reorder_route_stops");
    expect(calls.length, "expected two reorder RPCs").toBe(2);
    expect(
      calls.filter((c) => c.status >= 400).map((c) => `${c.status} ${c.response.slice(0, 200)}`),
      "a rapid second drag was rejected",
    ).toEqual([]);

    const live = await boardAssignments(page, scratch.propIds);
    const rank = (id: string) => live.find((a) => a.id === id)?.route_order ?? null;
    expect(
      { third: rank(a3.assignmentId), second: rank(a2.assignmentId), first: rank(a1.assignmentId) },
      `two rapid drags did not persist the final on-screen order. RPC payloads:\n` +
        calls.map((c) => JSON.stringify(c.request)).join("\n"),
    ).toEqual({ third: 1, second: 2, first: 3 });
    expect(rankBreaks(live), "two rapid drags left broken route_order").toEqual([]);
  });

  test_("removing a stop and putting it back: the pool must come back", async ({ signedIn }) => {
    const page = signedIn;
    const { a1 } = await seedBoard(page);
    const { props, techName } = scratch.cast;

    await openRouteBuilder(page, techName, BOARD_DAY_NAME);
    await expect(dragHandles(page)).toHaveCount(3, { timeout: 20_000 });

    tape.reset();
    await page.locator('button[title="Remove"]').first().click();
    await settle(page);
    await page.waitForTimeout(1_500);

    // The removal itself must be complete: assignment closed AND its future
    // visits gone. A half-applied removal is a stop the tech keeps seeing.
    const afterRemove = await boardAssignments(page, scratch.propIds);
    const removed = afterRemove.find((a) => a.id === a1.assignmentId);
    expect(removed?.active, "the stop was 'removed' but its assignment is still active").toBe(false);

    const futAfterRemove = await boardVisits(page, scratch.propIds);
    expect(
      futAfterRemove.filter((v) => v.route_assignment_id === a1.assignmentId).map((v) => v.scheduled_date),
      "the assignment was closed but its future visits survived — the tech still sees a removed stop",
    ).toEqual([]);
    expect(
      orphanVisits(futAfterRemove, afterRemove),
      "removing a stop left visits pointing at a dead assignment",
    ).toEqual([]);

    // Now the reversal the owner actually does: put it back.
    await page.reload();
    await settle(page);
    await openRouteBuilder(page, techName, BOARD_DAY_NAME);

    const filterTrigger = page.getByRole("combobox").filter({ hasText: /Unassigned|Assigned/ }).first();
    await pickFromSelect(filterTrigger, "Unassigned");
    await page.getByRole("button", { name: /select location/i }).click();

    const option = page.getByRole("option", { name: new RegExp(props[0].label.slice(0, 12), "i") }).first();
    const reachable = await option.count();
    expect(
      reachable,
      `the pool just removed from the route is not offered in the "Unassigned" picker, ` +
        `so it cannot be put back through this screen`,
    ).toBeGreaterThan(0);
    await option.click();
    await settle(page);

    tape.reset();
    await page.getByRole("button", { name: /add route assignment/i }).click();
    await settle(page);
    await page.waitForTimeout(2_500);

    const inserts = tape.calls.filter((c) => c.name === "route_assignments" && c.method === "POST");
    expect(
      inserts.filter((i) => i.status >= 400).map((i) => `${i.status} ${i.response.slice(0, 300)}`),
      "putting back a stop that was just removed was rejected — the removal is one-way",
    ).toEqual([]);

    const finalAssignments = await boardAssignments(page, scratch.propIds);
    const back = finalAssignments.filter(
      (a) => a.property_id === props[0].id && a.day_of_week === BOARD_DOW && a.active,
    );
    expect(back.length, "the pool did not come back onto the board as exactly one active stop").toBe(1);

    const fut = await boardVisits(page, scratch.propIds);
    expect(
      fut.filter((v) => v.property_id === props[0].id && v.status === "scheduled").length,
      "the pool is back on the master route but has no visits — an invisible stop",
    ).toBeGreaterThan(0);
    expect(duplicateVisits(fut), "remove-then-re-add produced duplicate visits").toEqual([]);
  });

  test_("reassigning a stop to another tech and back conserves the board", async ({ signedIn }) => {
    const page = signedIn;
    const { a1 } = await seedBoard(page);
    const { props, techName, mgrName } = scratch.cast;

    const before = await boardVisits(page, scratch.propIds);
    const censusBefore = before
      .filter((v) => v.status === "scheduled")
      .map((v) => `${v.property_id}|${v.scheduled_date}`)
      .sort();

    await openRouteBuilder(page, techName, BOARD_DAY_NAME);
    await expect(dragHandles(page)).toHaveCount(3, { timeout: 20_000 });

    tape.reset();
    await page.locator('button[title="Reassign"]').first().click();
    await page.getByRole("menuitem", { name: mgrName }).first().click();
    await settle(page);
    await page.waitForTimeout(1_500);

    const out = tape.of("reassign_route_stops");
    expect(out.length, `one reassign fired ${out.length} RPCs`).toBe(1);
    expect(out[0].status, `reassign_route_stops answered ${out[0].response.slice(0, 300)}`).toBeLessThan(300);

    const mid = await boardAssignments(page, scratch.propIds);
    expect(
      mid.find((a) => a.id === a1.assignmentId)?.agent_id,
      "the stop was reassigned on screen but the assignment kept its old tech",
    ).toBe(scratch.cast.mgrId);
    expect(rankBreaks(mid), "reassigning a stop left broken route_order on one of the two techs").toEqual([]);

    const midVisits = await boardVisits(page, scratch.propIds);
    expect(techDrift(midVisits, mid), "the visits still name the old tech after the reassign").toEqual([]);
    expect(duplicateVisits(midVisits), "reassigning a stop produced duplicate visits").toEqual([]);

    // …and back again.
    await page.reload();
    await settle(page);
    await openRouteBuilder(page, mgrName, BOARD_DAY_NAME);
    await expect(dragHandles(page).first()).toBeVisible({ timeout: 20_000 });

    const rows = page.locator('button[title="Reassign"]');
    await expect(rows.first()).toBeVisible();
    // The manager now holds their own stop plus the moved one; move the moved
    // one back by matching the pool name on the row.
    const movedRow = page
      .locator("div")
      .filter({ hasText: new RegExp(props[0].label.slice(0, 12), "i") })
      .locator('button[title="Reassign"]')
      .last();
    await movedRow.click();
    await page.getByRole("menuitem", { name: techName }).first().click();
    await settle(page);
    await page.waitForTimeout(1_500);

    const after = await boardAssignments(page, scratch.propIds);
    const afterVisits = await boardVisits(page, scratch.propIds);
    const censusAfter = afterVisits
      .filter((v) => v.status === "scheduled")
      .map((v) => `${v.property_id}|${v.scheduled_date}`)
      .sort();

    expect(censusAfter, "a there-and-back reassign lost or duplicated a stop").toEqual(censusBefore);
    expect(rankBreaks(after), "a there-and-back reassign left broken route_order").toEqual([]);
    expect(duplicateVisits(afterVisits), "a there-and-back reassign produced duplicates").toEqual([]);
    expect(orphanVisits(afterVisits, after), "a there-and-back reassign orphaned visits").toEqual([]);
  });

  test_("moving a whole day and moving it back", async ({ signedIn }) => {
    test_.setTimeout(90_000);
    const page = signedIn;
    await seedBoard(page);
    const { techName } = scratch.cast;

    const beforeVisits = await boardVisits(page, scratch.propIds);
    const censusBefore = beforeVisits
      .filter((v) => v.status === "scheduled")
      .map((v) => `${v.property_id}|${v.scheduled_date}`)
      .sort();

    await openRouteBuilder(page, techName, BOARD_DAY_NAME);

    const targetDow = (BOARD_DOW + 1) % 7;
    const targetName = DAY_NAMES[targetDow];

    tape.reset();
    await page.getByRole("button", { name: /move day/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    const combos = dialog.getByRole("combobox");
    await pickFromSelect(combos.nth(0), techName); // Technician
    await pickFromSelect(combos.nth(1), BOARD_DAY_NAME); // From day
    await pickFromSelect(combos.nth(2), targetName); // To day
    await pickFromSelect(combos.nth(4), /One time only/); // Type of change
    await settle(page);
    await page.waitForTimeout(1_500);

    // The dialog previews with _dry_run => true before anything is committed.
    const dry = tape.of("move_route_day").filter((c) => (c.request as any)?._dry_run === true);
    expect(dry.length, "the Move Day dialog never ran a dry run before offering the button").toBeGreaterThan(0);
    const lastDry = dry[dry.length - 1];
    expect(lastDry.status, `the dry run failed: ${lastDry.response.slice(0, 300)}`).toBeLessThan(300);

    const preview = JSON.parse(lastDry.response || "{}");
    expect(
      Number(preview.visits_moved ?? 0),
      `the preview says nothing will move, so there is nothing to test: ${lastDry.response.slice(0, 300)}`,
    ).toBeGreaterThan(0);

    await dialog.getByRole("button", { name: /move route/i }).click();
    await settle(page);
    await page.waitForTimeout(2_000);

    const real = tape.of("move_route_day").filter((c) => (c.request as any)?._dry_run === false);
    expect(real.length, "the Move button never issued a real move").toBe(1);
    expect(real[0].status, `the real move failed after a clean dry run: ${real[0].response.slice(0, 400)}`).toBeLessThan(
      300,
    );

    const midAssignments = await boardAssignments(page, scratch.propIds);
    const midVisits = await boardVisits(page, scratch.propIds);

    // A one-time move must not leave visits pointing at an assignment that
    // still claims a different weekday — the nightly cron refills the vacated
    // date and the pool ends up on the board twice.
    expect(
      dowDrift(midVisits, midAssignments),
      `a one-time day move left visits whose weekday disagrees with the assignment they still ` +
        `point at. The 04:15 materialize-visits cron dedups only on ` +
        `(company_id, route_assignment_id, scheduled_date), so the vacated date looks unfilled ` +
        `and gets a fresh visit — the moved stop comes back and the pool is serviced twice.`,
    ).toEqual([]);
    expect(duplicateVisits(midVisits), "a one-time day move produced duplicate visits").toEqual([]);

    // …and back.
    await page.reload();
    await settle(page);
    await openRouteBuilder(page, techName, BOARD_DAY_NAME);
    tape.reset();
    await page.getByRole("button", { name: /move day/i }).click();
    const d2 = page.getByRole("dialog");
    await expect(d2).toBeVisible();
    const c2 = d2.getByRole("combobox");
    await pickFromSelect(c2.nth(0), techName);
    await pickFromSelect(c2.nth(1), targetName);
    await pickFromSelect(c2.nth(2), BOARD_DAY_NAME);
    await pickFromSelect(c2.nth(4), /One time only/);
    await settle(page);
    await page.waitForTimeout(1_500);
    await d2.getByRole("button", { name: /move route/i }).click();
    await settle(page);
    await page.waitForTimeout(2_000);

    const afterVisits = await boardVisits(page, scratch.propIds);
    const afterAssignments = await boardAssignments(page, scratch.propIds);
    const censusAfter = afterVisits
      .filter((v) => v.status === "scheduled")
      .map((v) => `${v.property_id}|${v.scheduled_date}`)
      .sort();

    expect(censusAfter, "moving a day out and back did not restore the same stops on the same dates").toEqual(
      censusBefore,
    );
    expect(duplicateVisits(afterVisits), "moving a day out and back produced duplicates").toEqual([]);
    expect(dowDrift(afterVisits, afterAssignments), "moving a day out and back left weekday drift").toEqual([]);
  });

  test_("clearing a day's tech and handing it to another one keeps the stops", async ({ signedIn }) => {
    test_.setTimeout(90_000);
    const page = signedIn;
    await seedBoard(page);
    const { techName, mgrName, mgrId } = scratch.cast;

    const beforeVisits = await boardVisits(page, scratch.propIds);
    const censusBefore = beforeVisits
      .filter((v) => v.status === "scheduled")
      .map((v) => `${v.property_id}|${v.scheduled_date}`)
      .sort();

    await openRouteBuilder(page, techName, BOARD_DAY_NAME);

    tape.reset();
    await page.getByRole("button", { name: /day crews/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // Clear the technician off the board's weekday.
    const dayPanel = dialog
      .locator("div")
      .filter({ hasText: new RegExp(`^${BOARD_DAY_NAME}$`) })
      .first();
    await expect(dayPanel).toBeVisible({ timeout: 10_000 });

    const clearButtons = dialog.getByRole("button", { name: /clear tech/i });
    await expect(clearButtons.first()).toBeVisible({ timeout: 10_000 });
    await clearButtons.first().click();
    await settle(page);
    await page.waitForTimeout(2_000);

    const unassign = tape.of("unassign_route_day");
    expect(unassign.length, "Clear tech did not call unassign_route_day").toBe(1);
    expect(unassign[0].status, `unassign_route_day failed: ${unassign[0].response.slice(0, 300)}`).toBeLessThan(300);

    const afterClear = await boardAssignments(page, scratch.propIds);
    const visitsAfterClear = await boardVisits(page, scratch.propIds);
    const stillCovered = afterClear
      .filter((a) => a.active && a.agent_id === null && a.day_of_week === BOARD_DOW)
      .filter((a) => !visitsAfterClear.some((v) => v.route_assignment_id === a.id && v.status === "scheduled"))
      .map((a) => `assignment ${a.id.slice(0, 8)} property ${a.property_id.slice(0, 8)}`);

    // Now hand the day to somebody.
    const assignSelect = dialog.getByRole("combobox").last();
    await pickFromSelect(assignSelect, mgrName);
    await dialog.getByRole("button", { name: /^assign$/i }).first().click();
    await settle(page);
    await page.waitForTimeout(2_000);

    const assign = tape.of("assign_route_day_tech");
    expect(assign.length, "Assign did not call assign_route_day_tech").toBe(1);
    expect(assign[0].status, `assign_route_day_tech failed: ${assign[0].response.slice(0, 300)}`).toBeLessThan(300);

    const after = await boardAssignments(page, scratch.propIds);
    const afterVisits = await boardVisits(page, scratch.propIds);

    // The dialog's whole promise is "stops belong to the day". They must still
    // be there, on the same dates, now belonging to the new tech.
    const censusAfter = afterVisits
      .filter((v) => v.status === "scheduled")
      .map((v) => `${v.property_id}|${v.scheduled_date}`)
      .sort();
    expect(
      censusAfter,
      `clearing a day's tech and handing it to another one lost stops.\n` +
        `Assignments left with no visit right after the clear:\n  ${stillCovered.join("\n  ") || "(none)"}\n` +
        `Neither unassign_route_day nor assign_route_day_tech creates visits, so the day stays ` +
        `empty until the 04:15 cron runs.`,
    ).toEqual(censusBefore);

    expect(techDrift(afterVisits, after), "the visits still name the cleared tech").toEqual([]);
    expect(
      rankBreaks(after),
      "handing a day to one tech merged two crews and collided their route_order",
    ).toEqual([]);

    // assign_route_day_tech matches on `agent_id is null and day_of_week = _day`
    // with no id list — it must not sweep up stops that were never part of the
    // crew being handed over.
    const swept = after.filter((a) => a.day_of_week === BOARD_DOW && a.active && a.agent_id === mgrId);
    expect(
      swept.length,
      `assign_route_day_tech gave the new tech ${swept.length} stops on ${BOARD_DAY_NAME}; ` +
        `only the cleared crew (3) plus their own existing stop (1) should be theirs`,
    ).toBeLessThanOrEqual(4);
  });

  test_("swapping which tech works a day, and swapping back", async ({ signedIn }) => {
    test_.setTimeout(90_000);
    const page = signedIn;
    await seedBoard(page);
    const { techName } = scratch.cast;

    const before = await boardAssignments(page, scratch.propIds);
    const ownerOf = (rows: Assignment[]) =>
      Object.fromEntries(rows.map((a) => [a.id, a.agent_id])) as Record<string, string | null>;
    const beforeOwners = ownerOf(before);

    await openRouteBuilder(page, techName, BOARD_DAY_NAME);
    tape.reset();
    await page.getByRole("button", { name: /day crews/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    const swapA = dialog.getByRole("combobox").nth(0);
    const swapB = dialog.getByRole("combobox").nth(1);
    await swapA.click();
    const optionsA = page.getByRole("option");
    await expect(optionsA.first()).toBeVisible({ timeout: 10_000 });
    if ((await optionsA.count()) < 2) {
      test_.skip(true, "fewer than two day-crews exist to swap between");
    }
    await optionsA.first().click();
    await swapB.click();
    await page.getByRole("option").first().click();

    await dialog.getByRole("button", { name: /^swap$/i }).click();
    await settle(page);
    await page.waitForTimeout(2_000);

    const swaps = tape.of("swap_route_day_techs");
    expect(swaps.length, "Swap did not call swap_route_day_techs").toBe(1);
    expect(swaps[0].status, `swap_route_day_techs failed: ${swaps[0].response.slice(0, 300)}`).toBeLessThan(300);

    const mid = await boardAssignments(page, scratch.propIds);
    const midVisits = await boardVisits(page, scratch.propIds);
    expect(
      techDrift(midVisits, mid),
      "after swapping the day's techs, visits still name the old technician — " +
        "the dispatcher board and the tech's phone disagree",
    ).toEqual([]);
    expect(rankBreaks(mid), "swapping day techs collided route_order").toEqual([]);
    expect(duplicateVisits(midVisits), "swapping day techs produced duplicate visits").toEqual([]);

    // Swap back: the same two crews, reversed.
    await page.reload();
    await settle(page);
    await openRouteBuilder(page, techName, BOARD_DAY_NAME);
    await page.getByRole("button", { name: /day crews/i }).click();
    const d2 = page.getByRole("dialog");
    await expect(d2).toBeVisible();
    await d2.getByRole("combobox").nth(0).click();
    await page.getByRole("option").first().click();
    await d2.getByRole("combobox").nth(1).click();
    await page.getByRole("option").first().click();
    await d2.getByRole("button", { name: /^swap$/i }).click();
    await settle(page);
    await page.waitForTimeout(2_000);

    const after = await boardAssignments(page, scratch.propIds);
    expect(ownerOf(after), "swapping two day-crews and swapping back did not restore the original owners").toEqual(
      beforeOwners,
    );
    const afterVisits = await boardVisits(page, scratch.propIds);
    expect(techDrift(afterVisits, after), "swap-and-swap-back left visits on the wrong tech").toEqual([]);
    expect(duplicateVisits(afterVisits), "swap-and-swap-back produced duplicates").toEqual([]);
  });

  test_("dashboard: handing a whole day to another tech", async ({ signedIn }) => {
    const page = signedIn;
    await seedBoard(page);
    const { techName, mgrName, mgrId } = scratch.cast;

    await page.goto("/routes/dashboard");
    await settle(page);
    await pickDashboardDate(page, D1);

    const techCard = page
      .getByRole("button")
      .filter({ hasText: new RegExp(techName) })
      .first();
    await expect(techCard).toBeVisible({ timeout: 20_000 });
    await techCard.click();
    await settle(page);

    const reassignAll = page.getByRole("button", { name: /reassign all stops/i });
    await expect(reassignAll).toBeVisible({ timeout: 10_000 });

    tape.reset();
    await reassignAll.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await pickFromSelect(dialog.getByRole("combobox").first(), mgrName);
    await dialog.getByRole("button", { name: /^reassign$/i }).click();
    await settle(page);
    await page.waitForTimeout(2_000);

    const patches = tape.calls.filter((c) => c.name === "visits" && c.method === "PATCH");
    expect(patches.length, "Reassign all stops never reached the visits table").toBeGreaterThan(0);
    expect(
      patches.filter((p) => p.status >= 400).map((p) => `${p.status} ${p.response.slice(0, 300)}`),
      "Reassign all stops was rejected by the database — the control cannot work",
    ).toEqual([]);

    const fut = await boardVisits(page, scratch.propIds);
    const onDate = fut.filter((v) => v.scheduled_date === ymd(D1) && v.status === "scheduled");
    expect(
      onDate.filter((v) => v.agent_id !== mgrId).length,
      `${onDate.filter((v) => v.agent_id !== mgrId).length} stops on ${ymd(D1)} kept their old tech ` +
        `after "Reassign all stops" reported success`,
    ).toBe(0);
    expect(duplicateVisits(fut), "reassigning a whole day produced duplicate visits").toEqual([]);
  });

  test_("dashboard: moving a stop onto a date the pool is already booked", async ({ signedIn }) => {
    const page = signedIn;
    await seedBoard(page);
    const { props, techId } = scratch.cast;

    // A one-off visit for a pool that is ALSO on the recurring route. This is
    // what Schedule → Add Visit writes: visit_type 'recurring', no
    // route_assignment_id. Seeded directly because every in-app path that
    // creates one is itself under test elsewhere in this file.
    const looseDate = ymd(plusDays(D1, 1));
    const looseId = await scratch.seedLooseVisit(props[0].id, techId, looseDate);

    await page.goto("/routes/dashboard");
    await settle(page);
    await pickDashboardDate(page, plusDays(D1, 1));

    // Select the loose stop and move it onto D1, where props[0] already has a visit.
    const selectBtn = page.getByRole("button", { name: /^select$/i }).filter({ visible: true }).first();
    await expect(selectBtn).toBeVisible({ timeout: 20_000 });
    await selectBtn.click();

    const boxes = page.getByRole("checkbox", { name: "Select stop" }).filter({ visible: true });
    await expect(boxes.first()).toBeVisible({ timeout: 10_000 });
    await boxes.first().check();

    tape.reset();
    await page.getByRole("button", { name: /^move$/i }).filter({ visible: true }).first().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.locator("#bulk-move-date").fill(ymd(D1));
    await settle(page);
    await page.waitForTimeout(1_000);

    // The dialog runs its own conflict pre-check and tells the user what will
    // happen. Whatever it promises has to be true.
    const warned = await dialog.getByText(/already (has|have) a visit/i).count();

    await dialog.getByRole("button", { name: /move stops/i }).click();
    await settle(page);
    await page.waitForTimeout(2_000);

    const fut = await boardVisits(page, scratch.propIds);
    const moved = fut.find((v) => v.id === looseId);
    const dupes = duplicateVisits(fut);

    expect(
      dupes,
      `Moving a one-off stop onto a date the pool is already booked created ${dupes.length} ` +
        `same-pool/same-date pair(s). The dialog ${warned ? "DID warn that the move would be rejected" : "did not warn"}, ` +
        `and the move landed anyway: visits_assignment_date_uk is keyed on ` +
        `(company_id, route_assignment_id, scheduled_date) and this visit has route_assignment_id NULL, ` +
        `so nothing in the schema can stop it. Moved visit now on ${moved?.scheduled_date}.`,
    ).toEqual([]);
  });

  test_("navigating away mid-removal must not strand the visits", async ({ signedIn }) => {
    const page = signedIn;
    const { a1 } = await seedBoard(page);
    const { techName } = scratch.cast;

    await openRouteBuilder(page, techName, BOARD_DAY_NAME);
    await expect(dragHandles(page)).toHaveCount(3, { timeout: 20_000 });

    // Remove closes the assignment with a PATCH and then deletes its future
    // visits with a second, separate request. Leaving the page between the two
    // is an ordinary thing for a dispatcher to do.
    tape.reset();
    await page.locator('button[title="Remove"]').first().click();
    await page.goto("/routes/dashboard");
    await settle(page);
    await page.waitForTimeout(2_500);

    const live = await boardAssignments(page, scratch.propIds);
    const fut = await boardVisits(page, scratch.propIds);
    const closed = live.find((a) => a.id === a1.assignmentId);

    if (closed?.active === true) {
      // The PATCH never landed either — nothing happened, which is consistent.
      expect(
        fut.filter((v) => v.route_assignment_id === a1.assignmentId).length,
        "the assignment is still active but its visits were deleted — a half-applied removal",
      ).toBeGreaterThan(0);
      return;
    }

    expect(
      orphanVisits(fut, live),
      `Navigating away between the two halves of a stop removal left future visits pointing at a ` +
        `closed assignment. The dispatcher board shows the stop gone; the tech's phone still has it, ` +
        `and no cleanup path looks for visits on a dead assignment.`,
    ).toEqual([]);
  });

  test_("next week: a gesture that reports success must actually change something", async ({ signedIn }) => {
    test_.setTimeout(90_000);
    const page = signedIn;
    const { a1 } = await seedBoard(page);
    const { techName } = scratch.cast;

    await openRouteBuilder(page, techName, BOARD_DAY_NAME);
    await page.getByRole("button", { name: /^next week$/i }).first().click();
    await settle(page);

    const handles = dragHandles(page);
    await expect(handles.first()).toBeVisible({ timeout: 20_000 });

    const beforeVisits = await boardVisits(page, scratch.propIds);
    const beforeOnD2 = beforeVisits.filter((v) => v.scheduled_date === ymd(D2) && v.status === "scheduled").length;
    expect(beforeOnD2, `no visits on ${ymd(D2)} to plan against`).toBeGreaterThan(0);

    tape.reset();
    await page.locator('button[title="Remove"]').first().click();
    await settle(page);
    await page.waitForTimeout(4_000);

    const applied = tape.of("apply-route-changes");
    expect(applied.length, "removing a next-week stop never called apply-route-changes").toBeGreaterThan(0);

    const failures = applied.filter((c) => c.status >= 400);
    expect(
      failures.map((f) => `${f.status} ${f.response.slice(0, 400)}`),
      `Every next-week route edit goes through the apply-route-changes edge function and it ` +
        `answered an error, while the screen had already toasted "Removed from next week's route" ` +
        `before awaiting it. The stop looks moved and is not.`,
    ).toEqual([]);

    const afterVisits = await boardVisits(page, scratch.propIds);
    const afterOnD2 = afterVisits.filter((v) => v.scheduled_date === ymd(D2) && v.status === "scheduled").length;
    expect(
      afterOnD2,
      `the screen said the stop was removed from next week but ${ymd(D2)} still has the same ` +
        `${afterOnD2} visits`,
    ).toBeLessThan(beforeOnD2);

    const live = await boardAssignments(page, scratch.propIds);
    expect(duplicateVisits(afterVisits), "a next-week edit produced duplicate visits").toEqual([]);
    expect(orphanVisits(afterVisits, live), "a next-week edit orphaned visits").toEqual([]);
    expect(
      live.filter((a) => a.active && a.end_date !== null && a.end_date < ymd(TODAY)).map((a) => a.id),
      "apply-route-changes closed an assignment with end_date but left it active — it still holds " +
        "the unique-index slot and blocks the replacement",
    ).toEqual([]);
    // Keep a1 referenced so a future edit cannot silently drop the seed it relies on.
    expect(a1.assignmentId).toBeTruthy();
  });

  test_("the whole run is clean: no cross-tenant row, no server error", async ({ signedIn }) => {
    const page = signedIn;
    await seedBoard(page);
    await openRouteBuilder(page, scratch.cast.techName, BOARD_DAY_NAME);
    await page.goto("/routes/dashboard");
    await settle(page);

    const live = await boardAssignments(page, scratch.propIds);
    const fut = await boardVisits(page, scratch.propIds);
    expect(tenantBreaks(live), "an assignment carries the wrong company_id").toEqual([]);
    expect(tenantBreaks(fut), "a visit carries the wrong company_id").toEqual([]);

    const errors = watcher.serverErrors().map((c) => `${c.status} ${c.method} ${c.resource}`);
    expect(errors, "the route screens returned 5xx while merely being opened").toEqual([]);
    expect(watcher.schemaFailures(), "the route screens ask for something the database does not have").toEqual([]);
  });
});
