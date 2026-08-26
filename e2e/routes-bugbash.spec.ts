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
 * Every assertion here is on the NETWORK (which RPC fired, how often, and what
 * it answered) or on the ROWS afterwards — never on markup. This app has one
 * data-testid, so a selector-shaped assertion would rot and then get switched
 * off; and the bugs being hunted are all invisible in the DOM anyway. A
 * duplicated visit, an orphaned assignment and a stop that silently never comes
 * back all render as the same cheerful green toast.
 *
 * TENANCY. Every row is written through the signed-in owner's own JWT, so
 * `set_company_id` stamps the test tenant on it and RLS puts the live company
 * out of reach. `capture()` proves that rather than assuming it, before the
 * first write. Nothing here may touch Florida's Best Pools.
 *
 * A SHARED TENANT. This tenant has four pools and three staff, and other runs
 * use it at the same time. Two consequences run through the whole file:
 *
 *   1. Every query, assertion and delete is scoped to the four fixture pools
 *      this spec owns. A tenant-wide sweep would delete somebody else's board;
 *      a tenant-wide invariant check would blame this spec for their rows.
 *   2. The weekday the board is built on is CHOSEN AT RUNTIME from the days
 *      that currently hold no foreign stop. Several RPCs under test
 *      (`assign_route_day_tech`, `unassign_route_day`) act on a whole weekday
 *      across the tenant, so a weekday somebody else is holding would yield a
 *      "finding" that is really just contention.
 */

const TEST_TENANT = "b3e9ffcb-5f2f-43bd-a2de-01b3b3698833";
/** Florida's Best Pools — a live business. Only ever asserted against. */
const LIVE_TENANT = "533b743b-0551-4b86-866b-dc602e6b0c2f";

const NO_UUID = "00000000-0000-0000-0000-000000000000";
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// ─────────────────────────────────────────────────────────────────────────────
// Dates — local, yyyy-MM-dd, matching what the app writes.
// ─────────────────────────────────────────────────────────────────────────────

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const plusDays = (d: Date, n: number) => {
  const c = new Date(d);
  c.setDate(c.getDate() + n);
  return c;
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const TODAY = new Date();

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

const ASSIGNMENT_COLS = "select=id,property_id,agent_id,day_of_week,route_order,active,end_date,company_id";
const VISIT_COLS =
  "select=id,property_id,route_assignment_id,agent_id,scheduled_date,status,route_order,visit_type,job_id,company_id";

/** Restricts a query to the pools this spec owns. See "A SHARED TENANT" above. */
const scope = (ids: string[]) => `property_id=in.(${ids.join(",")})`;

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

  /** The weekday the board sits on, and a second free one to move it to. */
  boardDow = 0;
  targetDow = 0;
  /** This week's and next week's occurrence of `boardDow`. */
  d1!: Date;
  d2!: Date;

  constructor(private page: Page) {}

  get propIds(): string[] {
    return this.cast.props.map((p) => p.id);
  }
  get dayName(): string {
    return DAY_NAMES[this.boardDow];
  }
  get targetDayName(): string {
    return DAY_NAMES[this.targetDow];
  }

  assignments(): Promise<Assignment[]> {
    return restSelect(
      this.page,
      `route_assignments?${ASSIGNMENT_COLS}&company_id=eq.${TEST_TENANT}&${scope(this.propIds)}` +
        `&order=day_of_week,route_order`,
    ) as Promise<unknown[]> as Promise<Assignment[]>;
  }

  visits(): Promise<Visit[]> {
    return restSelect(
      this.page,
      `visits?${VISIT_COLS}&company_id=eq.${TEST_TENANT}&${scope(this.propIds)}` +
        `&scheduled_date=gte.${ymd(TODAY)}&order=scheduled_date,route_order`,
    ) as Promise<unknown[]> as Promise<Visit[]>;
  }

  /** Resolve the fixture pools and staff. Skips on a real data shortage. */
  async resolveCast(): Promise<void> {
    const props = (await restSelect(
      this.page,
      // Oldest first: the four seeded fixture pools. Another run's scratch
      // pools are always newer, so they can never displace one of ours.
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
        `Fixture tenant is short: ${props.length} active pools, tech=${!!tech}, manager=${!!mgr}. ` +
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
  }

  /**
   * Choose two weekdays that currently hold no stop belonging to anyone else.
   *
   * Only days 2..6 out are considered, so the board is always strictly in the
   * future. That matters: several route RPCs are gated on
   * `scheduled_date > current_date`, and a board including today would fold
   * "the RPC deliberately leaves today alone" into every result. Those
   * today-only breaks are real, but they belong to the RPC surface; this spec
   * wants a board where every guard passes, so whatever is left over is the
   * screen's doing.
   */
  async pickFreeWeekdays(): Promise<void> {
    const rows = (await restSelect(
      this.page,
      `route_assignments?select=day_of_week,property_id&company_id=eq.${TEST_TENANT}&active=is.true`,
    )) as { day_of_week: number; property_id: string }[];

    // Any live assignment makes a weekday unusable, whoever owns the pool.
    // Ignoring the ones on our own four pools was a hole: a concurrent run that
    // seeds THESE pools (they are the only four in the tenant, so it will) puts
    // a row on a weekday this spec then reads as free. seedStop meets the
    // one-active-assignment-per-pool-per-day index and gets a 23505, and the
    // board it does manage to build is numbered around somebody else's stops —
    // a "finding" that is really just two runs in the same tenant.
    const taken = new Set(rows.map((r) => r.day_of_week));

    const free: number[] = [];
    for (let offset = 2; offset <= 6; offset++) {
      const dow = plusDays(TODAY, offset).getDay();
      if (!taken.has(dow)) free.push(offset);
    }
    if (free.length < 2) {
      test_.skip(
        true,
        `Another run is holding stops on nearly every upcoming weekday ` +
          `(${[...taken].sort().map((d) => DAY_NAMES[d]).join(", ")}). These tests drive ` +
          `whole-weekday RPCs, so sharing a weekday would fake a finding.`,
      );
    }

    this.d1 = plusDays(TODAY, free[0]);
    this.d2 = plusDays(this.d1, 7);
    this.boardDow = this.d1.getDay();
    this.targetDow = plusDays(TODAY, free[1]).getDay();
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
    expect(
      (await restSelect(this.page, `route_assignments?select=id&company_id=eq.${LIVE_TENANT}&limit=1`)).length,
      "RLS let the test session see Florida's Best Pools route rows — STOP, do not write anything",
    ).toBe(0);
    expect(
      (await restSelect(this.page, `visits?select=id&company_id=eq.${LIVE_TENANT}&limit=1`)).length,
      "RLS let the test session see Florida's Best Pools visits — STOP",
    ).toBe(0);
  }

  /**
   * Insert one assignment and its materialized visits.
   *
   * There is deliberately no separate "register for cleanup" step. Teardown
   * sweeps this board back to the id set captured before the test, so a row is
   * covered from the instant PostgREST commits it — including a seed that
   * throws on its very next line. Nothing can be stranded mid-setup.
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
    expect(
      ra.status,
      `seeding an assignment failed — a 23505 here means the previous run's board was not swept, ` +
        `or another run has taken this pool on ${DAY_NAMES[opts.dayOfWeek]}: ${ra.text}`,
    ).toBeLessThan(300);
    const row = (ra.json as Assignment[])[0];
    expect(row.company_id, "seeded assignment landed outside the test tenant").toBe(TEST_TENANT);

    const visitIds: string[] = [];
    for (const date of opts.dates) {
      const v = await restWrite(this.page, "POST", "visits", {
        property_id: opts.propertyId,
        route_assignment_id: row.id,
        agent_id: opts.agentId,
        scheduled_date: date,
        status: "scheduled",
        visit_type: "recurring",
        route_order: opts.routeOrder,
      });
      expect(v.status, `seeding a visit failed: ${v.text}`).toBeLessThan(300);
      const vr = (v.json as Visit[])[0];
      expect(vr.company_id, "seeded visit landed outside the test tenant").toBe(TEST_TENANT);
      visitIds.push(vr.id);
    }
    return { assignmentId: row.id, visitIds };
  }

  /**
   * Run the refill the 04:15 cron runs, for one day of this board.
   *
   * `materialize_my_route_visits` is the tenant-scoped twin of the cron's
   * `materialize_route_visits`, it is granted to `authenticated`, and the
   * Schedule page calls it on every open. So this is not a synthetic poke: it
   * is "the next person opens Schedule after you moved a route". Both dedup on
   * exactly (company_id, route_assignment_id, scheduled_date) — which is the
   * hole a one-time move opens.
   *
   * The window is a single date, on a weekday already proven to hold no other
   * run's stops, so nothing outside this board can be materialized by it.
   */
  async runCronRefill(day: Date): Promise<number> {
    const r = await restWrite(this.page, "POST", "rpc/materialize_my_route_visits", {
      _start: ymd(day),
      _end: ymd(day),
    });
    expect(r.status, `materialize_my_route_visits failed: ${r.text}`).toBeLessThan(300);
    return Number(r.json ?? 0);
  }

  /** An ad-hoc visit with no assignment behind it — what Schedule → Add Visit writes. */
  async seedLooseVisit(propertyId: string, agentId: string, date: string): Promise<string> {
    const v = await restWrite(this.page, "POST", "visits", {
      property_id: propertyId,
      agent_id: agentId,
      scheduled_date: date,
      status: "scheduled",
      visit_type: "recurring",
      route_order: 1,
    });
    expect(v.status, `seeding a one-off visit failed: ${v.text}`).toBeLessThan(300);
    const row = (v.json as Visit[])[0];
    expect(row.company_id, "seeded visit landed outside the test tenant").toBe(TEST_TENANT);
    return row.id;
  }

  /**
   * Delete everything on THIS BOARD that was not there when the test started.
   *
   * The statuses are returned, not swallowed. A teardown that fails quietly is
   * how a suite starts every later run against a dirty board and then blames
   * the code under test — the first draft of this file did exactly that and
   * produced fifteen identical false "duplicate key" failures.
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
    await run("visits", `visits?company_id=eq.${TEST_TENANT}&${scope(ids)}&id=not.in.(${keepV})`);
    await run(
      "route_assignments",
      `route_assignments?company_id=eq.${TEST_TENANT}&${scope(ids)}&id=not.in.(${keepA})`,
    );
    // The RPCs' audit trail and advisory locks, scoped so a concurrent run's
    // rows are left alone.
    await run(
      "route_edit_locks",
      `route_edit_locks?company_id=eq.${TEST_TENANT}&agent_id=in.(${this.cast.techId},${this.cast.mgrId})`,
    );
    await run("route_change_log", `route_change_log?company_id=eq.${TEST_TENANT}&${scope(ids)}`);
    return problems;
  }

  /** Prove the restore landed, on this board only. */
  async proveRestored(): Promise<{ visits: number; assignments: number }> {
    const v = (await restSelect(
      this.page,
      `visits?select=id&company_id=eq.${TEST_TENANT}&${scope(this.propIds)}`,
    )) as { id: string }[];
    const a = (await restSelect(
      this.page,
      `route_assignments?select=id&company_id=eq.${TEST_TENANT}&${scope(this.propIds)}`,
    )) as { id: string }[];
    return { visits: v.length, assignments: a.length };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Invariants. All take rows already scoped to this board.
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
          .map(
            (v) =>
              `${v.id.slice(0, 8)} ra=${v.route_assignment_id?.slice(0, 8) ?? "NULL"} ` +
              `agent=${v.agent_id?.slice(0, 8) ?? "NULL"}`,
          )
          .join(" | ")}]`,
    );
}

/** A future scheduled visit whose assignment is missing, closed, or another tenant's. */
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
    const k = `agent ${a.agent_id.slice(0, 8)} / ${DAY_NAMES[a.day_of_week]}`;
    groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  const out: string[] = [];
  for (const [k, rows] of groups) {
    const orders = rows.map((r) => r.route_order ?? -1).sort((x, y) => x - y);
    const distinct = new Set(orders);
    if (distinct.size !== orders.length || !orders.every((o, i) => o === i + 1)) {
      out.push(`${k} → route_order [${orders.join(",")}] across ${rows.length} stops`);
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
      return vd === a.day_of_week
        ? []
        : [
            `visit ${v.id.slice(0, 8)} on ${v.scheduled_date} (${DAY_NAMES[vd]}) → ` +
              `assignment ${a.id.slice(0, 8)} still says ${DAY_NAMES[a.day_of_week]}`,
          ];
    });
}

/** A visit assigned to a different tech than the assignment behind it. */
function techDrift(rows: Visit[], live: Assignment[]): string[] {
  const byId = new Map(live.map((a) => [a.id, a]));
  return rows
    .filter((v) => v.status === "scheduled" && v.route_assignment_id)
    .flatMap((v) => {
      const a = byId.get(v.route_assignment_id!);
      if (!a || a.agent_id === v.agent_id) return [];
      return [
        `visit ${v.id.slice(0, 8)} ${v.scheduled_date} agent=${v.agent_id?.slice(0, 8) ?? "NULL"} ` +
          `vs assignment agent=${a.agent_id?.slice(0, 8) ?? "NULL"}`,
      ];
    });
}

/**
 * A weekly pool serviced twice inside one Monday-to-Sunday week.
 *
 * `duplicateVisits` only catches two visits on the SAME DATE, which is what an
 * index could in principle enforce. The failure this spec actually reproduces
 * is two days apart in date and identical in effect: the dispatcher moves a
 * stop from one weekday to another, and the pool ends up serviced on both.
 * Nothing looks wrong to a same-date check — the truck just turns up twice
 * that week.
 *
 * Only route-linked visits count. The tenant's fixture visits have no
 * assignment behind them and belong to no cadence, so including them would
 * report a double for every pool before the test even started.
 */
function weeklyDoubleService(rows: Visit[]): string[] {
  const weekOf = (date: string) => {
    const d = new Date(`${date}T12:00:00`);
    // Monday-anchored, matching the dashboard's own week strip.
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return ymd(d);
  };
  const seen = new Map<string, Visit[]>();
  for (const v of rows) {
    if (v.status !== "scheduled" || !v.route_assignment_id || v.job_id) continue;
    const k = `${v.property_id}|week of ${weekOf(v.scheduled_date)}`;
    seen.set(k, [...(seen.get(k) ?? []), v]);
  }
  return [...seen.entries()]
    .filter(([, vs]) => vs.length > 1)
    .map(([k, vs]) => `${k} → serviced on ${vs.map((v) => v.scheduled_date).sort().join(" and ")}`);
}

function tenantBreaks(rows: Array<{ company_id: string; id: string }>): string[] {
  return rows.filter((r) => r.company_id !== TEST_TENANT).map((r) => `${r.id} → company ${r.company_id}`);
}

/** The stops actually serviced, as a comparable multiset — conservation across a move. */
const census = (rows: Visit[]) =>
  rows
    .filter((v) => v.status === "scheduled")
    .map((v) => `${v.property_id}|${v.scheduled_date}`)
    .sort();

// ─────────────────────────────────────────────────────────────────────────────
// A tape of route traffic, with bodies.
//
// NetworkWatcher only drains bodies for failures, which is right for it and
// wrong here: half the evidence in this file is what a SUCCESSFUL dry run
// answered, and how many times one control fired the same RPC.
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
      const fn = res.url().match(/\/(?:rest\/v1\/rpc|functions\/v1)\/([^?/]+)/);
      const rest = res.url().match(/\/rest\/v1\/([^?/]+)/);
      const name = fn ? fn[1] : rest ? rest[1] : null;
      if (!name) return;
      let request: unknown;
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

  /** Every call to one RPC or edge function. */
  of(name: string): TapedCall[] {
    return this.calls.filter((c) => c.name === name);
  }

  /** Writes to a table — a GET on `visits` is the board loading, not a mutation. */
  writes(name: string, method: string): TapedCall[] {
    return this.calls.filter((c) => c.name === name && c.method === method);
  }

  reset(): void {
    this.calls.length = 0;
  }
}

const shown = (c: TapedCall) => `${c.status} ${c.method} ${c.name} — ${c.response.slice(0, 350)}`;

// ─────────────────────────────────────────────────────────────────────────────
// Screen drivers
// ─────────────────────────────────────────────────────────────────────────────

async function pickFromSelect(trigger: Locator, optionName: string | RegExp): Promise<void> {
  await trigger.click();
  const page = trigger.page();
  await page
    .getByRole("option", { name: optionName, exact: typeof optionName === "string" })
    .first()
    .click();
}

/**
 * Route Builder's technician and weekday pickers.
 *
 * They are the first two `role=combobox` nodes on the page, in DOM order. The
 * assertion on each trigger's own text after the pick is what makes that safe:
 * if the order ever changes, this fails loudly instead of quietly driving some
 * other control and reporting a bug that is really a mis-click.
 */
async function openRouteBuilder(page: Page, techName: string, dayName: string): Promise<void> {
  await page.goto("/routes/builder");
  await settle(page);

  const combos = page.getByRole("combobox");
  await expect(combos.first()).toBeVisible({ timeout: 20_000 });

  await pickFromSelect(combos.nth(0), techName);
  await expect(combos.nth(0), "the first combobox is not the technician picker any more").toHaveText(
    new RegExp(escapeRe(techName)),
  );
  await pickFromSelect(combos.nth(1), dayName);
  await expect(combos.nth(1), "the second combobox is not the weekday picker any more").toHaveText(
    new RegExp(dayName),
  );
  await settle(page);
}

/** The "Add Route Assignment" card: filter, location, Start On, Stop After, button. */
const addCard = (page: Page) =>
  page
    .locator("div")
    .filter({ has: page.getByRole("heading", { name: "Add Route Assignment" }) })
    .last();

/** Returns how many matching options the picker offered — 0 is itself a finding. */
async function chooseLocation(page: Page, filter: "Unassigned" | "Assigned", label: string): Promise<number> {
  const card = addCard(page);
  await expect(card).toBeVisible({ timeout: 10_000 });
  const combos = card.getByRole("combobox");
  await pickFromSelect(combos.nth(0), filter);
  await combos.nth(1).click();
  const option = page.getByRole("option", { name: new RegExp(escapeRe(label.slice(0, 14)), "i") }).first();
  const found = await option.count();
  if (found) {
    await option.click();
    await settle(page);
  } else {
    await page.keyboard.press("Escape");
  }
  return found;
}

const dragHandles = (page: Page) => page.getByRole("button", { name: "Drag to reorder" });

/**
 * Drag one stop onto another's position.
 *
 * dnd-kit's PointerSensor has `activationConstraint: { distance: 6 }`, so a
 * single mouse.move never starts a drag — the nudge below is load-bearing, not
 * decoration. The repeated move at the destination lets the sortable strategy
 * settle its layout before the pointer comes up.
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

/** The Day Crews dialog's panel for one weekday, and the crew rows inside it. */
const dayGroup = (dialog: Locator, dayName: string) =>
  dialog.locator("div.rounded-lg.border").filter({ hasText: new RegExp(`^${dayName}`) }).first();

const crewRows = (dialog: Locator, dayName: string) => dayGroup(dialog, dayName).locator("div.divide-y > div");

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

/**
 * Whether beforeEach actually captured a board for THIS test.
 *
 * A describe-level `test.skip(...)` skips the test body and the beforeEach
 * hooks — it does NOT skip afterEach. On the mobile project all fifteen tests
 * here are meant to skip, so `scratch` was never assigned, and teardown's first
 * line — `scratch.restore()` — threw "Cannot read properties of undefined".
 * Playwright reports a test whose hook threw as FAILED, not skipped, so fifteen
 * deliberate skips arrived as fifteen red rows and the reason for them was
 * nowhere in the output. A test that fails for the wrong reason teaches people
 * to ignore red.
 *
 * Set only once the baseline id sets are captured. Sweeping without them would
 * treat every pre-existing fixture row as this test's litter and delete it.
 */
let boardReady = false;

test_.describe("route bug bash — RouteBuilder and RouteDashboard", () => {
  // The Route Builder's stop list with its drag handles, and the dashboard's
  // technician panel, are both inside `hidden md:block` desktop branches. On a
  // phone the owner gets a different, much smaller surface — worth knowing, but
  // not the surface this spec is about.
  test_.skip(
    ({ viewport }) => (viewport?.width ?? 1280) < 768,
    "Route Builder's stop list and the dashboard's tech panel are desktop-only (hidden md:block)",
  );

  test_.beforeEach(async ({ signedIn }) => {
    boardReady = false;
    scratch = new Scratch(signedIn);
    tape = RpcTape.attach(signedIn);
    watcher = NetworkWatcher.attach(signedIn);
    // Order matters: the cast defines the scope, the scope defines the baseline.
    await scratch.resolveCast();
    await scratch.pickFreeWeekdays();
    await scratch.capture();
    boardReady = true;
  });

  test_.afterEach(async () => {
    // See `boardReady`: afterEach runs for a skipped test too, and there is
    // nothing to sweep when setup never ran.
    if (!boardReady) return;
    boardReady = false;
    const problems = await scratch.restore();
    expect(problems, "teardown could not delete its own rows").toEqual([]);
    const left = await scratch.proveRestored();
    expect(left, "teardown did not put the board back to its baseline").toEqual({
      assignments: scratch.baselineAssignmentIds.length,
      visits: scratch.baselineVisitIds.length,
    });
  });

  /** Three stops for the technician, one for the manager, on the chosen weekday. */
  async function seedBoard() {
    const { props, techId, mgrId } = scratch.cast;
    const dates = [ymd(scratch.d1), ymd(scratch.d2)];
    const dow = scratch.boardDow;
    const a1 = await scratch.seedStop({ propertyId: props[0].id, agentId: techId, dayOfWeek: dow, routeOrder: 1, dates });
    const a2 = await scratch.seedStop({ propertyId: props[1].id, agentId: techId, dayOfWeek: dow, routeOrder: 2, dates });
    const a3 = await scratch.seedStop({ propertyId: props[2].id, agentId: techId, dayOfWeek: dow, routeOrder: 3, dates });
    const a4 = await scratch.seedStop({ propertyId: props[3].id, agentId: mgrId, dayOfWeek: dow, routeOrder: 1, dates });

    // The seed must itself be clean, or every finding below is contaminated.
    const live = await scratch.assignments();
    const fut = await scratch.visits();
    expect(tenantBreaks(live), "seeded assignments crossed the tenant fence").toEqual([]);
    expect(tenantBreaks(fut), "seeded visits crossed the tenant fence").toEqual([]);
    expect(duplicateVisits(fut), "the seed itself already contains duplicate visits").toEqual([]);
    expect(rankBreaks(live), "the seed itself has broken route_order").toEqual([]);

    return { a1, a2, a3, a4 };
  }

  /**
   * The technician's board must hold exactly this spec's stops before any
   * position-based gesture. Otherwise a concurrent run's stop is on the list
   * and an index-based drag moves the wrong row.
   */
  async function expectOwnBoardOnly(page: Page, expected = 3) {
    await expect(
      dragHandles(page),
      `the technician's ${scratch.dayName} board does not hold exactly this spec's ${expected} stops — ` +
        `another run has taken a stop on this weekday`,
    ).toHaveCount(expected, { timeout: 20_000 });
  }

  // ───────────────────────────────────────────────────────────────────────────

  test_("adding a stop: the insert the screen sends must be one the database accepts", async ({ signedIn }) => {
    const page = signedIn;
    await seedBoard();
    const { props, techName } = scratch.cast;

    // A weekday the board is NOT on, so the pool is genuinely free there and
    // the unique index cannot be what rejects it.
    await openRouteBuilder(page, techName, scratch.targetDayName);

    // "Assigned", because all four fixture pools are already on the board — an
    // honest consequence of a four-pool tenant, not a contrivance.
    const found = await chooseLocation(page, "Assigned", props[0].label);
    expect(found, `the pool "${props[0].label}" was not offered in the Assigned picker`).toBeGreaterThan(0);

    tape.reset();
    await addCard(page).getByRole("button", { name: /add route assignment/i }).click();
    await settle(page);
    await page.waitForTimeout(3_000);

    const inserts = tape.writes("route_assignments", "POST");
    expect(inserts.length, "the Add button never reached route_assignments").toBeGreaterThan(0);
    expect(
      inserts.filter((i) => i.status >= 400).map(shown),
      `Adding a stop was rejected by the database. The screen sent: ${JSON.stringify(inserts[0].request)}`,
    ).toEqual([]);

    const created = (await scratch.assignments()).filter((a) => a.day_of_week === scratch.targetDow && a.active);
    expect(created.length, "the Add reported success but no assignment exists").toBeGreaterThan(0);

    // An assignment with no visits is a stop that exists on the board and on
    // nobody's actual day.
    expect(
      tape.writes("visits", "POST").filter((c) => c.status >= 400).map(shown),
      "the assignment was created but its visit backfill was rejected — the stop exists with no visits",
    ).toEqual([]);

    const fut = await scratch.visits();
    expect(
      fut.filter((v) => v.route_assignment_id === created[0].id).length,
      "the new stop is on the master route but has no visits at all — an invisible stop",
    ).toBeGreaterThan(0);
    expect(duplicateVisits(fut), "adding a stop produced duplicate visits").toEqual([]);
  });

  test_("adding a stop: a double-click must not issue two inserts", async ({ signedIn }) => {
    const page = signedIn;
    await seedBoard();
    const { props, techName } = scratch.cast;

    await openRouteBuilder(page, techName, scratch.targetDayName);
    const found = await chooseLocation(page, "Assigned", props[0].label);
    expect(found, `the pool "${props[0].label}" was not offered in the Assigned picker`).toBeGreaterThan(0);

    tape.reset();
    const add = addCard(page).getByRole("button", { name: /add route assignment/i });
    await expect(add).toBeEnabled();

    // The owner's finger on a slow link: a second click before the first answer.
    await add.dblclick({ delay: 40 });
    await settle(page);
    await page.waitForTimeout(3_000);

    const inserts = tape.writes("route_assignments", "POST");
    expect(
      inserts.length,
      `one double-click issued ${inserts.length} route_assignments inserts — there is no ` +
        `in-flight guard on this control.\n${inserts.map(shown).join("\n")}`,
    ).toBeLessThanOrEqual(1);

    const fut = await scratch.visits();
    expect(duplicateVisits(fut), "double-clicking Add produced duplicate visits").toEqual([]);
    expect(rankBreaks(await scratch.assignments()), "double-clicking Add broke route_order").toEqual([]);
  });

  test_("drag-reorder writes exactly one RPC and leaves a contiguous 1..n", async ({ signedIn }) => {
    const page = signedIn;
    const { a1, a2, a3 } = await seedBoard();

    await openRouteBuilder(page, scratch.cast.techName, scratch.dayName);
    await expectOwnBoardOnly(page);

    tape.reset();
    await dragStop(page, 2, 0); // last stop to the top
    await settle(page);
    await page.waitForTimeout(1_500);

    const reorders = tape.of("reorder_route_stops");
    expect(reorders.length, `one drag fired ${reorders.length} reorder_route_stops calls`).toBe(1);
    expect(reorders[0].status, `reorder_route_stops answered ${reorders[0].response.slice(0, 300)}`).toBeLessThan(300);

    const live = await scratch.assignments();
    const rank = (id: string) => live.find((a) => a.id === id)?.route_order ?? null;

    // [1,2,3] with the third dragged to the top must become [2,3,1].
    expect(
      { moved: rank(a3.assignmentId), wasFirst: rank(a1.assignmentId), wasSecond: rank(a2.assignmentId) },
      "the saved order does not match the order the screen showed",
    ).toEqual({ moved: 1, wasFirst: 2, wasSecond: 3 });
    expect(rankBreaks(live), "a reorder left duplicate or non-contiguous route_order").toEqual([]);

    // The tech app reads visits.route_order; the dispatcher board reads
    // route_assignments.route_order. They have to agree.
    const fut = await scratch.visits();
    expect(
      fut
        .filter((v) => v.route_assignment_id && v.status === "scheduled")
        .filter((v) => v.route_order !== rank(v.route_assignment_id!))
        .map(
          (v) =>
            `visit ${v.id.slice(0, 8)} ${v.scheduled_date} order ${v.route_order} vs ` +
            `assignment ${rank(v.route_assignment_id!)}`,
        ),
      "after a reorder the tech's stop numbers no longer match the dispatcher's",
    ).toEqual([]);
    expect(duplicateVisits(fut), "a reorder created duplicate visits").toEqual([]);
  });

  test_("a drag out and back leaves the board exactly as it was", async ({ signedIn }) => {
    const page = signedIn;
    const { a1, a2, a3 } = await seedBoard();

    const before = await scratch.assignments();
    const beforeVisits = await scratch.visits();

    await openRouteBuilder(page, scratch.cast.techName, scratch.dayName);
    await expectOwnBoardOnly(page);

    tape.reset();
    await dragStop(page, 2, 0); // [1,2,3] → [3,1,2]
    await settle(page);
    await page.waitForTimeout(1_200);
    await dragStop(page, 0, 2); // [3,1,2] → [1,2,3]
    await settle(page);
    await page.waitForTimeout(1_500);

    expect(tape.of("reorder_route_stops").length, "two drags should be two RPCs").toBe(2);

    const after = await scratch.assignments();
    const rankIn = (rows: Assignment[], id: string) => rows.find((a) => a.id === id)?.route_order ?? null;
    for (const id of [a1.assignmentId, a2.assignmentId, a3.assignmentId]) {
      expect(
        rankIn(after, id),
        `stop ${id.slice(0, 8)} did not return to its original position after a there-and-back drag`,
      ).toBe(rankIn(before, id));
    }

    const afterVisits = await scratch.visits();
    expect(census(afterVisits), "a there-and-back drag lost or duplicated a stop").toEqual(census(beforeVisits));
    expect(duplicateVisits(afterVisits), "a there-and-back drag produced duplicates").toEqual([]);
    expect(rankBreaks(after), "a there-and-back drag left broken route_order").toEqual([]);
  });

  test_("two drags before the first answer land the order the screen ended on", async ({ signedIn }) => {
    const page = signedIn;
    const { a1, a2, a3 } = await seedBoard();

    await openRouteBuilder(page, scratch.cast.techName, scratch.dayName);
    await expectOwnBoardOnly(page);

    tape.reset();
    // No settle between them: the second RPC goes out while the first is still
    // in flight. Only the next-week (edge function) path is serialized by
    // applyChainRef; this one has no in-flight guard and no chain.
    await dragStop(page, 2, 0); // [1,2,3] → [3,1,2]
    await dragStop(page, 2, 1); // [3,1,2] → [3,2,1]
    await settle(page);
    await page.waitForTimeout(3_000);

    const calls = tape.of("reorder_route_stops");
    expect(calls.length, "expected two reorder RPCs").toBe(2);
    expect(calls.filter((c) => c.status >= 400).map(shown), "a rapid second drag was rejected").toEqual([]);

    const live = await scratch.assignments();
    const rank = (id: string) => live.find((a) => a.id === id)?.route_order ?? null;
    expect(
      { third: rank(a3.assignmentId), second: rank(a2.assignmentId), first: rank(a1.assignmentId) },
      `two rapid drags did not persist the final on-screen order. The payloads were:\n` +
        calls.map((c) => JSON.stringify(c.request)).join("\n"),
    ).toEqual({ third: 1, second: 2, first: 3 });
    expect(rankBreaks(live), "two rapid drags left broken route_order").toEqual([]);
  });

  test_("removing a stop and putting it back: the pool must come back", async ({ signedIn }) => {
    const page = signedIn;
    const { a1 } = await seedBoard();
    const { props, techName } = scratch.cast;

    await openRouteBuilder(page, techName, scratch.dayName);
    await expectOwnBoardOnly(page);

    tape.reset();
    await page.locator('button[title="Remove"]').first().click();
    await settle(page);
    await page.waitForTimeout(2_000);

    // The removal itself has to be complete: assignment closed AND its future
    // visits gone. A half-applied removal is a stop the tech keeps seeing.
    const afterRemove = await scratch.assignments();
    expect(
      afterRemove.find((a) => a.id === a1.assignmentId)?.active,
      "the stop was 'removed' on screen but its assignment is still active",
    ).toBe(false);

    const futAfterRemove = await scratch.visits();
    expect(
      futAfterRemove.filter((v) => v.route_assignment_id === a1.assignmentId).map((v) => v.scheduled_date),
      "the assignment was closed but its future visits survived — the tech still sees a removed stop",
    ).toEqual([]);
    expect(orphanVisits(futAfterRemove, afterRemove), "removing a stop left orphaned visits").toEqual([]);

    // Now the reversal an owner actually does: put it back.
    await page.reload();
    await settle(page);
    await openRouteBuilder(page, techName, scratch.dayName);

    const found = await chooseLocation(page, "Unassigned", props[0].label);
    expect(
      found,
      `the pool just removed from the route is not offered in the "Unassigned" picker, so it ` +
        `cannot be put back from this screen at all`,
    ).toBeGreaterThan(0);

    tape.reset();
    await addCard(page).getByRole("button", { name: /add route assignment/i }).click();
    await settle(page);
    await page.waitForTimeout(3_000);

    expect(
      tape.writes("route_assignments", "POST").filter((i) => i.status >= 400).map(shown),
      "putting back a stop that was just removed was rejected — the removal is one-way",
    ).toEqual([]);

    const back = (await scratch.assignments()).filter(
      (a) => a.property_id === props[0].id && a.day_of_week === scratch.boardDow && a.active,
    );
    expect(back.length, "the pool did not come back as exactly one active stop").toBe(1);

    const fut = await scratch.visits();
    expect(
      fut.filter((v) => v.property_id === props[0].id && v.status === "scheduled").length,
      "the pool is back on the master route but has no visits — an invisible stop",
    ).toBeGreaterThan(0);
    expect(duplicateVisits(fut), "remove-then-re-add produced duplicate visits").toEqual([]);
  });

  test_("reassigning a stop to another tech and back conserves the board", async ({ signedIn }) => {
    const page = signedIn;
    const { a1 } = await seedBoard();
    const { props, techName, mgrName, mgrId } = scratch.cast;

    const censusBefore = census(await scratch.visits());

    await openRouteBuilder(page, techName, scratch.dayName);
    await expectOwnBoardOnly(page);

    tape.reset();
    await page.locator('button[title="Reassign"]').first().click();
    await page.getByRole("menuitem", { name: mgrName }).first().click();
    await settle(page);
    await page.waitForTimeout(2_000);

    const out = tape.of("reassign_route_stops");
    expect(out.length, `one reassign fired ${out.length} RPCs`).toBe(1);
    expect(out[0].status, `reassign_route_stops answered ${out[0].response.slice(0, 300)}`).toBeLessThan(300);

    const mid = await scratch.assignments();
    expect(
      mid.find((a) => a.id === a1.assignmentId)?.agent_id,
      "the stop was reassigned on screen but the assignment kept its old tech",
    ).toBe(mgrId);

    const midVisits = await scratch.visits();
    expect(techDrift(midVisits, mid), "the visits still name the old tech after the reassign").toEqual([]);
    expect(duplicateVisits(midVisits), "reassigning a stop produced duplicate visits").toEqual([]);
    expect(
      rankBreaks(mid),
      `Reassigning one stop left broken route_order. reassign_route_stops appends the moved stop ` +
        `onto coalesce(max(route_order),0) of the destination but never closes the hole it leaves ` +
        `in the source day, so the source is no longer 1..n and the two screens number the day ` +
        `differently from then on.`,
    ).toEqual([]);

    // …and back again.
    await page.reload();
    await settle(page);
    await openRouteBuilder(page, mgrName, scratch.dayName);
    await expect(page.locator('button[title="Reassign"]').first()).toBeVisible({ timeout: 20_000 });

    const movedRow = page
      .locator("div")
      .filter({ hasText: new RegExp(escapeRe(props[0].label.slice(0, 14)), "i") })
      .locator('button[title="Reassign"]')
      .last();
    await movedRow.click();
    await page.getByRole("menuitem", { name: techName }).first().click();
    await settle(page);
    await page.waitForTimeout(2_000);

    const after = await scratch.assignments();
    const afterVisits = await scratch.visits();
    expect(census(afterVisits), "a there-and-back reassign lost or duplicated a stop").toEqual(censusBefore);
    expect(duplicateVisits(afterVisits), "a there-and-back reassign produced duplicates").toEqual([]);
    expect(orphanVisits(afterVisits, after), "a there-and-back reassign orphaned visits").toEqual([]);
    expect(rankBreaks(after), "a there-and-back reassign left broken route_order").toEqual([]);
  });

  test_("moving a whole day, one time only, and moving it back", async ({ signedIn }) => {
    test_.setTimeout(120_000);
    const page = signedIn;
    await seedBoard();
    const { techName } = scratch.cast;

    const censusBefore = census(await scratch.visits());
    await openRouteBuilder(page, techName, scratch.dayName);

    const openMoveDialog = async (from: string, to: string) => {
      await page.getByRole("button", { name: /move day/i }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      const c = dialog.getByRole("combobox");
      await pickFromSelect(c.nth(0), techName); // Technician
      await pickFromSelect(c.nth(1), from); // From day
      await pickFromSelect(c.nth(2), to); // To day
      await pickFromSelect(c.nth(4), /One time only/); // Type of change
      await settle(page);
      await page.waitForTimeout(2_000);
      return dialog;
    };

    tape.reset();
    const dialog = await openMoveDialog(scratch.dayName, scratch.targetDayName);

    // Dry run first: the dialog previews with _dry_run => true before the
    // button commits anything. A preview that disagrees with the real run is
    // itself a finding, so both are captured.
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
    await page.waitForTimeout(3_000);

    const real = tape.of("move_route_day").filter((c) => (c.request as any)?._dry_run === false);
    expect(real.length, "the Move button never issued a real move").toBe(1);
    expect(
      real[0].status,
      `the real move failed after a clean dry run — preview and run disagree: ` +
        `${real[0].response.slice(0, 400)}`,
    ).toBeLessThan(300);

    const midAssignments = await scratch.assignments();
    const midVisits = await scratch.visits();

    // Soft from here on. The reversal is the other half of the owner's report
    // ("back and forth"), and a hard failure now would end the test before it
    // ever ran one.
    // Weekday drift is NOT asserted here, and that is deliberate.
    //
    // A one-time move is supposed to leave the standing schedule alone — the
    // assignment still says Friday because the pool is still a Friday pool; only
    // this one occurrence has been displaced. Asserting that the visit's weekday
    // matches its assignment would be asserting the opposite of what "one time
    // only" means, and would push someone into "fixing" it by mutating
    // day_of_week, which is the permanent move.
    //
    // What actually has to hold is below: the vacated slot must not be refilled,
    // and the pool must not end up serviced twice in one week. That is the
    // owner's real complaint, and it is what move_route_day's parked-marker
    // model exists to prevent.
    expect.soft(duplicateVisits(midVisits), "the move itself produced duplicate visits").toEqual([]);

    // The move vacated (assignment, original date). Now run the refill the
    // 04:15 cron runs — which is also what the Schedule page runs whenever
    // anyone opens it. If the vacated slot looks unfilled, the stop comes back
    // and the pool is on the board twice.
    const created = await scratch.runCronRefill(scratch.d1);
    const refilled = await scratch.visits();
    expect
      .soft(
        weeklyDoubleService(refilled),
        `THE DUPLICATE, reproduced rather than predicted. A one-time move to ` +
          `${scratch.targetDayName} was followed by the ordinary refill ` +
          `(materialize_my_route_visits — the same cadence code the 04:15 cron runs, and what the ` +
          `Schedule page calls on every open). It created ${created} visit(s), because it dedups ` +
          `only on (company_id, route_assignment_id, scheduled_date) and the move left ` +
          `${ymd(scratch.d1)} empty for those assignments. Every pool the dispatcher moved is now ` +
          `serviced TWICE in the same week — once where it was moved to, and once back where it ` +
          `started. No same-date index can see this: the two visits are two days apart.`,
      )
      .toEqual([]);
    expect.soft(duplicateVisits(refilled), "the refill also produced a same-date duplicate").toEqual([]);

    // …and back.
    await page.reload();
    await settle(page);
    await openRouteBuilder(page, techName, scratch.dayName);
    tape.reset();
    const d2 = await openMoveDialog(scratch.targetDayName, scratch.dayName);
    await d2.getByRole("button", { name: /move route/i }).click();
    await settle(page);
    await page.waitForTimeout(3_000);

    const afterVisits = await scratch.visits();
    expect(
      weeklyDoubleService(afterVisits),
      `Moving a day out and then moving it back DID NOT UNDO IT. move_route_day's conflict guard ` +
        `is "not exists (a visit for this agent and pool on the target date)", and the refill has ` +
        `already put a visit back on ${scratch.dayName} — so the return move sees a conflict, skips ` +
        `those stops, and the copies on ${scratch.targetDayName} simply stay. Each pool is now ` +
        `permanently on two days. This is the owner's "moving routes, back and forth, duplicates", ` +
        `end to end, with no cron wait and no race involved.`,
    ).toEqual([]);
    expect(
      census(afterVisits),
      "moving a day out and back did not restore the same stops on the same dates",
    ).toEqual(censusBefore);
    expect(duplicateVisits(afterVisits), "moving a day out and back produced same-date duplicates").toEqual([]);
    expect(
      dowDrift(afterVisits, await scratch.assignments()),
      "moving a day out and back left weekday drift",
    ).toEqual([]);
  });

  test_("clearing a day's tech and handing it to another one keeps the stops", async ({ signedIn }) => {
    test_.setTimeout(120_000);
    const page = signedIn;
    await seedBoard();
    const { techName, mgrName, mgrId } = scratch.cast;

    const censusBefore = census(await scratch.visits());
    await openRouteBuilder(page, techName, scratch.dayName);

    tape.reset();
    await page.getByRole("button", { name: /day crews/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    const rows = crewRows(dialog, scratch.dayName);
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });

    await rows.filter({ hasText: techName }).first().getByRole("button", { name: /clear tech/i }).click();
    await settle(page);
    await page.waitForTimeout(3_000);

    const unassign = tape.of("unassign_route_day");
    expect(unassign.length, "Clear tech did not call unassign_route_day").toBe(1);
    expect(unassign[0].status, `unassign_route_day failed: ${unassign[0].response.slice(0, 300)}`).toBeLessThan(300);

    // Snapshot the damage now, before the second half of the flow papers over it.
    const afterClear = await scratch.assignments();
    const visitsAfterClear = await scratch.visits();
    const strandedNow = afterClear
      .filter((a) => a.active && a.agent_id === null && a.day_of_week === scratch.boardDow)
      .filter((a) => !visitsAfterClear.some((v) => v.route_assignment_id === a.id && v.status === "scheduled"))
      .map((a) => `assignment ${a.id.slice(0, 8)} pool ${a.property_id.slice(0, 8)}`);

    // Now hand the day to somebody, which is what the dialog is for.
    const looseRow = rows.filter({ hasText: /Unassigned stops/i }).first();
    await pickFromSelect(looseRow.getByRole("combobox").first(), mgrName);
    await looseRow.getByRole("button", { name: /^assign$/i }).click();
    await settle(page);
    await page.waitForTimeout(3_000);

    const assign = tape.of("assign_route_day_tech");
    expect(assign.length, "Assign did not call assign_route_day_tech").toBe(1);
    expect(assign[0].status, `assign_route_day_tech failed: ${assign[0].response.slice(0, 300)}`).toBeLessThan(300);

    const after = await scratch.assignments();
    const afterVisits = await scratch.visits();

    // The dialog's whole promise is "stops belong to the day". They must still
    // be there, on the same dates, now belonging to the new technician.
    // How long the hole lasts: run the refill the cron runs and see what comes
    // back. That turns "lost" into a precise claim about the size of the gap.
    const recreated = await scratch.runCronRefill(scratch.d1);

    expect
      .soft(
        census(afterVisits),
        `Clearing a day's technician and handing the day to another one LOST EVERY STOP on it.\n` +
          `Assignments with no visit left the moment the clear landed:\n` +
          `  ${strandedNow.join("\n  ") || "(none)"}\n` +
          `unassign_route_day DELETEs future visits; assign_route_day_tech only flips agent_id and ` +
          `creates none. The toast reads "N stops stayed on ${scratch.dayName} with no tech" — true ` +
          `of the assignments, false of the visits. Running the nightly refill afterwards recreated ` +
          `${recreated} visit(s), so the crew's day is blank on every screen and every phone until ` +
          `04:15 the next morning.`,
      )
      .toEqual(censusBefore);

    expect.soft(techDrift(afterVisits, after), "the visits still name the cleared technician").toEqual([]);
    expect
      .soft(rankBreaks(after), "handing a day to one tech merged crews and collided their route_order")
      .toEqual([]);
    expect
      .soft(
        after.filter((a) => a.day_of_week === scratch.boardDow && a.active && a.agent_id === mgrId).length,
        `assign_route_day_tech matches on "agent_id is null and day_of_week = _day" with no id list, ` +
          `so it can sweep up stops that were never part of the crew being handed over`,
      )
      .toBeLessThanOrEqual(4);
  });

  test_("swapping which tech works a day, and swapping back", async ({ signedIn }) => {
    test_.setTimeout(120_000);
    const page = signedIn;
    await seedBoard();
    const { techName, mgrName } = scratch.cast;

    const ownersOf = (rows: Assignment[]) =>
      Object.fromEntries(rows.map((a) => [a.id, a.agent_id])) as Record<string, string | null>;
    const before = ownersOf(await scratch.assignments());

    const doSwap = async () => {
      await page.getByRole("button", { name: /day crews/i }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await pickFromSelect(
        dialog.getByRole("combobox").nth(0),
        new RegExp(`${scratch.dayName} — ${escapeRe(techName)}`),
      );
      await pickFromSelect(
        dialog.getByRole("combobox").nth(1),
        new RegExp(`${scratch.dayName} — ${escapeRe(mgrName)}`),
      );
      await dialog.getByRole("button", { name: /^swap$/i }).click();
      await settle(page);
      await page.waitForTimeout(3_000);
    };

    await openRouteBuilder(page, techName, scratch.dayName);
    tape.reset();
    await doSwap();

    const swaps = tape.of("swap_route_day_techs");
    expect(swaps.length, "Swap did not call swap_route_day_techs").toBe(1);
    expect(swaps[0].status, `swap_route_day_techs failed: ${swaps[0].response.slice(0, 300)}`).toBeLessThan(300);

    const mid = await scratch.assignments();
    const midVisits = await scratch.visits();
    expect(
      techDrift(midVisits, mid),
      "after swapping the day's technicians the visits still name the old one — the dispatcher " +
        "board and the tech's phone disagree",
    ).toEqual([]);
    expect(rankBreaks(mid), "swapping day techs collided route_order").toEqual([]);
    expect(duplicateVisits(midVisits), "swapping day techs produced duplicate visits").toEqual([]);

    // Swap back: the same two crews, reversed.
    await page.reload();
    await settle(page);
    await openRouteBuilder(page, techName, scratch.dayName);
    await doSwap();

    const after = await scratch.assignments();
    expect(ownersOf(after), "swapping two day-crews and swapping back did not restore the original owners").toEqual(
      before,
    );
    const afterVisits = await scratch.visits();
    expect(techDrift(afterVisits, after), "swap-and-swap-back left visits on the wrong technician").toEqual([]);
    expect(duplicateVisits(afterVisits), "swap-and-swap-back produced duplicates").toEqual([]);
  });

  /**
   * A technician who works two weekdays is two crews and one person.
   *
   * The dialog's swap guard compared the crew KEY, `${day}:${agent}`, which
   * differs for the same tech on two different days. So "Ana Thursday ⇄ Ana
   * Friday" passed the guard, reached swap_route_day_techs, and came back as a
   * raised exception — an error message offered as a menu choice.
   */
  test_("the swap picker never offers a technician against himself", async ({ signedIn }) => {
    const page = signedIn;
    const { props, techId, techName } = scratch.cast;

    await scratch.seedStop({
      propertyId: props[0].id, agentId: techId, dayOfWeek: scratch.boardDow,
      routeOrder: 1, dates: [ymd(scratch.d1)],
    });
    // Second crew, other weekday. No visits: this test is about what the
    // picker offers, and a second date would only add contention surface.
    await scratch.seedStop({
      propertyId: props[1].id, agentId: techId, dayOfWeek: scratch.targetDow,
      routeOrder: 1, dates: [],
    });

    await openRouteBuilder(page, techName, scratch.dayName);
    await page.getByRole("button", { name: /day crews/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    const combos = dialog.getByRole("combobox");
    await pickFromSelect(combos.nth(0), new RegExp(`${scratch.dayName} — ${escapeRe(techName)}`));

    await combos.nth(1).click();
    const offered = await page.getByRole("option").allInnerTexts();
    await page.keyboard.press("Escape");

    expect(
      offered.filter((o) => o.includes(techName)),
      `The swap picker offered ${techName} as the other side of a swap with himself. ` +
        `swap_route_day_techs refuses that outright ("Pick two different technicians…"), so ` +
        `every one of these choices is an error message wearing a menu item's clothes.`,
    ).toEqual([]);

    await expect(
      dialog.getByRole("button", { name: /^swap$/i }),
      "with no valid second side chosen, Swap must stay disabled",
    ).toBeDisabled();
  });

  test_("dashboard: handing a whole day to another tech", async ({ signedIn }) => {
    const page = signedIn;
    await seedBoard();
    const { techName, mgrName, mgrId } = scratch.cast;

    await page.goto("/routes/dashboard");
    await settle(page);
    await pickDashboardDate(page, scratch.d1);

    const techCard = page.getByRole("button").filter({ hasText: new RegExp(escapeRe(techName)) }).first();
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
    await page.waitForTimeout(3_000);

    const patches = tape.writes("visits", "PATCH");
    expect(patches.length, "Reassign all stops never reached the visits table").toBeGreaterThan(0);
    expect(
      patches.filter((p) => p.status >= 400).map(shown),
      "Reassign all stops was rejected by the database — the control cannot work at all",
    ).toEqual([]);

    const onDate = (await scratch.visits()).filter(
      (v) => v.scheduled_date === ymd(scratch.d1) && v.status === "scheduled",
    );
    expect(
      onDate.filter((v) => v.agent_id !== mgrId).map((v) => `${v.id.slice(0, 8)} still on ${v.agent_id?.slice(0, 8)}`),
      `stops kept their old technician after "Reassign all stops" reported success`,
    ).toEqual([]);
    expect(duplicateVisits(await scratch.visits()), "reassigning a whole day produced duplicates").toEqual([]);
  });

  test_("dashboard: moving a stop onto a date the pool is already booked", async ({ signedIn }) => {
    const page = signedIn;
    await seedBoard();
    const { props, techId } = scratch.cast;

    // A one-off visit for a pool that is ALSO on the recurring route: exactly
    // what Schedule → Add Visit writes — visit_type 'recurring', no
    // route_assignment_id. Seeded directly because the in-app paths that create
    // one are themselves under test elsewhere in this file.
    const looseDay = plusDays(scratch.d1, 1);
    const looseId = await scratch.seedLooseVisit(props[0].id, techId, ymd(looseDay));

    await page.goto("/routes/dashboard");
    await settle(page);
    await pickDashboardDate(page, looseDay);

    await page.getByRole("button", { name: /^select$/i }).filter({ visible: true }).first().click();
    const boxes = page.getByRole("checkbox", { name: "Select stop" }).filter({ visible: true });
    await expect(boxes.first()).toBeVisible({ timeout: 15_000 });
    await boxes.first().check();

    tape.reset();
    await page.getByRole("button", { name: /^move$/i }).filter({ visible: true }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.locator("#bulk-move-date").fill(ymd(scratch.d1));
    await settle(page);
    await page.waitForTimeout(1_500);

    // The dialog runs its own conflict pre-check and tells the user what will
    // happen. Whatever it promises has to be true.
    const warned = (await dialog.getByText(/already (has|have) a visit/i).count()) > 0;

    await dialog.getByRole("button", { name: /move stops/i }).click();
    await settle(page);
    await page.waitForTimeout(3_000);

    const fut = await scratch.visits();
    const moved = fut.find((v) => v.id === looseId);
    expect(
      duplicateVisits(fut),
      `Moving a one-off stop onto a date the pool is already booked created a same-pool/same-date ` +
        `pair. The dialog ${warned ? "DID warn that the move would be rejected" : "gave no warning"} ` +
        `and the move landed anyway: visits_assignment_date_uk is keyed on ` +
        `(company_id, route_assignment_id, scheduled_date) and this visit has route_assignment_id ` +
        `NULL, so no index can see the collision. The moved visit is now on ${moved?.scheduled_date}.`,
    ).toEqual([]);
  });

  test_("navigating away mid-removal must not strand the visits", async ({ signedIn }) => {
    const page = signedIn;
    const { a1 } = await seedBoard();

    await openRouteBuilder(page, scratch.cast.techName, scratch.dayName);
    await expectOwnBoardOnly(page);

    // Remove closes the assignment with a PATCH and then deletes its future
    // visits with a second, separate request — no transaction between them.
    // Leaving the page in between is an ordinary thing for a dispatcher to do.
    tape.reset();
    await page.locator('button[title="Remove"]').first().click();
    await page.goto("/routes/dashboard");
    await settle(page);
    await page.waitForTimeout(3_000);

    const live = await scratch.assignments();
    const fut = await scratch.visits();
    const closed = live.find((a) => a.id === a1.assignmentId);

    if (closed?.active === true) {
      // Neither half landed. That is consistent, and not a bug.
      expect(
        fut.filter((v) => v.route_assignment_id === a1.assignmentId).length,
        "the assignment is still active but its visits were deleted — a half-applied removal",
      ).toBeGreaterThan(0);
      return;
    }

    expect(
      orphanVisits(fut, live),
      `Navigating away between the two halves of a stop removal left future visits pointing at a ` +
        `closed assignment. The dispatcher board shows the stop gone; the tech's phone still has ` +
        `it, and no cleanup path in the app looks for visits on a dead assignment.`,
    ).toEqual([]);
  });

  test_("next week: a gesture that reports success must actually change something", async ({ signedIn }) => {
    test_.setTimeout(120_000);
    const page = signedIn;
    await seedBoard();

    await openRouteBuilder(page, scratch.cast.techName, scratch.dayName);
    await page.getByRole("button", { name: /^next week$/i }).first().click();
    await settle(page);
    await expect(dragHandles(page).first()).toBeVisible({ timeout: 20_000 });

    const beforeOnD2 = (await scratch.visits()).filter(
      (v) => v.scheduled_date === ymd(scratch.d2) && v.status === "scheduled",
    ).length;
    expect(beforeOnD2, `no visits on ${ymd(scratch.d2)} to plan against`).toBeGreaterThan(0);

    tape.reset();
    await page.locator('button[title="Remove"]').first().click();
    await settle(page);
    await page.waitForTimeout(6_000);

    const applied = tape.of("apply-route-changes");
    expect(applied.length, "removing a next-week stop never called apply-route-changes").toBeGreaterThan(0);
    expect(
      applied.filter((c) => c.status >= 400).map(shown),
      `Every next-week route edit goes through the apply-route-changes edge function, and it ` +
        `answered an error. The screen had already toasted "Removed from next week's route" before ` +
        `awaiting it, so the stop looks moved and is not.`,
    ).toEqual([]);

    const afterVisits = await scratch.visits();
    expect(
      afterVisits.filter((v) => v.scheduled_date === ymd(scratch.d2) && v.status === "scheduled").length,
      `the screen said the stop was removed from next week, but ${ymd(scratch.d2)} still has the ` +
        `same number of visits`,
    ).toBeLessThan(beforeOnD2);

    const live = await scratch.assignments();
    expect(duplicateVisits(afterVisits), "a next-week edit produced duplicate visits").toEqual([]);
    expect(orphanVisits(afterVisits, live), "a next-week edit orphaned visits").toEqual([]);
    expect(
      live.filter((a) => a.active && a.end_date !== null && a.end_date < ymd(TODAY)).map((a) => a.id),
      "apply-route-changes closed an assignment with end_date but left it active — it still holds " +
        "the unique-index slot and blocks any replacement",
    ).toEqual([]);
  });

  test_("the route screens open without a server error or a schema mismatch", async ({ signedIn }) => {
    const page = signedIn;
    await seedBoard();
    await openRouteBuilder(page, scratch.cast.techName, scratch.dayName);
    await page.goto("/routes/dashboard");
    await settle(page);
    await pickDashboardDate(page, scratch.d1);

    expect(tenantBreaks(await scratch.assignments()), "an assignment carries the wrong company_id").toEqual([]);
    expect(tenantBreaks(await scratch.visits()), "a visit carries the wrong company_id").toEqual([]);

    expect(
      watcher.serverErrors().map((c) => `${c.status} ${c.method} ${c.resource}`),
      "the route screens returned 5xx while merely being opened",
    ).toEqual([]);
    expect(watcher.schemaFailures(), "the route screens ask the database for something it does not have").toEqual([]);
  });
});
