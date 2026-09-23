import { statSync } from "node:fs";
import type {
  Browser,
  Locator,
  Page,
  Request,
  Response as PwResponse,
  Route,
  TestInfo,
  ViewportSize,
} from "@playwright/test";
import { test, expect, getCreds, hasCreds, login, type TestRole } from "./fixtures/auth";
import { settle } from "./fixtures/network";
import { projectUrl, restSelect, restWrite } from "./fixtures/api";

/**
 * Jobs, as the field and the dispatch board use them: Schedule Visit, the
 * job's visit list, the technician's route stops and route reorder, the job
 * clock (including a job trashed while a tab is still open on it), a note that
 * fails to save, the job photo gallery and lightbox, the Schedule calendar, and
 * the phone job bars.
 *
 * HOW THESE TESTS ARE WRITTEN
 *
 * - Every record is created by the test that uses it and carries a tag of the
 *   form E2E-JF-<project>-<run>-<n>. Route and calendar assertions only ever
 *   look at tagged stops, because other clusters' records render on the same
 *   screens. Nothing asserts a tenant-wide count.
 * - Every record is registered for removal the instant it exists (`dispose*`),
 *   and the file-level afterEach drains that list child-first whether the test
 *   passed or not. Storage objects written by uploads go with their rows.
 * - Every test asserts the CORRECT behaviour. A test marked `test.fail(...)`
 *   fails today because of a known bug listed in
 *   docs/e2e-known-bugs-2026-09-16.md (the marker names the claim ids). When
 *   the bug is fixed, Playwright reports that test as "expected to fail, but
 *   passed"; take the marker off then. The defect checks inside those tests are
 *   `expect.soft`, so one bug does not hide the next check in the same journey.
 * - Not asserted, on purpose: the role fence keeps jobs UPDATE open to every
 *   staff role (20260827120000_role_fence_in_the_database.sql, FIELD WORK), so a
 *   technician's REST write to jobs.status is not treated as a defect; and a
 *   job in the trash still takes notes and photos, which its banner does not
 *   promise to refuse.
 * - Nothing here sends mail or SMS or reaches Stripe. Every page's context
 *   aborts **\/functions/v1/** (`fenceFunctions`), and afterEach fails the test
 *   if a messaging or money function was even attempted.
 * - Reorder drags never write route_order to records this file did not create:
 *   a drag's PATCHes for this test's own stops reach the database, and every
 *   other one is answered in the browser (`interceptRouteOrderPatches`).
 *
 * HAZARDS
 *
 * This file owns the technician's route for TODAY and the technician's time
 * clock. Do not run it alongside e2e/jobs.spec.ts "technician time clock" or
 * e2e/routes-bugbash.spec.ts: job_time_entries allows one open row per tech.
 */

/* ══════════════════════════════════════════════════════════════════════════
 * Plumbing
 * ══════════════════════════════════════════════════════════════════════════ */

const RUN = Date.now().toString(36);
let tagSeq = 0;

/** E2E-JF-<project>-<run>-<n>: unique per test, recognisable in the tenant. */
function tagFor(testInfo: TestInfo): string {
  tagSeq += 1;
  return `E2E-JF-${testInfo.project.name}-${RUN}-${tagSeq}`;
}

/** Tailwind's `md` is 768px; Pixel 7 is 412px wide. */
const isPhoneViewport = (viewport: ViewportSize | null | undefined): boolean =>
  (viewport?.width ?? 1280) < 768;
const isPhone = (page: Page): boolean => isPhoneViewport(page.viewportSize());

/**
 * Only what is on screen. The job page mounts desktop and phone trees at every
 * viewport, so an unfiltered `.first()` can assert against hidden markup.
 */
const vis = (locator: Locator): Locator => locator.filter({ visible: true });

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Local calendar date, the way MyRoutes, Schedule and the dialog compute "today". */
function localDate(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const isGet = (r: PwResponse): boolean => r.request().method() === "GET";

async function yOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("element has no box on screen");
  return box.y;
}

/* ── Row shapes ───────────────────────────────────────────────────────────── */

interface Profile {
  id: string;
  user_id: string;
  full_name: string | null;
  company_id: string | null;
}

interface CustomerRow {
  id: string;
  name: string;
}

interface PropertyRow {
  id: string;
  line1: string | null;
  nickname: string | null;
}

interface JobRow {
  id: string;
  title: string;
  status: string;
  scheduled_date: string | null;
  deleted_at: string | null;
  route_order: number | null;
}

interface VisitRow {
  id: string;
  job_id: string | null;
  property_id: string;
  agent_id: string | null;
  scheduled_date: string;
  scheduled_time: string | null;
  visit_type: string;
  status: string;
  title: string | null;
}

interface WorkOrderRow {
  id: string;
  title: string;
  status: string;
  route_order: number | null;
}

interface TimeEntryRow {
  id: string;
  job_id: string;
  agent_id: string;
  started_at: string;
  ended_at: string | null;
  duration_minutes: number | null;
}

interface PhotoRow {
  id: string;
  job_id: string | null;
  property_id: string | null;
  media_type: string;
  storage_path: string;
  taken_by: string | null;
}

interface PhotoState {
  id: string;
  category: string | null;
  caption: string | null;
  deleted_at: string | null;
}

const JOB_COLS = "id,title,status,scheduled_date,deleted_at,route_order";
const VISIT_COLS = "id,job_id,property_id,agent_id,scheduled_date,scheduled_time,visit_type,status,title";
const ENTRY_COLS = "id,job_id,agent_id,started_at,ended_at,duration_minutes";

/* ── Sessions ─────────────────────────────────────────────────────────────── */

/** A seeded account's profile, read through whichever session is passed. */
async function profileOf(page: Page, role: TestRole): Promise<Profile> {
  const rows = (await restSelect(
    page,
    `profiles?select=id,user_id,full_name,company_id&email=eq.${encodeURIComponent(getCreds(role).email)}`,
  )) as Profile[];
  expect(rows[0], `the ${role} account has no profile in this tenant`).toBeTruthy();
  return rows[0];
}

/** jobs.assigned_agent_id and visits.agent_id hold user_id; job_time_entries holds profiles.id. */
const idsOf = (p: Profile): string[] => [p.id, p.user_id];

/** A throwaway signed-in context for one role (used only when no owner page is at hand). */
async function withRole<T>(browser: Browser, role: TestRole, fn: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await login(page, getCreds(role));
    return await fn(page);
  } finally {
    await context.close();
  }
}

/** The app's own access token, as it stored it. */
async function tokenOf(page: Page): Promise<string> {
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

/* ── Storage (uploads are removed with their rows) ────────────────────────── */

let anonKey: string | null = null;

/** Remember the anon key off a request the app itself makes. Never printed. */
function noteApiKey(page: Page): void {
  page.on("request", (r: Request) => {
    if (anonKey) return;
    const key = r.headers()["apikey"];
    if (key && /\/(rest|storage|auth)\/v1\//.test(r.url())) anonKey = key;
  });
}

async function storageFetch(
  page: Page,
  method: "GET" | "POST" | "DELETE",
  path: string,
  data?: unknown,
): Promise<{ status: number; json: unknown }> {
  const base = await projectUrl(page);
  if (!anonKey) {
    const seen = page.waitForRequest((r) => !!r.headers()["apikey"], { timeout: 20_000 });
    await page.goto("/customers");
    anonKey = (await seen).headers()["apikey"];
  }
  const token = await tokenOf(page);
  const res = await page.request.fetch(`${base}/storage/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: anonKey ?? "",
      ...(data === undefined ? {} : { "Content-Type": "application/json" }),
    },
    data: data === undefined ? undefined : (data as Record<string, unknown>),
    failOnStatusCode: false,
    timeout: 30_000,
  });
  let json: unknown = null;
  if (method !== "GET") {
    try {
      json = await res.json();
    } catch {
      json = null;
    }
  }
  return { status: res.status(), json };
}

const UUID_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[a-z0-9]+$/i;

/** Object names directly under one folder of the location-photos bucket. */
async function storageList(page: Page, prefix: string): Promise<string[]> {
  const res = await storageFetch(page, "POST", "object/list/location-photos", {
    prefix,
    limit: 200,
    offset: 0,
  });
  if (res.status >= 300 || !Array.isArray(res.json)) return [];
  return (res.json as Array<{ name?: string }>)
    .map((o) => o.name ?? "")
    .filter((name) => UUID_FILE.test(name));
}

/* ══════════════════════════════════════════════════════════════════════════
 * Cleanup — registered the instant a row exists, drained child-first
 * ══════════════════════════════════════════════════════════════════════════ */

interface Disposer {
  label: string;
  run: (owner: Page) => Promise<void>;
}

let disposers: Disposer[] = [];
/** The owner page the test already holds, so cleanup needs no extra login. */
let cleanupPage: Page | null = null;

/** The test's owner page drains cleanup, and its requests yield the anon key storage needs. */
function adoptCleanupPage(page: Page): void {
  cleanupPage = page;
  noteApiKey(page);
}

function dispose(label: string, run: Disposer["run"]): void {
  disposers.push({ label, run });
}

function disposeRest(path: string): void {
  dispose(`DELETE ${path}`, async (owner) => {
    const res = await restWrite(owner, "DELETE", path);
    if (res.status >= 300) throw new Error(`${res.status} ${res.text.slice(0, 200)}`);
  });
}

let ownerCompany: string | null = null;
async function ownerCompanyId(owner: Page): Promise<string> {
  if (ownerCompany) return ownerCompany;
  const p = await profileOf(owner, "owner");
  if (!p.company_id) throw new Error("the owner profile has no company_id");
  ownerCompany = p.company_id;
  return ownerCompany;
}

/**
 * Photos hanging off one job: their comments, their rows, their bytes, and the
 * d320/d1200 derivative ladder. The property folder is listed as well, so an
 * object whose row was refused (or never written) still goes — the property is
 * this test's own, so everything in its folder is this test's own.
 */
async function sweepPhotos(owner: Page, jobId: string, propertyId: string | null): Promise<void> {
  const companyId = await ownerCompanyId(owner);
  const rows = (await restSelect(
    owner,
    `visit_photos?select=id,storage_path&job_id=eq.${jobId}`,
  )) as Array<{ id: string; storage_path: string | null }>;
  const ids = new Set<string>();
  const objects = new Set<string>();
  for (const r of rows) {
    ids.add(r.id);
    if (r.storage_path) objects.add(r.storage_path.replace(/^location-photos\//, ""));
  }
  if (propertyId) {
    for (const name of await storageList(owner, `${companyId}/${propertyId}`)) {
      objects.add(`${companyId}/${propertyId}/${name}`);
      const m = UUID_FILE.exec(name);
      if (m) ids.add(m[1]);
    }
  }
  const problems: string[] = [];
  for (const id of ids) {
    const c = await restWrite(owner, "DELETE", `photo_comments?photo_id=eq.${id}`);
    if (c.status >= 300) problems.push(`photo_comments ${id}: ${c.status} ${c.text.slice(0, 120)}`);
  }
  const p = await restWrite(owner, "DELETE", `visit_photos?job_id=eq.${jobId}`);
  if (p.status >= 300) problems.push(`visit_photos: ${p.status} ${p.text.slice(0, 120)}`);
  for (const id of ids) {
    objects.add(`${companyId}/d320/${id}.jpg`);
    objects.add(`${companyId}/d1200/${id}.jpg`);
  }
  for (const object of objects) {
    // A missing derivative is normal (videos have none); only a refusal of an
    // object that exists would matter, and the listing below catches that.
    await storageFetch(owner, "DELETE", `object/location-photos/${object}`).catch(() => undefined);
  }
  if (propertyId) {
    const left = await storageList(owner, `${companyId}/${propertyId}`);
    if (left.length > 0) problems.push(`storage objects left under the test property: ${left.join(", ")}`);
  }
  if (problems.length > 0) throw new Error(problems.join("; "));
}

/* ── Edge functions: nothing leaves the building ──────────────────────────── */

const functionCalls: Array<{ name: string; action: string | null; from: string }> = [];
const OUTBOUND =
  /^(send-|manage-invoices|client-portal|collect-deposit|create-subscription-checkout|billing-portal)|stripe|payment|charge|refund|checkout|sms|email/i;
/**
 * Reads that a signed-in landing page fires on its own. HomeDashboard asks
 * manage-invoices for `list_payouts` whenever an owner or dispatcher lands on
 * /home (the login redirect). A technician's Home no longer asks. It
 * moves no money and sends nothing, and it is still aborted like every other
 * function call; it just is not evidence that a jobs screen tried to charge or
 * message anyone.
 */
const READ_ONLY_FUNCTION_ACTIONS = new Set(["manage-invoices:list_payouts"]);

/**
 * Abort every edge function call from these pages' contexts. Nothing in this
 * cluster should reach one except the maps key lookup, which degrades to "no
 * map" when aborted; anything that sends or charges fails the test in afterEach.
 */
async function fenceFunctions(...pages: Page[]): Promise<void> {
  for (const page of pages) {
    await page.context().route("**/functions/v1/**", async (route) => {
      const req = route.request();
      const name = req.url().split("/functions/v1/")[1]?.split(/[/?]/)[0] ?? "unknown";
      let action: string | null = null;
      try {
        const parsed = JSON.parse(req.postData() ?? "null") as { action?: unknown } | null;
        if (parsed && typeof parsed.action === "string") action = parsed.action;
      } catch {
        action = null;
      }
      let from = "";
      try {
        from = new URL(req.frame().url()).pathname;
      } catch {
        from = "";
      }
      functionCalls.push({ name, action, from });
      await route.abort("blockedbyclient").catch(() => undefined);
    });
  }
}

test.afterEach(async ({ browser }) => {
  const work = disposers.reverse();
  disposers = [];
  const page = cleanupPage;
  cleanupPage = null;
  const calls = functionCalls.splice(0, functionCalls.length);

  if (work.length > 0) {
    const stuck: string[] = [];
    const drain = async (owner: Page) => {
      for (const d of work) {
        try {
          await d.run(owner);
        } catch (e) {
          stuck.push(`${d.label} -> ${String((e as Error)?.message ?? e).slice(0, 300)}`);
        }
      }
    };
    if (page && !page.isClosed()) await drain(page);
    else await withRole(browser, "owner", drain);
    expect(stuck, `cleanup left rows or objects behind:\n${stuck.join("\n")}`).toEqual([]);
  }

  const outbound = calls
    .filter((c) => OUTBOUND.test(c.name) && !READ_ONLY_FUNCTION_ACTIONS.has(`${c.name}:${c.action ?? ""}`))
    .map((c) => `${c.name}${c.action ? `:${c.action}` : ""} (from ${c.from || "?"})`);
  expect(
    outbound,
    `a messaging or money edge function was called from a jobs/field screen: ${outbound.join(", ")}`,
  ).toEqual([]);
});

/* ── Seeding (owner session; RLS and the tenant fence still apply) ─────────── */

async function insertRow<T extends { id: string }>(
  owner: Page,
  table: string,
  body: Record<string, unknown>,
  select: string,
  register: (row: T) => void,
): Promise<T> {
  const res = await restWrite(owner, "POST", `${table}?select=${select}`, body);
  const row = Array.isArray(res.json) ? (res.json as T[])[0] : undefined;
  // Register BEFORE asserting anything, so a half-failed seed cannot strand it.
  if (row?.id) register(row);
  expect(res.status, `seeding ${table} failed: ${res.status} ${res.text.slice(0, 300)}`).toBeLessThan(300);
  expect(row?.id, `seeding ${table} returned no row`).toBeTruthy();
  return row as T;
}

async function seedCustomer(owner: Page, tag: string, label = "Client"): Promise<CustomerRow> {
  const name = `${tag} ${label}`;
  return insertRow<CustomerRow>(
    owner,
    "customers",
    {
      name,
      first_name: tag,
      last_name: label,
      email: `${tag.toLowerCase()}-${label.toLowerCase().replace(/[^a-z0-9]+/g, "")}@example.test`,
      status: "active",
    },
    "id,name",
    (r) => disposeRest(`customers?id=eq.${r.id}`),
  );
}

async function seedProperty(owner: Page, customerId: string, tag: string): Promise<PropertyRow> {
  return insertRow<PropertyRow>(
    owner,
    "properties",
    {
      customer_id: customerId,
      nickname: `${tag} Pool`,
      line1: `${tag} Harness Way`,
      city: "Jupiter",
      state: "FL",
      postal_code: "33458",
    },
    "id,line1,nickname",
    (r) => disposeRest(`properties?id=eq.${r.id}`),
  );
}

/**
 * A job, plus a sweep of everything the app may hang off it: time entries,
 * notes, visits, team rows and photos. The sweep is registered after the job,
 * so the reversed drain removes the children first.
 */
async function seedJob(
  owner: Page,
  body: Record<string, unknown>,
  propertyId: string | null = null,
): Promise<JobRow> {
  return insertRow<JobRow>(owner, "jobs", body, JOB_COLS, (r) => {
    disposeRest(`jobs?id=eq.${r.id}`);
    dispose(`photos of job ${r.id}`, (o) => sweepPhotos(o, r.id, propertyId));
    disposeRest(`job_team_members?job_id=eq.${r.id}`);
    disposeRest(`visits?job_id=eq.${r.id}`);
    disposeRest(`job_notes?job_id=eq.${r.id}`);
    disposeRest(`job_time_entries?job_id=eq.${r.id}`);
  });
}

async function seedVisit(owner: Page, body: Record<string, unknown>): Promise<VisitRow> {
  return insertRow<VisitRow>(owner, "visits", body, VISIT_COLS, (r) =>
    disposeRest(`visits?id=eq.${r.id}`),
  );
}

async function seedWorkOrder(owner: Page, body: Record<string, unknown>): Promise<WorkOrderRow> {
  return insertRow<WorkOrderRow>(owner, "work_orders", body, "id,title,status,route_order", (r) =>
    disposeRest(`work_orders?id=eq.${r.id}`),
  );
}

async function jobById(page: Page, id: string): Promise<JobRow | undefined> {
  return ((await restSelect(page, `jobs?select=${JOB_COLS}&id=eq.${id}`)) as JobRow[])[0];
}

/**
 * Put a job in the trash and prove it landed there. A zero-row UPDATE is a
 * success in Postgres, so without the row count every "trashed job" assertion
 * could silently run against a live job.
 */
async function trashJob(owner: Page, id: string): Promise<void> {
  const res = await restWrite(owner, "PATCH", `jobs?id=eq.${id}&select=id`, {
    deleted_at: new Date().toISOString(),
  });
  expect(res.status, `could not trash the job: ${res.status} ${res.text.slice(0, 200)}`).toBeLessThan(300);
  expect(
    ((res.json as unknown[] | null) ?? []).length,
    "the trash write matched no rows, so the job is still live",
  ).toBe(1);
}

/**
 * The technician must not already be on the clock: the partial unique index
 * allows one open entry per tech. A recent open entry means another run holds
 * the clock right now, which this file must not fight; an old one is an orphan
 * from a crashed run and is closed (never deleted) so the clock is usable.
 */
async function ensureTechClockFree(tech: Page, me: Profile): Promise<void> {
  const open = (await restSelect(
    tech,
    `job_time_entries?select=${ENTRY_COLS}&agent_id=in.(${[...new Set(idsOf(me))].join(",")})&ended_at=is.null`,
  )) as TimeEntryRow[];
  for (const entry of open) {
    const ageMin = (Date.now() - Date.parse(entry.started_at)) / 60_000;
    if (ageMin < 20) {
      throw new Error(
        `The technician has been clocked in on job ${entry.job_id} for ${Math.round(ageMin)} min. ` +
          `Another spec is using the tech's clock; this file must not run alongside it.`,
      );
    }
    await restWrite(tech, "PATCH", `job_time_entries?id=eq.${entry.id}`, {
      ended_at: new Date().toISOString(),
    });
  }
}

/* ── UI helpers ───────────────────────────────────────────────────────────── */

/** Past the job page's textless loading spinner. */
async function jobPageReady(page: Page): Promise<void> {
  await expect(vis(page.getByText("Job Stage", { exact: true })).first()).toBeVisible({
    timeout: 30_000,
  });
}

/** The value half of a job-details label/value pair. */
function fieldValue(page: Page, label: string): Locator {
  return vis(page.getByText(label, { exact: true }))
    .first()
    .locator("xpath=following-sibling::span[1]");
}

/** Type into whichever job search field this viewport has. */
async function searchJobs(page: Page, text: string): Promise<void> {
  const desktop = vis(page.getByPlaceholder("Search jobs...", { exact: true }));
  if ((await desktop.count()) > 0) {
    await desktop.first().fill(text);
    return;
  }
  await vis(page.locator("main").getByRole("button", { name: "Search", exact: true })).first().click();
  await vis(page.getByPlaceholder("Search jobs…", { exact: true })).first().fill(text);
}

/** The phone job page's fixed bottom bar, found through its own More button. */
const bottomBar = (page: Page): Locator =>
  vis(page.getByRole("button", { name: "More actions", exact: true })).first().locator("xpath=..");

/** MobileTabBar: the fixed <nav> that carries the "More" tab. */
const tabBar = (page: Page): Locator =>
  vis(page.locator("nav").filter({ has: page.getByRole("button", { name: "More", exact: true }) })).first();

async function openScheduleVisit(page: Page): Promise<Locator> {
  await vis(page.getByRole("button", { name: "Schedule Visit", exact: true })).first().click();
  const dialog = page.getByRole("dialog").filter({ hasText: "Schedule a visit" });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** ScheduleVisitDialog labels are unassociated `<label>`s followed by their input. */
const fieldAfterLabel = (scope: Locator, label: string): Locator =>
  scope
    .getByText(label, { exact: true })
    .locator("xpath=following-sibling::*[self::input or self::textarea][1]");

/**
 * A Radix checkbox wrapped in a `<label>` with its text. Found through the
 * label rather than by accessible name, so the lookup does not depend on how a
 * button inside a label is named.
 */
const labelledCheckbox = (scope: Locator, text: string): Locator =>
  scope
    .locator("label")
    .filter({ hasText: new RegExp(`^\\s*${escapeRe(text)}\\s*$`) })
    .first()
    .getByRole("checkbox");

/** Every REST write a page sends while `stop` has not been called. */
function recordWrites(page: Page): {
  writes: Array<{ method: string; url: string; body: string }>;
  stop: () => void;
} {
  const writes: Array<{ method: string; url: string; body: string }> = [];
  const onRequest = (r: Request) => {
    const method = r.method();
    if (!/\/rest\/v1\//.test(r.url()) || method === "GET" || method === "HEAD" || method === "OPTIONS") return;
    writes.push({ method, url: decodeURIComponent(r.url()), body: r.postData() ?? "" });
  };
  page.on("request", onRequest);
  return { writes, stop: () => page.off("request", onRequest) };
}

/**
 * Record every route_order PATCH a drag sends, and let only the ones for this
 * test's own stops reach the database.
 *
 * A drag renumbers the technician's whole day, including stops this file did
 * not create. Those PATCHes are answered in the browser with `200` and the
 * row they name, which is what PostgREST sends for an update made with
 * `.select("id")`. The Route Dashboard asks every write for its row back and
 * reads an empty answer as a refusal, so a bare `204` would turn every drag
 * into "Couldn't save route order"; My Routes, which asks for nothing back,
 * ignores the body.
 *
 * `refusedIds` are answered `200 []`, which is what PostgREST sends for an
 * update the role fence refused, and never reach the database. The refusal is
 * decided inside this one handler rather than by a second route, so nothing
 * depends on which of two overlapping routes Playwright tries first.
 */
async function interceptRouteOrderPatches(
  page: Page,
  ownIds: ReadonlySet<string>,
  refusedIds: ReadonlySet<string> = new Set(),
): Promise<{
  list: Array<{ table: string; url: string; body: Record<string, unknown> }>;
  stop: () => Promise<void>;
}> {
  const list: Array<{ table: string; url: string; body: Record<string, unknown> }> = [];
  const matcher = /\/rest\/v1\/(jobs|work_orders|visits)(\?|$)/;
  const handler = async (route: Route) => {
    const req = route.request();
    if (req.method() !== "PATCH") return route.fallback();
    const table = /\/rest\/v1\/(\w+)/.exec(req.url())?.[1] ?? "unknown";
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(req.postData() ?? "{}") as Record<string, unknown>;
    } catch {
      body = {};
    }
    const url = decodeURIComponent(req.url());
    list.push({ table, url, body });
    const id = /[?&]id=eq\.([0-9a-f-]{36})/.exec(url)?.[1];
    if (id && refusedIds.has(id)) {
      return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    }
    if (id && ownIds.has(id)) return route.fallback();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(id ? [{ id }] : []) });
  };
  await page.route(matcher, handler);
  return { list, stop: () => page.unroute(matcher, handler) };
}

/**
 * Drag one handle onto another. dnd-kit needs a few pixels of travel before a
 * drag activates, so the pointer is nudged first and moved in steps.
 */
async function dragHandle(page: Page, from: Locator, to: Locator): Promise<void> {
  await to.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (!a || !b) throw new Error("drag handles are not on screen");
  const x = a.x + a.width / 2;
  await page.mouse.move(x, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, a.y + a.height / 2 - 12, { steps: 4 });
  await page.mouse.move(x, b.y + b.height / 2, { steps: 16 });
  await page.mouse.move(x, b.y + b.height / 2, { steps: 3 });
  await page.mouse.up();
}

/** A 1x1 JPEG with the tag appended after EOI, so every run hashes differently. */
const JPEG_1PX = Buffer.from(
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a" +
    "HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAA" +
    "AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
  "base64",
);
const uniqueJpeg = (tag: string): Buffer => Buffer.concat([JPEG_1PX, Buffer.from(`\n${tag}`)]);
/** A bare `ftyp` box: enough to be stored and typed as video/mp4. */
const uniqueMp4 = (tag: string): Buffer =>
  Buffer.concat([Buffer.from("000000186674797069736f6d0000020069736f6d69736f32", "hex"), Buffer.from(tag)]);

/* ══════════════════════════════════════════════════════════════════════════
 * 1. Desktop: Schedule Visit, the visit list, trashed-job writes, the
 *    dashboard reorder and the Schedule calendar
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("desktop", () => {
  test.skip(({ viewport }) => isPhoneViewport(viewport), "Desktop layout; the phone journeys are in the phone block");

  // Schedule later books no visit (visits.scheduled_date cannot be null, so a
  // stand-in date put it on today's route), the dialog offers no end date, end
  // time or line items (a visit has nowhere to keep them), and the first booked
  // visit should date an unscheduled job. That last part is still open: dating
  // the job makes it a second route stop beside its visit, one that does not
  // follow the visit, so it waits on the owner (JB-06 in the known-bugs doc).
  test("Schedule Visit: Schedule later keeps only the team, a booked visit schedules the job, a failed team write books nothing, and a job with no property", async ({
    signedIn,
  }, testInfo) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-jobs-field-schedule-photos-17, S-jobs-schedule-visit, S-chain-job-schedule-visit: a booked visit leaves the job Unscheduled",
    );
    test.setTimeout(300_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn);
    const page = signedIn;
    const TAG = tagFor(testInfo);

    const owner = await profileOf(page, "owner");
    const ownerIds = idsOf(owner);
    const customer = await seedCustomer(page, TAG);
    const property = await seedProperty(page, customer.id, TAG);
    // One team member: the job's assignee, which the dialog pre-selects. No
    // date, so the job is Unscheduled and on nobody's route.
    const job = await seedJob(
      page,
      {
        title: `${TAG} job`,
        customer_id: customer.id,
        property_id: property.id,
        status: "unscheduled",
        assigned_agent_id: owner.user_id,
      },
      property.id,
    );
    const bare = await seedJob(page, {
      title: `${TAG} job with no property`,
      customer_id: customer.id,
      status: "unscheduled",
      assigned_agent_id: owner.user_id,
    });

    const visitsOf = async (jobId: string) =>
      (await restSelect(page, `visits?select=${VISIT_COLS}&job_id=eq.${jobId}`)) as VisitRow[];
    // Each of these visits lands on a technician's route, so each one goes in
    // the same step that made it, not just in afterEach.
    const clearVisits = async (jobId: string) => {
      const res = await restWrite(page, "DELETE", `visits?job_id=eq.${jobId}`);
      expect(res.status, `could not remove the scheduled visit: ${res.text.slice(0, 200)}`).toBeLessThan(300);
    };
    const leadOf = async (jobId: string) =>
      ((await restSelect(page, `jobs?select=assigned_agent_id&id=eq.${jobId}`)) as Array<{
        assigned_agent_id: string | null;
      }>)[0]?.assigned_agent_id ?? null;
    const isVisitPost = (w: { method: string; url: string }) =>
      w.method === "POST" && /\/rest\/v1\/visits(\?|$)/.test(w.url);

    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);
    await expect(fieldValue(page, "Job Stage")).toHaveText("Unscheduled");

    /* ── 1. "Schedule later" saves the team and books nothing ── */
    let dialog = await openScheduleVisit(page);
    if (owner.full_name) {
      await expect(
        dialog.getByText(owner.full_name, { exact: true }).first(),
        "the job's assignee was not pre-selected as the visit's team",
      ).toBeVisible({ timeout: 15_000 });
    }
    // Filled before ticking: Schedule later turns the visit's own fields off.
    await fieldAfterLabel(dialog, "Visit title").fill(`${TAG} later visit`);
    await labelledCheckbox(dialog, "Schedule later").click();
    await expect(labelledCheckbox(dialog, "Schedule later")).toBeChecked();

    const recorder = recordWrites(page);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog, "the dialog did not close after Save").toBeHidden({ timeout: 20_000 });
    await expect(page.getByText("Team saved", { exact: true }).first()).toBeVisible();
    recorder.stop();

    expect(recorder.writes.filter(isVisitPost), "Schedule later POSTed a visit").toEqual([]);
    expect(
      recorder.writes.filter((w) => w.method === "PATCH" && /\/rest\/v1\/jobs(\?|$)/.test(w.url)),
      "Schedule later changed the job",
    ).toEqual([]);
    const teamPost = recorder.writes.find(
      (w) => w.method === "POST" && /\/rest\/v1\/job_team_members(\?|$)/.test(w.url),
    );
    expect(teamPost, "Save never upserted job_team_members").toBeTruthy();
    expect(teamPost!.url).toContain("on_conflict=job_id,agent_id");
    expect(teamPost!.body).toContain(job.id);

    // The database.
    expect(await visitsOf(job.id), "Schedule later wrote a visit, which lands on a route").toEqual([]);
    const team = (await restSelect(page, `job_team_members?select=agent_id&job_id=eq.${job.id}`)) as Array<{
      agent_id: string;
    }>;
    expect(team.some((t) => ownerIds.includes(t.agent_id)), "the selected team member was not upserted").toBe(true);

    // Scheduling LATER must not change the job itself.
    const afterLater = await jobById(page, job.id);
    expect(afterLater?.status).toBe("unscheduled");
    expect(afterLater?.scheduled_date).toBeNull();
    await expect(fieldValue(page, "Job Stage")).toHaveText("Unscheduled");

    /* ── 2. A dated visit is booked, and it schedules the job ── */
    const visitDate = localDate(7);
    const datedTitle = `${TAG} dated visit`;
    dialog = await openScheduleVisit(page);
    for (const gone of ["End date", "End time", "Line items"]) {
      await expect(
        dialog.getByText(gone, { exact: true }),
        `Schedule Visit still offers "${gone}", which nothing saves`,
      ).toHaveCount(0);
    }
    await fieldAfterLabel(dialog, "Visit title").fill(datedTitle);
    await fieldAfterLabel(dialog, "Start date").fill(visitDate);
    await labelledCheckbox(dialog, "Any time").click();
    await fieldAfterLabel(dialog, "Start time").fill("14:15");
    const datedRecorder = recordWrites(page);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });
    await expect(page.getByText("Visit scheduled successfully", { exact: true }).first()).toBeVisible();
    datedRecorder.stop();

    // The request body the app sent.
    const visitPost = datedRecorder.writes.find(isVisitPost);
    expect(visitPost, "Save never POSTed a visit").toBeTruthy();
    const sent = JSON.parse(visitPost!.body) as Record<string, unknown>;
    expect(sent.job_id).toBe(job.id);
    expect(sent.property_id).toBe(property.id);
    expect(sent.visit_type).toBe("one_off");
    expect(sent.status).toBe("scheduled");
    expect(sent.title).toBe(datedTitle);
    expect(sent.scheduled_date).toBe(visitDate);
    expect(sent.scheduled_time).toBe("14:15");
    expect(ownerIds).toContain(sent.agent_id);

    // The database.
    const dated = await visitsOf(job.id);
    expect(dated.length, "Schedule Visit did not write exactly one visit").toBe(1);
    expect(dated[0].job_id).toBe(job.id);
    expect(dated[0].visit_type).toBe("one_off");
    expect(dated[0].status).toBe("scheduled");
    expect(dated[0].scheduled_date).toBe(visitDate);
    expect(ownerIds).toContain(dated[0].agent_id);
    const afterDated = await jobById(page, job.id);
    expect
      .soft(
        afterDated?.status,
        "a visit was booked for this job but the job is still 'unscheduled', so the Jobs list and pipeline keep counting it as Unscheduled",
      )
      .toBe("scheduled");
    expect
      .soft(afterDated?.scheduled_date, "the job's scheduled_date did not pick up its booked visit")
      .toBe(visitDate);
    // Seeded with the owner as its lead, so booking the visit leaves the lead alone.
    expect(await leadOf(job.id), "booking a visit replaced the job's existing lead").toBe(owner.user_id);
    await clearVisits(job.id);

    /* ── 3. A failed team write books nothing ── */
    const TEAM_URL = /\/rest\/v1\/job_team_members(\?|$)/;
    const failTeam = async (route: Route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ code: "XX000", message: "E2E stubbed team failure", details: null, hint: null }),
          })
        : route.fallback();
    await page.route(TEAM_URL, failTeam);
    try {
      dialog = await openScheduleVisit(page);
      await fieldAfterLabel(dialog, "Visit title").fill(`${TAG} team-failure visit`);
      await fieldAfterLabel(dialog, "Start date").fill(localDate(8));
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("Error scheduling visit").first()).toBeVisible({ timeout: 20_000 });
      expect(
        (await visitsOf(job.id)).map((v) => v.title),
        "Schedule Visit said 'Error scheduling visit' but a visit row was written, and the retry this invites books a duplicate",
      ).toEqual([]);
      if (await dialog.isVisible()) await dialog.getByRole("button", { name: "Cancel" }).click();
    } finally {
      await page.unroute(TEAM_URL, failTeam);
    }
    await clearVisits(job.id);

    /* ── 4. A job with no property is refused ── */
    await page.goto(`/jobs/${bare.id}`);
    await jobPageReady(page);
    dialog = await openScheduleVisit(page);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("No property assigned to this job").first()).toBeVisible({ timeout: 15_000 });
    expect(await visitsOf(bare.id), "a visit was written for a job with no property").toEqual([]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
  });

  test("a technician books a visit on the manager, and the job's visit list filters, opens a visit and keeps Open in route disabled", async ({
    signedIn,
    signedInAsTech,
  }, testInfo) => {
    test.skip(!hasCreds("manager"), "No manager account configured — set E2E_MANAGER_EMAIL / E2E_MANAGER_PASSWORD");
    test.setTimeout(240_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn, signedInAsTech);
    const TAG = tagFor(testInfo);

    const manager = await profileOf(signedIn, "manager");
    test.skip(!manager.full_name, "The manager profile has no full_name, so the team picker cannot be driven by name");

    const customer = await seedCustomer(signedIn, TAG);
    const property = await seedProperty(signedIn, customer.id, TAG);
    const job = await seedJob(
      signedIn,
      { title: `${TAG} job`, customer_id: customer.id, property_id: property.id, status: "unscheduled" },
      property.id,
    );
    const cancelledTitle = `${TAG} cancelled visit`;
    await seedVisit(signedIn, {
      property_id: property.id,
      job_id: job.id,
      scheduled_date: localDate(2),
      status: "cancelled",
      visit_type: "one_off",
      title: cancelledTitle,
    });

    const tech = signedInAsTech;
    await tech.goto(`/jobs/${job.id}`);
    await jobPageReady(tech);

    // Offered to a technician: no canEdit gate on Schedule Visit.
    const dialog = await openScheduleVisit(tech);
    const techTitle = `${TAG} tech-booked visit`;
    const visitDate = localDate(3);
    await fieldAfterLabel(dialog, "Visit title").fill(techTitle);
    await fieldAfterLabel(dialog, "Start date").fill(visitDate);
    await dialog.getByRole("button", { name: "Assign" }).click();
    await labelledCheckbox(tech.locator("body"), manager.full_name!).click();
    // Close the popover by clicking inside the dialog, not Escape (which would
    // close — and reset — the dialog if the popover were already gone).
    await dialog.getByRole("heading", { name: "Schedule a visit" }).click();
    await expect(dialog.getByText(manager.full_name!, { exact: true }).first()).toBeVisible();

    const posted = tech.waitForResponse(
      (r) => r.request().method() === "POST" && /\/rest\/v1\/visits(\?|$)/.test(r.url()),
      { timeout: 20_000 },
    );
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    const post = await posted;
    const postBody = JSON.parse(post.request().postData() ?? "{}") as Record<string, unknown>;
    expect(idsOf(manager), "the visit POST did not carry the manager as agent_id").toContain(postBody.agent_id);
    expect(post.status(), "RLS refused a technician's visit insert").toBeLessThan(300);
    await expect(dialog).toBeHidden({ timeout: 20_000 });

    const booked = (await restSelect(
      signedIn,
      `visits?select=${VISIT_COLS}&job_id=eq.${job.id}&title=eq.${encodeURIComponent(techTitle)}`,
    )) as VisitRow[];
    expect(booked.length, "the technician's visit is not in the database").toBe(1);
    expect(idsOf(manager)).toContain(booked[0].agent_id);
    expect(booked[0].scheduled_date).toBe(visitDate);
    expect(booked[0].visit_type).toBe("one_off");
    const team = (await restSelect(signedIn, `job_team_members?select=agent_id&job_id=eq.${job.id}`)) as Array<{
      agent_id: string;
    }>;
    expect(team.some((t) => idsOf(manager).includes(t.agent_id)), "the manager was not added to the job's team").toBe(true);

    // The visit list, filtered client-side by status.
    const techRow = () => vis(tech.getByText(techTitle, { exact: true }));
    const cancelledRow = () => vis(tech.getByText(cancelledTitle, { exact: true }));
    await expect(techRow().first()).toBeVisible({ timeout: 20_000 });
    await expect(cancelledRow().first()).toBeVisible();

    const filter = vis(tech.getByRole("combobox", { name: "Filter visits by status" })).first();
    const pick = async (label: string) => {
      await filter.click();
      await tech.getByRole("option", { name: label, exact: true }).click();
    };
    await pick("Cancelled");
    await expect(cancelledRow()).toHaveCount(1);
    await expect(techRow()).toHaveCount(0);
    await pick("Scheduled");
    await expect(techRow()).toHaveCount(1);
    await expect(cancelledRow()).toHaveCount(0);
    await pick("Skipped");
    await expect(vis(tech.getByText('No visits with status "Skipped".')).first()).toBeVisible();
    await pick("All");
    await expect(techRow()).toHaveCount(1);
    await expect(cancelledRow()).toHaveCount(1);

    // The row menu: View visit is live, Open in route is permanently disabled.
    await techRow().first().locator("xpath=ancestor::tr[1]").getByRole("button", { name: "Visit actions" }).click();
    await expect(tech.getByRole("menuitem", { name: "View visit" })).toBeEnabled();
    await expect(tech.getByRole("menuitem", { name: "Open in route" })).toBeDisabled();
    await tech.keyboard.press("Escape");

    // A row opens its visit.
    await techRow().first().click();
    await expect(tech).toHaveURL(new RegExp(`/visit/${booked[0].id}$`), { timeout: 20_000 });
  });

  // Notes and photos on a job in the trash are allowed on purpose: the trash
  // withdraws only what spends money, dispatches a truck or changes the job's
  // state ("can't be scheduled, invoiced, edited or clocked against").
  test("a failed note save keeps the draft", async ({ signedIn }, testInfo) => {
    test.setTimeout(240_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn);
    const page = signedIn;
    const TAG = tagFor(testInfo);

    const customer = await seedCustomer(page, TAG);
    const live = await seedJob(page, { title: `${TAG} live job`, customer_id: customer.id, status: "scheduled" });

    /* ── A job whose note insert fails ── */
    const NOTES_URL = /\/rest\/v1\/job_notes(\?|$)/;
    const failNote = async (route: Route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ code: "XX000", message: "E2E stubbed note failure", details: null, hint: null }),
          })
        : route.fallback();
    const draft = `${TAG} draft that must survive a failed save`;
    await page.route(NOTES_URL, failNote);
    try {
      await page.goto(`/jobs/${live.id}`);
      await jobPageReady(page);
      await vis(page.getByRole("button", { name: "Add note" })).first().click();
      await vis(page.getByPlaceholder("Leave an internal note...")).first().fill(draft);
      await vis(page.getByRole("button", { name: "Save", exact: true })).first().click();
      await expect(page.getByText("Couldn't save the note").first()).toBeVisible({ timeout: 20_000 });

      // The toast asks the user to try again. The note they typed has to still be there.
      const composer = vis(page.getByPlaceholder("Leave an internal note..."));
      await expect
        .soft(
          composer,
          "the note failed to save and the composer had ALREADY been cleared and closed — the typed note is gone",
        )
        .toHaveCount(1, { timeout: 2_000 });
      if ((await composer.count()) > 0) {
        await expect.soft(composer.first(), "the failed note's draft was wiped").toHaveValue(draft);
      }
    } finally {
      await page.unroute(NOTES_URL, failNote);
    }
    expect(
      ((await restSelect(page, `job_notes?select=id&job_id=eq.${live.id}`)) as unknown[]).length,
      "the stubbed note insert reached the database",
    ).toBe(0);
  });

  // The dashboard's writes are by id only, which is fine for the owner and the
  // dispatcher this page is for; neither is refused a route_order update.
  test("Route Dashboard reorder: dragging a work order ahead of a job saves the new order", async ({
    signedIn,
  }, testInfo) => {
    test.skip(!hasCreds("tech"), "No technician account configured — set E2E_TECH_EMAIL / E2E_TECH_PASSWORD");
    test.setTimeout(240_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn);
    const page = signedIn;
    const TAG = tagFor(testInfo);
    const today = localDate(0);

    const tech = await profileOf(page, "tech");
    test.skip(!tech.full_name, "The technician profile has no full_name, so the dashboard tech panel cannot be picked");

    const customer = await seedCustomer(page, TAG);
    // route_order far past any fixture stop, so the three tagged stops sit
    // together at the end of the technician's day.
    const jobA = await seedJob(page, {
      title: `${TAG} dash job A`,
      customer_id: customer.id,
      status: "scheduled",
      scheduled_date: today,
      assigned_agent_id: tech.user_id,
      route_order: 100001,
    });
    const jobB = await seedJob(page, {
      title: `${TAG} dash job B`,
      customer_id: customer.id,
      status: "scheduled",
      scheduled_date: today,
      assigned_agent_id: tech.user_id,
      route_order: 100002,
    });
    const wo = await seedWorkOrder(page, {
      title: `${TAG} dash work order`,
      customer_id: customer.id,
      status: "scheduled",
      scheduled_date: today,
      assigned_to: tech.user_id,
      route_order: 100003,
    });

    const patches = await interceptRouteOrderPatches(page, new Set([jobA.id, jobB.id, wo.id]));
    try {
      await page.goto("/routes/dashboard");
      await settle(page);
      await vis(page.getByRole("button").filter({ hasText: tech.full_name! })).first().click();

      // The middle column's card for a stop: nearest glass-panel holding a drag handle.
      // (The left panel's copy of a stop title sits in a panel with no handles.)
      const handleFor = (title: string) =>
        vis(page.getByText(title, { exact: true }))
          .locator("xpath=ancestor::div[contains(@class,'glass-panel')][1]//div[@title='Drag to reorder']")
          .first();
      await expect(handleFor(wo.title), "the tagged work order never reached the dashboard").toBeVisible({
        timeout: 45_000,
      });
      await expect(handleFor(jobA.title)).toBeVisible();
      await expect(handleFor(jobB.title)).toBeVisible();

      await dragHandle(page, handleFor(wo.title), handleFor(jobA.title));

      await expect
        .poll(() => patches.list.some((p) => p.table === "work_orders" && p.url.includes(`id=eq.${wo.id}`)), {
          timeout: 20_000,
          message: "the drag never sent a route_order PATCH for the work order",
        })
        .toBe(true);
      const woPatch = patches.list.find((p) => p.table === "work_orders" && p.url.includes(`id=eq.${wo.id}`))!;
      const aPatch = patches.list.find((p) => p.table === "jobs" && p.url.includes(`id=eq.${jobA.id}`));
      expect(aPatch, "the drag did not renumber the job it displaced").toBeTruthy();
      expect(Object.keys(woPatch.body)).toEqual(["route_order"]);
      expect(typeof woPatch.body.route_order).toBe("number");
      expect(woPatch.body.route_order as number).toBeLessThan(aPatch!.body.route_order as number);
      expect(aPatch!.url).toContain("deleted_at=is.null");

      // Read the verdict the moment it shows: the toast closes itself.
      const verdict = page.getByText(/^(Route order updated|Couldn't save route order)$/).first();
      await expect(verdict).toBeVisible({ timeout: 20_000 });
      expect(((await verdict.textContent().catch(() => null)) ?? "").trim(), "the dashboard did not report the reorder as saved").toBe(
        "Route order updated",
      );
    } finally {
      await patches.stop();
    }

    // The tagged stops were really renumbered: the work order now leads job A, and B still follows A.
    const readOrder = async () => {
      const [woRow] = (await restSelect(page, `work_orders?select=id,route_order&id=eq.${wo.id}`)) as WorkOrderRow[];
      return {
        wo: woRow?.route_order ?? null,
        a: (await jobById(page, jobA.id))?.route_order ?? null,
        b: (await jobById(page, jobB.id))?.route_order ?? null,
      };
    };
    await expect
      .poll(async () => {
        const o = await readOrder();
        return o.wo !== null && o.a !== null && o.b !== null && o.wo < o.a && o.a < o.b;
      }, { timeout: 20_000, message: "the dashboard's reorder did not reach route_order in the database" })
      .toBe(true);

    /* ── A drag the database refuses is reported as not saved ── */
    // PostgREST answers an UPDATE the role fence refuses with no error and no
    // row. The own-id set is empty on purpose: every PATCH of this drag, the
    // tagged stops included, is answered in the browser, so the refused drag
    // writes nothing to the shared tenant and cannot disturb the order proved
    // above. Job B's write is the refused one.
    const before = await readOrder();
    const refusal = await interceptRouteOrderPatches(page, new Set(), new Set([jobB.id]));
    try {
      const handleFor = (title: string) =>
        vis(page.getByText(title, { exact: true }))
          .locator("xpath=ancestor::div[contains(@class,'glass-panel')][1]//div[@title='Drag to reorder']")
          .first();
      // The board reloads after the first drag; wait for the handles to come back.
      await expect(handleFor(jobB.title)).toBeVisible({ timeout: 45_000 });
      await expect(handleFor(jobA.title)).toBeVisible();

      // B onto A, its neighbour at the end of the day: dragHandle centres the
      // target, and a source several cards further down the scrolling list
      // would be outside it, so the press would select text instead.
      await dragHandle(page, handleFor(jobB.title), handleFor(jobA.title));

      await expect
        .poll(() => refusal.list.some((p) => p.table === "jobs" && p.url.includes(`id=eq.${jobB.id}`)), {
          timeout: 20_000,
          message: "the refused drag never sent a PATCH for job B",
        })
        .toBe(true);
      // Waited for by its exact text: TOAST_LIMIT is 1, so this toast replaces
      // the first drag's, and a success toast still on screen cannot be read as
      // this drag's verdict.
      await expect(
        page.getByText("Couldn't save route order", { exact: true }).first(),
        "a reorder whose write returned no row was reported as saved",
      ).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText("Route order updated", { exact: true })).toHaveCount(0);
    } finally {
      await refusal.stop();
    }
    expect(await readOrder(), "a refused reorder changed route_order in the database").toEqual(before);
  });

  test("Route Dashboard: a technician gets drag handles on their own route, not on another technician's", async ({
    signedIn,
    signedInAsTech,
  }, testInfo) => {
    test.skip(!hasCreds("tech"), "No technician account configured — set E2E_TECH_EMAIL / E2E_TECH_PASSWORD");
    test.skip(!hasCreds("manager"), "No manager account configured — set E2E_MANAGER_EMAIL / E2E_MANAGER_PASSWORD");
    test.setTimeout(240_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn, signedInAsTech);
    const TAG = tagFor(testInfo);
    const today = localDate(0);

    const techProfile = await profileOf(signedIn, "tech");
    const manager = await profileOf(signedIn, "manager");
    test.skip(
      !techProfile.full_name || !manager.full_name,
      "The technician or manager profile has no full_name, so the dashboard tech panel cannot be picked",
    );

    const customer = await seedCustomer(signedIn, TAG);
    // Far past any fixture stop, so each sits at the end of its owner's day.
    const managerJob = await seedJob(signedIn, {
      title: `${TAG} manager's stop`,
      customer_id: customer.id,
      status: "scheduled",
      scheduled_date: today,
      assigned_agent_id: manager.user_id,
      route_order: 100001,
    });
    const techJob = await seedJob(signedIn, {
      title: `${TAG} technician's stop`,
      customer_id: customer.id,
      status: "scheduled",
      scheduled_date: today,
      assigned_agent_id: techProfile.user_id,
      route_order: 100001,
    });

    // No drag is performed, so nothing is written.
    const tech = signedInAsTech;
    await tech.goto("/routes/dashboard");
    await settle(tech);
    const cardOf = (title: string) =>
      vis(tech.getByText(title, { exact: true })).locator("xpath=ancestor::div[contains(@class,'glass-panel')][1]");

    await vis(tech.getByRole("button").filter({ hasText: manager.full_name! })).first().click();
    const managerCard = cardOf(managerJob.title).filter({ has: tech.locator("div[title]") }).first();
    await expect(managerCard, "the manager's tagged stop never reached the technician's dashboard").toBeVisible({
      timeout: 45_000,
    });
    await expect(
      managerCard.locator("xpath=.//div[@title='Drag to reorder']"),
      "a technician is offered a drag handle on another technician's route, where the database refuses the write",
    ).toHaveCount(0);
    await expect(managerCard.locator(`xpath=.//div[@title="You can't reorder this route"]`)).toHaveCount(1);

    await vis(tech.getByRole("button").filter({ hasText: techProfile.full_name! })).first().click();
    await expect(
      cardOf(techJob.title).locator("xpath=.//div[@title='Drag to reorder']").first(),
      "a technician lost the drag handle on their own route",
    ).toBeVisible({ timeout: 45_000 });
  });

  // A converted work order stays on the week grid on purpose (other boards show
  // it there as completed); only the Unscheduled bin must drop it.
  test("Schedule calendar: the Unscheduled bin, converted work orders, opening items, and what a dispatcher sees", async ({
    signedIn,
    signedInAsManager,
  }, testInfo) => {
    test.setTimeout(300_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn, signedInAsManager);
    const page = signedIn;
    const TAG = tagFor(testInfo);
    const today = localDate(0);

    const owner = await profileOf(page, "owner");
    // A crew member with a printable name, for "the dispatcher sees the crew".
    // The owner's profile in the test tenant has no full_name, which silently
    // skipped both crew checks below; the technician's does.
    const crewCandidates = [owner, ...(hasCreds("tech") ? [await profileOf(page, "tech")] : [])];
    const crewMember = crewCandidates.find((p) => !!p.full_name) ?? null;
    const customer = await seedCustomer(page, TAG);
    const property = await seedProperty(page, customer.id, TAG);
    // Dated, scheduled AND assigned: on the owner's own row of the grid, so by
    // no reading an "unscheduled" item. The bin lists undated jobs only, so a
    // job with a date stays out of it whoever it is assigned to.
    const assignedJob = await seedJob(
      page,
      {
        title: `${TAG} dated assigned job`,
        customer_id: customer.id,
        property_id: property.id,
        status: "scheduled",
        scheduled_date: today,
        assigned_agent_id: owner.user_id,
      },
      property.id,
    );
    // Dated, scheduled, nobody assigned: the Unassigned row, never the bin.
    const job = await seedJob(
      page,
      {
        title: `${TAG} dated job`,
        customer_id: customer.id,
        property_id: property.id,
        status: "scheduled",
        scheduled_date: today,
      },
      property.id,
    );
    // Became a quote or job already: no longer work for the Unscheduled bin.
    const converted = await seedWorkOrder(page, {
      title: `${TAG} converted work order`,
      customer_id: customer.id,
      property_id: property.id,
      status: "converted",
      scheduled_date: today,
    });
    // A live unassigned work order: the control, and the /requests/:id click.
    const openWo = await seedWorkOrder(page, {
      title: `${TAG} open work order`,
      customer_id: customer.id,
      property_id: property.id,
      status: "new",
      scheduled_date: today,
    });

    /** Ids in every JSON response whose URL matches, collected while the page loads. */
    const collect = (p: Page, match: (url: string) => boolean) => {
      const ids = new Set<string>();
      const urls: string[] = [];
      const onResponse = async (res: PwResponse) => {
        const url = decodeURIComponent(res.url());
        if (!isGet(res) || !match(url)) return;
        const body = (await res.json().catch(() => null)) as Array<{ id?: string }> | null;
        if (Array.isArray(body)) for (const r of body) if (r?.id) ids.add(r.id);
        // Only counted once its ids are in, so a poll on `urls` never races the parse.
        urls.push(url);
      };
      p.on("response", onResponse);
      return { ids, urls, stop: () => p.off("response", onResponse) };
    };

    // Matched on the exact shape of Schedule.tsx's three reads, so an unrelated
    // query elsewhere on the page cannot feed ids into these sets.
    const binJobs = collect(
      page,
      (u) => /\/rest\/v1\/jobs\?/.test(u) && /status=in\.\(/.test(u) && u.includes("scheduled_date=is.null"),
    );
    const binWos = collect(
      page,
      (u) => /\/rest\/v1\/work_orders\?/.test(u) && u.includes("assigned_to=is.null") && u.includes("order=created_at"),
    );
    const gridWos = collect(
      page,
      (u) =>
        /\/rest\/v1\/work_orders\?/.test(u) && u.includes("scheduled_date=gte.") && u.includes("scheduled_date=lte."),
    );

    await page.goto("/schedule");
    await expect
      .poll(() => binJobs.urls.length * binWos.urls.length * gridWos.urls.length, {
        timeout: 60_000,
        message: "the Schedule page never made its bin and grid reads",
      })
      .toBeGreaterThan(0);
    await settle(page);
    binJobs.stop();
    binWos.stop();
    gridWos.stop();

    // Controls: the reads do cover this test's own records.
    expect(binWos.ids.has(openWo.id), "the bin's work-order read does not include a live unassigned work order").toBe(true);
    expect(gridWos.ids.has(openWo.id), "the grid's work-order read does not include this week's work order").toBe(true);

    expect
      .soft(
        binJobs.ids.has(job.id),
        "a job with status 'scheduled', a date and no assignee is listed in the Unscheduled bin (the bin query includes status 'scheduled')",
      )
      .toBe(false);
    expect
      .soft(
        binJobs.ids.has(assignedJob.id),
        "a job with status 'scheduled', today's date and an assignee is listed in the Unscheduled bin (the bin query filters on status alone)",
      )
      .toBe(false);
    expect
      .soft(binWos.ids.has(converted.id), "a CONVERTED work order is still in the Unscheduled bin next to the job it became")
      .toBe(false);

    // The grid, clicked the way a dispatcher does: Unassigned row, today's cell.
    const openTodayUnassigned = async () => {
      const label = vis(page.getByText("Unassigned", { exact: true })).first();
      await expect(label, "the owner's grid has no Unassigned row despite unassigned work this week").toBeVisible({
        timeout: 45_000,
      });
      const row = label.locator("xpath=ancestor::div[contains(@class,'grid')][1]");
      const cell = row.locator("xpath=./div").nth(1 + new Date().getDay());
      await cell.click();
      return cell;
    };

    let cell = await openTodayUnassigned();
    await cell.getByText(job.title, { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.id}$`), { timeout: 20_000 });

    await page.goto("/schedule");
    cell = await openTodayUnassigned();
    await cell.getByText(openWo.title, { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/requests/${openWo.id}$`), { timeout: 20_000 });

    /* ── The dispatcher (manager) ── */
    const mgr = signedInAsManager;
    // Schedule.tsx's own week read (JOB_COLUMNS), not another screen's prefetch
    // of the same week.
    const mgrGridJobs = collect(
      mgr,
      (u) => /\/rest\/v1\/jobs\?/.test(u) && u.includes("select=id,assigned_agent_id,property_id") && u.includes("scheduled_date=gte."),
    );
    await mgr.goto("/schedule");
    await expect
      .poll(() => mgrGridJobs.urls.length, { timeout: 60_000, message: "the dispatcher's grid never read jobs" })
      .toBeGreaterThan(0);
    await settle(mgr);
    mgrGridJobs.stop();

    expect
      .soft(
        mgrGridJobs.urls.filter((u) => u.includes("assigned_agent_id=eq.")),
        "the dispatcher's week grid reads only jobs assigned to the dispatcher — the company-wide view is gated on isAdmin alone",
      )
      .toEqual([]);
    await expect
      .soft(
        vis(mgr.getByText("Unassigned", { exact: true })).first(),
        "a dispatcher gets no Unassigned row, although that row is the dispatcher's view of unowned work",
      )
      .toBeVisible({ timeout: 20_000 });
    expect(crewMember, "no owner or technician profile has a full_name, so the crew checks cannot run").not.toBeNull();
    if (crewMember?.full_name) {
      await expect
        .soft(
          vis(mgr.getByText(crewMember.full_name, { exact: true })).first(),
          `the dispatcher's grid shows only the dispatcher, not the crew (no row for ${crewMember.full_name})`,
        )
        .toBeVisible({ timeout: 5_000 });
    }

    const addVisit = vis(mgr.getByRole("button", { name: "Add visit", exact: true })).first();
    await expect.soft(addVisit, "a dispatcher is not offered Add visit").toBeVisible();
    if (await addVisit.isVisible()) {
      await addVisit.click();
      const addDialog = mgr.getByRole("dialog").filter({ hasText: "Add Visit to Schedule" });
      await expect(addDialog).toBeVisible({ timeout: 45_000 });
      await addDialog.getByRole("combobox").first().click();
      if (crewMember?.full_name) {
        await expect
          .soft(
            mgr.getByRole("option", { name: crewMember.full_name, exact: true }),
            `the dispatcher's Add visit can only assign the dispatcher — nobody else on the crew (${crewMember.full_name}) is offered`,
          )
          .toBeVisible({ timeout: 5_000 });
      }
      await mgr.keyboard.press("Escape");
      if (await addDialog.isVisible()) await addDialog.getByRole("button", { name: "Cancel" }).click();
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 2. Phone: the technician's route, the clock, a job trashed under a tech,
 *    route reorder, and the phone job bars
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("phone", () => {
  test.skip(({ viewport }) => !isPhoneViewport(viewport), "Phone layout; the desktop journeys are in the desktop block");

  // On My Routes a visit is its own stop, even when it was booked from a job:
  // it opens /visit/:id, and the job's clock lives on the job stop only.
  test("the technician's route: a job stop opens the job, a job-linked visit opens its visit, and the stop clock runs", async ({
    signedIn,
    signedInAsTech,
  }, testInfo) => {
    test.setTimeout(240_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn, signedInAsTech);
    const TAG = tagFor(testInfo);
    const today = localDate(0);

    const me = await profileOf(signedIn, "tech");
    const customer = await seedCustomer(signedIn, TAG);
    const property = await seedProperty(signedIn, customer.id, TAG);
    // job_type "repair" is the badge that tells the job stop from the visit
    // stop: both print the same customer and address.
    const job = await seedJob(
      signedIn,
      {
        title: `${TAG} route job`,
        customer_id: customer.id,
        property_id: property.id,
        status: "scheduled",
        scheduled_date: today,
        assigned_agent_id: me.user_id,
        job_type: "repair",
        route_order: 100001,
      },
      property.id,
    );
    const visit = await seedVisit(signedIn, {
      property_id: property.id,
      agent_id: me.user_id,
      scheduled_date: today,
      status: "scheduled",
      visit_type: "one_off",
      job_id: job.id,
      title: `${TAG} visit for the route job`,
    });

    const tech = signedInAsTech;
    await ensureTechClockFree(tech, me);

    const stopRows = () => vis(tech.getByRole("button", { name: new RegExp(escapeRe(customer.name)) }));
    const jobStop = () => stopRows().filter({ hasText: "repair" }).first();
    const visitStop = () => stopRows().filter({ hasNotText: "repair" }).first();

    await tech.goto("/my-routes");
    await settle(tech);
    await expect(jobStop(), "the assigned job for today is not on the technician's route").toBeVisible({
      timeout: 30_000,
    });
    await expect(visitStop(), "the job-linked visit for today is not on the technician's route").toBeVisible();

    await jobStop().click();
    await expect(tech).toHaveURL(new RegExp(`/jobs/${job.id}$`), { timeout: 20_000 });
    await jobPageReady(tech);

    await tech.goto("/my-routes");
    await settle(tech);
    await visitStop().click();
    await expect(tech, "the job-linked visit stop did not open its visit").toHaveURL(new RegExp(`/visit/${visit.id}$`), {
      timeout: 20_000,
    });

    // The clock on the job stop.
    await tech.goto("/my-routes");
    await settle(tech);
    await expect(jobStop()).toBeVisible({ timeout: 30_000 });
    const stopItem = jobStop().locator("xpath=../..");
    const clockIn = stopItem.getByRole("button", { name: "Clock In", exact: true });
    await expect(clockIn, "the job stop offers no Clock In").toBeEnabled({ timeout: 20_000 });
    await clockIn.click();

    let entry: TimeEntryRow | undefined;
    await expect
      .poll(
        async () => {
          entry = ((await restSelect(tech, `job_time_entries?select=${ENTRY_COLS}&job_id=eq.${job.id}`)) as TimeEntryRow[])[0];
          return entry?.id ?? null;
        },
        { timeout: 20_000, message: "Clock In on the route stop wrote no job_time_entries row" },
      )
      .not.toBeNull();
    expect(idsOf(me), "the entry was booked to somebody else").toContain(entry!.agent_id);
    expect(entry!.ended_at, "a fresh clock-in is already closed").toBeNull();

    // The banner: always on screen while a clock runs, naming the stop.
    const bannerClockOut = vis(tech.getByRole("button", { name: "Clock Out", exact: true })).first();
    await expect(bannerClockOut, "the 'Clocked in' banner did not appear").toBeVisible({ timeout: 20_000 });
    const banner = bannerClockOut.locator("xpath=..");
    await expect(banner.getByText("Clocked in", { exact: true })).toBeVisible();
    await expect(banner.getByText(customer.name, { exact: true })).toBeVisible();
    await expect(stopItem.getByRole("button", { name: /^Clock Out · \d+:\d{2}:\d{2}$/ })).toBeVisible();

    await bannerClockOut.click();
    await expect
      .poll(
        async () =>
          ((await restSelect(tech, `job_time_entries?select=${ENTRY_COLS}&id=eq.${entry!.id}`)) as TimeEntryRow[])[0]
            ?.ended_at ?? null,
        { timeout: 20_000, message: "Clock Out never set ended_at" },
      )
      .not.toBeNull();
    const [closed] = (await restSelect(tech, `job_time_entries?select=${ENTRY_COLS}&id=eq.${entry!.id}`)) as TimeEntryRow[];
    expect(closed.duration_minutes, "the generated duration did not materialise").not.toBeNull();
    expect(closed.duration_minutes!).toBeGreaterThanOrEqual(0);
    await expect(stopItem.getByRole("button", { name: "Clock In", exact: true })).toBeVisible({ timeout: 20_000 });
  });

  // Both places a technician starts a clock re-read the job first and refuse a
  // trashed, completed or cancelled one (src/lib/job-clock.ts). This test has
  // no marker on purpose: it is the only guard on those refusals and on the
  // rule that keeps a running clock stoppable, so reverting any of them has to
  // fail it outright. The trashed job's linked visit, still a known bug, is in
  // the next test.
  test("a job trashed or closed while the technician has it open: the stale job tab and the stale route stop refuse Clock In, and a running clock can still be stopped", async ({
    signedIn,
    signedInAsTech,
  }, testInfo) => {
    test.setTimeout(300_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn, signedInAsTech);
    const TAG = tagFor(testInfo);
    const today = localDate(0);

    const me = await profileOf(signedIn, "tech");
    const customer = await seedCustomer(signedIn, TAG);
    const property = await seedProperty(signedIn, customer.id, TAG);

    const tech = signedInAsTech;
    await ensureTechClockFree(tech, me);
    const entriesFor = async (jobId: string) =>
      (await restSelect(signedIn, `job_time_entries?select=${ENTRY_COLS}&job_id=eq.${jobId}`)) as TimeEntryRow[];
    const barClockIn = () => bottomBar(tech).getByRole("button", { name: "Clock In", exact: true });
    const barClockOut = () => bottomBar(tech).getByRole("button", { name: "Clock Out", exact: true });

    // The office completes a job, proved by the row count for the reason
    // trashJob gives.
    const completeJob = async (jobId: string) => {
      const res = await restWrite(signedIn, "PATCH", `jobs?id=eq.${jobId}&select=id`, { status: "complete" });
      expect(res.status, `could not complete the job: ${res.status} ${res.text.slice(0, 200)}`).toBeLessThan(300);
      expect(
        ((res.json as unknown[] | null) ?? []).length,
        "the status write matched no rows, so the job is still open",
      ).toBe(1);
    };

    // Every clock-in the tech's browser sends, from either surface. A refusal
    // has to come before the insert, so a refused tap sends nothing at all.
    const clockPosts: string[] = [];
    const countClockPost = (req: Request) => {
      if (req.method() === "POST" && /\/rest\/v1\/job_time_entries(\?|$)/.test(req.url())) clockPosts.push(req.url());
    };
    tech.on("request", countClockPost);

    /* ── 1. The job tab is open when the office trashes the job ── */
    const trashed = await seedJob(
      signedIn,
      {
        title: `${TAG} job trashed under the tech's clock`,
        customer_id: customer.id,
        property_id: property.id,
        status: "scheduled",
        scheduled_date: today,
        assigned_agent_id: me.user_id,
        job_type: "repair",
        route_order: 100001,
      },
      property.id,
    );
    const jobStop = () =>
      vis(tech.getByRole("button", { name: new RegExp(escapeRe(customer.name)) })).filter({ hasText: "repair" });

    // Keep the route read as the phone loaded it, before the office trashes the
    // job: part 2 replays it.
    let staleExtras: string | null = null;
    const captureExtras = async (res: PwResponse) => {
      const u = res.url();
      if (!isGet(res) || !/\/rest\/v1\/jobs\?/.test(u) || !u.includes("assigned_agent_id=")) return;
      const body = await res.text().catch(() => null);
      if (body && body.includes(trashed.id)) staleExtras = body;
    };
    tech.on("response", captureExtras);
    await tech.goto("/my-routes");
    await settle(tech);
    await expect(jobStop().first(), "control: the job is on the route before it is trashed").toBeVisible({
      timeout: 30_000,
    });
    await expect.poll(() => staleExtras !== null, { timeout: 15_000 }).toBe(true);
    tech.off("response", captureExtras);

    await tech.goto(`/jobs/${trashed.id}`);
    await jobPageReady(tech);
    await expect(barClockIn(), "control: the bottom bar offers Clock In on a live job").toBeEnabled({ timeout: 20_000 });

    await trashJob(signedIn, trashed.id);
    await barClockIn().click();
    await expect(
      tech.getByText("Can't clock in on this job").first(),
      "the stale job tab's Clock In did not refuse a job that is in the trash",
    ).toBeVisible({ timeout: 15_000 });
    // The toast's sentence, not the trash banner the refusal's refetch brings up.
    await expect(tech.getByText("It has to be restored before time can be logged against it.").first()).toBeVisible();
    expect(clockPosts, "the stale job tab sent a clock-in for a job that is in the trash").toEqual([]);
    expect(
      (await entriesFor(trashed.id)).map((e) => e.id),
      "the stale job tab clocked payroll time onto a job that is in the trash",
    ).toEqual([]);

    /* ── 2. A phone still holding the pre-trash route taps the stop's clock ── */
    expect(staleExtras, "the pre-trash route read was never captured").not.toBeNull();
    const staleMatcher = (url: URL) => url.pathname.endsWith("/rest/v1/jobs") && url.searchParams.has("assigned_agent_id");
    const serveStale = async (route: Route) =>
      route.request().method() === "GET"
        ? route.fulfill({ status: 200, contentType: "application/json", body: staleExtras! })
        : route.fallback();
    await tech.route(staleMatcher, serveStale);
    try {
      await tech.goto("/my-routes");
      await settle(tech);
      const staleStop = jobStop().first();
      await expect(staleStop, "the stale route did not render the job stop").toBeVisible({ timeout: 30_000 });
      const staleClock = staleStop.locator("xpath=../..").getByRole("button", { name: "Clock In", exact: true });
      await expect(staleClock).toBeEnabled({ timeout: 20_000 });
      await staleClock.click();
      await expect(
        tech.getByText("Can't clock in on this job").first(),
        "JobClockControl did not refuse a clock-in on a trashed job",
      ).toBeVisible({ timeout: 20_000 });
    } finally {
      await tech.unroute(staleMatcher, serveStale);
    }
    expect(clockPosts, "the stale route stop sent a clock-in for a job that is in the trash").toEqual([]);
    expect((await entriesFor(trashed.id)).map((e) => e.id), "the route stop clocked time onto a trashed job").toEqual([]);

    /* ── 3. The job tab is open when the office completes the job ── */
    // Three days out, so it is never a stop on today's route.
    const completed = await seedJob(
      signedIn,
      {
        title: `${TAG} job completed under the tech's clock`,
        customer_id: customer.id,
        property_id: property.id,
        status: "scheduled",
        scheduled_date: localDate(3),
        assigned_agent_id: me.user_id,
      },
      property.id,
    );
    await tech.goto(`/jobs/${completed.id}`);
    await jobPageReady(tech);
    await expect(barClockIn(), "control: the bottom bar offers Clock In on a scheduled job").toBeEnabled({
      timeout: 20_000,
    });

    await completeJob(completed.id);
    await barClockIn().click();
    await expect(
      tech.getByText("Can't clock in on this job").first(),
      "the stale job tab's Clock In did not refuse a job the office has completed",
    ).toBeVisible({ timeout: 15_000 });
    await expect(tech.getByText(/marked Complete\. The office has to reopen it/).first()).toBeVisible();
    expect(clockPosts, "the stale job tab sent a clock-in for a completed job").toEqual([]);
    expect(
      (await entriesFor(completed.id)).map((e) => e.id),
      "the stale job tab clocked payroll time onto a completed job",
    ).toEqual([]);

    /* ── 4. A clock already running when the office completes the job ── */
    tech.off("request", countClockPost);
    const running = await seedJob(
      signedIn,
      {
        title: `${TAG} job completed while the clock runs`,
        customer_id: customer.id,
        property_id: property.id,
        status: "scheduled",
        scheduled_date: localDate(3),
        assigned_agent_id: me.user_id,
      },
      property.id,
    );
    try {
      await tech.goto(`/jobs/${running.id}`);
      await jobPageReady(tech);
      await expect(barClockIn()).toBeEnabled({ timeout: 20_000 });
      await barClockIn().click();
      await expect(barClockOut(), "Clock In on the bottom bar did not start the clock").toBeVisible({ timeout: 20_000 });
      await expect
        .poll(async () => (await entriesFor(running.id)).filter((e) => e.ended_at === null).length, {
          timeout: 20_000,
          message: "Clock In on the bottom bar wrote no open job_time_entries row",
        })
        .toBe(1);

      await completeJob(running.id);
      await tech.reload();
      await jobPageReady(tech);
      await expect(
        barClockOut(),
        "a clock running on a job the office then completed has no Clock Out, so the tech cannot stop it",
      ).toBeVisible({ timeout: 20_000 });
      await expect(barClockOut()).toBeEnabled();
      await barClockOut().click();
      await expect
        .poll(async () => (await entriesFor(running.id)).filter((e) => e.ended_at === null).length, {
          timeout: 20_000,
          message: "Clock Out on a completed job never set ended_at",
        })
        .toBe(0);
      // Stopped, the completed job takes no new time.
      await expect(barClockOut()).toHaveCount(0, { timeout: 20_000 });
      await expect(barClockIn(), "a completed job offers Clock In again once its clock is stopped").toHaveCount(0);
    } finally {
      // Never leave the tech on the clock: the next test in this file needs it.
      await restWrite(signedIn, "PATCH", `job_time_entries?job_id=eq.${running.id}&ended_at=is.null`, {
        ended_at: new Date().toISOString(),
      });
    }
  });

  test("a job trashed while the technician has it open: it leaves today's route, and so does its linked visit", async ({
    signedIn,
    signedInAsTech,
  }, testInfo) => {
    test.fail(
      test.info().project.name === "mobile",
      "Known bug T-jobs-field-schedule-photos-24, S-chain-trash-fence-route-clock: a trashed job's linked visit stays on today's route",
    );
    test.setTimeout(300_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn, signedInAsTech);
    const TAG = tagFor(testInfo);
    const today = localDate(0);

    const me = await profileOf(signedIn, "tech");
    const customer = await seedCustomer(signedIn, TAG);
    const property = await seedProperty(signedIn, customer.id, TAG);
    const job = await seedJob(
      signedIn,
      {
        title: `${TAG} job trashed under the tech`,
        customer_id: customer.id,
        property_id: property.id,
        status: "scheduled",
        scheduled_date: today,
        assigned_agent_id: me.user_id,
        job_type: "repair",
        route_order: 100001,
      },
      property.id,
    );
    await seedVisit(signedIn, {
      property_id: property.id,
      agent_id: me.user_id,
      scheduled_date: today,
      status: "scheduled",
      visit_type: "one_off",
      job_id: job.id,
      title: `${TAG} visit for the trashed job`,
    });

    const tech = signedInAsTech;
    const stopRows = () => vis(tech.getByRole("button", { name: new RegExp(escapeRe(customer.name)) }));
    const jobStop = () => stopRows().filter({ hasText: "repair" });

    await tech.goto("/my-routes");
    await settle(tech);
    await expect(jobStop().first(), "control: the job is on the route before it is trashed").toBeVisible({
      timeout: 30_000,
    });
    await expect(stopRows().filter({ hasNotText: "repair" }).first(), "control: the linked visit is on the route").toBeVisible();

    await trashJob(signedIn, job.id);

    /* ── The route after the trash ── */
    await tech.goto("/my-routes");
    await settle(tech);
    await expect(
      tech.getByText(/Today's Stops \(\d+\)|No stops scheduled for today\./).first(),
      "the route never finished loading",
    ).toBeVisible({ timeout: 30_000 });
    await expect(jobStop(), "a trashed job is still on the technician's route").toHaveCount(0, { timeout: 20_000 });
    await expect
      .soft(
        stopRows(),
        "the visit scheduled for the trashed job is still a stop on today's route — only the jobs branch filters deleted_at",
      )
      .toHaveCount(0, { timeout: 10_000 });
  });

  test("route reorder on My Routes: scoped PATCHes for jobs and work orders, and the new order is saved", async ({
    signedIn,
    signedInAsTech,
  }, testInfo) => {
    test.setTimeout(240_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn, signedInAsTech);
    const TAG = tagFor(testInfo);
    const today = localDate(0);

    const me = await profileOf(signedIn, "tech");
    // One customer per stop: the stop row prints the customer's name.
    const custA = await seedCustomer(signedIn, TAG, "Stop A");
    const custB = await seedCustomer(signedIn, TAG, "Stop B");
    const custC = await seedCustomer(signedIn, TAG, "Stop C");
    const jobA = await seedJob(signedIn, {
      title: `${TAG} reorder job A`,
      customer_id: custA.id,
      status: "scheduled",
      scheduled_date: today,
      assigned_agent_id: me.user_id,
      route_order: 100001,
    });
    const jobB = await seedJob(signedIn, {
      title: `${TAG} reorder job B`,
      customer_id: custB.id,
      status: "scheduled",
      scheduled_date: today,
      assigned_agent_id: me.user_id,
      route_order: 100002,
    });
    const wo = await seedWorkOrder(signedIn, {
      title: `${TAG} reorder work order`,
      customer_id: custC.id,
      status: "scheduled",
      scheduled_date: today,
      assigned_to: me.user_id,
      route_order: 100003,
    });

    const tech = signedInAsTech;
    const row = (name: string) => vis(tech.getByRole("button", { name: new RegExp(escapeRe(name)) })).first();
    const handle = (name: string) => row(name).locator("xpath=preceding-sibling::button[@aria-label='Reorder stop'][1]");

    await tech.goto("/my-routes");
    await settle(tech);
    await expect(row(custC.name), "the tagged work order is not on the technician's route").toBeVisible({ timeout: 30_000 });
    await expect(row(custA.name)).toBeVisible();
    await expect(row(custB.name)).toBeVisible();
    expect(await yOf(row(custA.name)), "control: job A is above the work order before the drag").toBeLessThan(
      await yOf(row(custC.name)),
    );

    const patches = await interceptRouteOrderPatches(tech, new Set([jobA.id, jobB.id, wo.id]));
    try {
      // The last tagged stop onto the first tagged stop.
      await dragHandle(tech, handle(custC.name), handle(custA.name));

      await expect
        .poll(() => patches.list.some((p) => p.table === "work_orders" && p.url.includes(`id=eq.${wo.id}`)), {
          timeout: 20_000,
          message: "the drag never sent a route_order PATCH for the work order",
        })
        .toBe(true);
      const woPatch = patches.list.find((p) => p.table === "work_orders" && p.url.includes(`id=eq.${wo.id}`))!;
      const aPatch = patches.list.find((p) => p.table === "jobs" && p.url.includes(`id=eq.${jobA.id}`));
      const bPatch = patches.list.find((p) => p.table === "jobs" && p.url.includes(`id=eq.${jobB.id}`));
      expect(aPatch, "no route_order PATCH for job A").toBeTruthy();
      expect(bPatch, "no route_order PATCH for job B").toBeTruthy();

      // Bodies: just the new index, in the new order.
      for (const p of [woPatch, aPatch!, bPatch!]) expect(Object.keys(p.body)).toEqual(["route_order"]);
      expect(woPatch.body.route_order as number).toBeLessThan(aPatch!.body.route_order as number);
      expect(aPatch!.body.route_order as number).toBeLessThan(bPatch!.body.route_order as number);

      // MyRoutes scopes every write to the tech, the day, and (for jobs) the live row.
      expect(aPatch!.url).toContain(`assigned_agent_id=eq.${me.user_id}`);
      expect(aPatch!.url).toContain(`scheduled_date=eq.${today}`);
      expect(aPatch!.url).toContain("deleted_at=is.null");
      expect(woPatch.url).toContain(`assigned_to=eq.${me.user_id}`);
      expect(woPatch.url).toContain(`scheduled_date=eq.${today}`);

      // The new order is on screen, with no failure reported.
      await expect
        .poll(async () => (await yOf(row(custC.name))) < (await yOf(row(custA.name))), { timeout: 10_000 })
        .toBe(true);
      await expect(tech.getByText("Couldn't save new order"), "My Routes reported the reorder as failed").toHaveCount(0);
    } finally {
      await patches.stop();
    }

    // The database holds the new order, and a reload shows it.
    const readOrder = async () => {
      const [woRow] = (await restSelect(signedIn, `work_orders?select=id,route_order&id=eq.${wo.id}`)) as WorkOrderRow[];
      return {
        wo: woRow?.route_order ?? null,
        a: (await jobById(signedIn, jobA.id))?.route_order ?? null,
        b: (await jobById(signedIn, jobB.id))?.route_order ?? null,
      };
    };
    await expect
      .poll(async () => {
        const o = await readOrder();
        return o.wo !== null && o.a !== null && o.b !== null && o.wo < o.a && o.a < o.b;
      }, { timeout: 20_000, message: "the technician's reorder did not reach route_order in the database" })
      .toBe(true);
    await tech.reload();
    await settle(tech);
    await expect(row(custC.name)).toBeVisible({ timeout: 30_000 });
    expect(await yOf(row(custC.name)), "after a reload the work order is no longer ahead of job A").toBeLessThan(
      await yOf(row(custA.name)),
    );
    expect(await yOf(row(custA.name)), "after a reload job A is no longer ahead of job B").toBeLessThan(await yOf(row(custB.name)));
  });

  test("phone job bars and notes: owner's bottom bar and header menu, the covered tab bar, and who may delete a note", async ({
    signedIn,
    signedInAsManager,
    signedInAsTech,
  }, testInfo) => {
    test.setTimeout(300_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn, signedInAsManager, signedInAsTech);
    const page = signedIn;
    const TAG = tagFor(testInfo);

    const owner = await profileOf(page, "owner");
    const customer = await seedCustomer(page, TAG);
    const property = await seedProperty(page, customer.id, TAG);
    const job = await seedJob(
      page,
      {
        title: `${TAG} phone job`,
        customer_id: customer.id,
        property_id: property.id,
        status: "scheduled",
        scheduled_date: localDate(6),
      },
      property.id,
    );
    const ownerOpen = (await restSelect(
      page,
      `job_time_entries?select=id&agent_id=in.(${[...new Set(idsOf(owner))].join(",")})&ended_at=is.null`,
    )) as unknown[];

    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);

    /* ── The fixed bottom bar ── */
    const bar = bottomBar(page);
    await expect(bar).toBeVisible();
    if (ownerOpen.length === 0) {
      // Not pressed: nobody is put on the clock by this test.
      await expect(bar.getByRole("button", { name: "Clock In", exact: true }), "Clock In is not the bottom bar's primary action").toBeVisible();
    } else {
      testInfo.annotations.push({
        type: "note",
        description: "The owner already has a running clock elsewhere, so the bar's primary slot is not Clock In here.",
      });
    }
    await bar.getByRole("button", { name: "More actions", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Create Invoice" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Schedule Visit" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Edit Job" })).toBeVisible();
    await page.keyboard.press("Escape");
    // The bar's menu animates out; until it is gone its items (Schedule Visit,
    // Edit Job, ...) are still menuitems and would be read as the header's.
    await expect(page.getByRole("menu")).toHaveCount(0);

    // The bar sits over MobileTabBar: at the tab bar's centre, the bar is hit.
    const hit = await tabBar(page).evaluate((nav) => {
      const r = nav.getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const barEl = document.querySelector('[aria-label="More actions"]')?.parentElement ?? null;
      return { inBar: !!el && !!barEl && barEl.contains(el), inNav: !!el && nav.contains(el) };
    });
    expect(hit.inBar, `the job bottom bar does not cover the tab bar (${JSON.stringify(hit)})`).toBe(true);
    expect(hit.inNav).toBe(false);

    /* ── The header More menu ── */
    await vis(page.locator("main").getByRole("button", { name: "More", exact: true })).first().click();
    const headerMenu = page.getByRole("menu");
    await expect(headerMenu).toHaveCount(1);
    await expect(headerMenu.getByRole("menuitem").first()).toBeVisible();
    const labels = (await headerMenu.getByRole("menuitem").allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    expect(labels.slice(0, 2), "the phone header menu does not lead with Edit Job and Schedule Visit").toEqual([
      "Edit Job",
      "Schedule Visit",
    ]);
    await page.getByRole("menuitem", { name: "Schedule Visit" }).click();
    const dialog = page.getByRole("dialog").filter({ hasText: "Schedule a visit" });
    await expect(dialog).toBeVisible();
    // Measure the settled layout, not a frame of the dialog's zoom-in.
    await dialog.evaluate((el) =>
      Promise.race([
        Promise.all(
          el
            .getAnimations({ subtree: true })
            .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
            .map((a) => a.finished.catch(() => undefined)),
        ),
        new Promise((resolve) => setTimeout(resolve, 3_000)),
      ]),
    );
    // The dialog as a whole: the fixed-width line-item grid that used to
    // stretch it past the phone is gone, and nothing else may take its place.
    const width = await dialog.evaluate((el) => ({
      scroll: el.scrollWidth,
      client: el.clientWidth,
      right: Math.round(el.getBoundingClientRect().right),
      viewport: window.innerWidth,
    }));
    expect
      .soft(
        width.scroll <= width.client + 1 && width.right <= width.viewport + 1,
        `the Schedule Visit dialog is wider than the phone (${JSON.stringify(width)})`,
      )
      .toBe(true);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    // No rename and no history on a phone.
    await expect(vis(page.getByRole("button", { name: "Edit job title" }))).toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: "Job history" }))).toHaveCount(0);

    /* ── Notes render inline below lg ── */
    const addNote = vis(page.getByRole("button", { name: "Add note" }));
    await expect(addNote).toHaveCount(1);
    await expect(
      addNote.first().locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' lg:hidden ')]"),
      "the notes shown on a phone are not the inline copy of the rail",
    ).toHaveCount(1);

    const body = `${TAG} note left by the owner`;
    await addNote.first().click();
    await vis(page.getByPlaceholder("Leave an internal note...")).first().fill(body);
    await vis(page.getByRole("button", { name: "Save", exact: true })).first().click();
    let noteId = "";
    await expect
      .poll(
        async () => {
          const rows = (await restSelect(
            page,
            `job_notes?select=id,user_id&job_id=eq.${job.id}&body=eq.${encodeURIComponent(body)}`,
          )) as Array<{ id: string; user_id: string }>;
          noteId = rows[0]?.id ?? "";
          return rows.length;
        },
        { timeout: 20_000, message: "the owner's note never reached job_notes" },
      )
      .toBe(1);
    await expect(vis(page.getByText(body, { exact: true })).first()).toBeVisible();
    const noteCount = async () =>
      ((await restSelect(page, `job_notes?select=id&id=eq.${noteId}`)) as unknown[]).length;

    /* ── The technician: sees it, may not delete it ── */
    const tech = signedInAsTech;
    await tech.goto(`/jobs/${job.id}`);
    await jobPageReady(tech);
    await expect(vis(tech.getByText(body, { exact: true })).first()).toBeVisible({ timeout: 20_000 });
    await expect(vis(tech.getByRole("button", { name: "Delete note" })), "a technician is offered delete on the owner's note").toHaveCount(0);
    const refused = await restWrite(tech, "DELETE", `job_notes?id=eq.${noteId}`);
    expect(refused.status, `unexpected transport failure: ${refused.text.slice(0, 200)}`).toBeLessThan(300);
    expect(Array.isArray(refused.json) ? (refused.json as unknown[]).length : 0, "a technician deleted the owner's note").toBe(0);
    expect(await noteCount(), "the owner's note is gone after a technician's DELETE").toBe(1);

    /* ── The manager (dispatcher): may delete it ── */
    const mgr = signedInAsManager;
    await mgr.goto(`/jobs/${job.id}`);
    await jobPageReady(mgr);
    await expect(vis(mgr.getByText(body, { exact: true })).first()).toBeVisible({ timeout: 20_000 });
    const del = vis(mgr.getByRole("button", { name: "Delete note" }));
    await expect(del, "a dispatcher is not offered delete on the owner's note").toHaveCount(1);
    await del.first().click();
    await expect(vis(mgr.getByText(body, { exact: true }))).toHaveCount(0, { timeout: 20_000 });
    await expect
      .poll(noteCount, { timeout: 20_000, message: "the note left the dispatcher's screen but not the database" })
      .toBe(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 3. Both layouts: job photos, and what a technician gets on jobs
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("both layouts", () => {
  test("job photos: a JPEG and an MP4 in the tenant folder, a failed gallery read, and the lightbox", async ({
    signedIn,
  }, testInfo) => {
    test.setTimeout(360_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn);
    const page = signedIn;
    const TAG = tagFor(testInfo);

    const owner = await profileOf(page, "owner");
    const ownerIds = idsOf(owner);
    expect(owner.company_id, "the owner profile has no company_id").toBeTruthy();
    const companyId = owner.company_id!;
    const customer = await seedCustomer(page, TAG);
    const property = await seedProperty(page, customer.id, TAG);
    const job = await seedJob(
      page,
      { title: `${TAG} photo job`, customer_id: customer.id, property_id: property.id, status: "scheduled" },
      property.id,
    );

    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);

    const upload = page.locator('input[type="file"][multiple]');
    await expect(upload).toHaveCount(1);
    await expect(upload).toHaveAttribute("accept", "image/*,video/*");
    const card = upload.locator("xpath=..");
    await expect(card.getByRole("heading", { name: /^Photos/ })).toBeVisible();

    // The camera input: capture=environment, with its button only on a phone.
    const camera = page.locator('input[type="file"][capture="environment"]');
    await expect(camera).toHaveCount(1);
    await expect(camera).toHaveAttribute("accept", "image/*");
    await expect(vis(card.getByRole("button", { name: "Camera" }))).toHaveCount(isPhone(page) ? 1 : 0);
    await expect(card.getByText("No photos yet.")).toBeVisible();

    /* ── Upload ── */
    await upload.setInputFiles([
      { name: `${TAG}.jpg`, mimeType: "image/jpeg", buffer: uniqueJpeg(TAG) },
      { name: `${TAG}.mp4`, mimeType: "video/mp4", buffer: uniqueMp4(TAG) },
    ]);
    let rows: PhotoRow[] = [];
    await expect
      .poll(
        async () => {
          rows = (await restSelect(
            page,
            `visit_photos?select=id,job_id,property_id,media_type,storage_path,taken_by&job_id=eq.${job.id}`,
          )) as PhotoRow[];
          return rows.length;
        },
        { timeout: 120_000, message: "the two uploads never both reached visit_photos" },
      )
      .toBe(2);
    const photo = rows.find((r) => r.media_type === "photo");
    const video = rows.find((r) => r.media_type === "video");
    expect(photo, "the JPEG was not stored as media_type photo").toBeTruthy();
    expect(video, "the MP4 was not stored as media_type video").toBeTruthy();
    for (const r of [photo!, video!]) {
      expect(r.job_id).toBe(job.id);
      expect(r.property_id).toBe(property.id);
      expect(ownerIds).toContain(r.taken_by);
      // Storage RLS fences the bucket on the first path segment being the tenant.
      expect(r.storage_path).toBe(
        `location-photos/${companyId}/${property.id}/${r.id}.${r.media_type === "video" ? "mp4" : "jpg"}`,
      );
      const object = await storageFetch(
        page,
        "GET",
        `object/authenticated/location-photos/${r.storage_path.replace(/^location-photos\//, "")}`,
      );
      expect(object.status, `the ${r.media_type} row exists but its object is not in storage`).toBe(200);
    }
    const thumbs = card.locator("div.grid > button");
    await expect(thumbs).toHaveCount(2, { timeout: 30_000 });

    /* ── A gallery read that fails ── */
    const PHOTOS_URL = /\/rest\/v1\/location_photos\?/;
    let stubHits = 0;
    const failGallery = async (route: Route) => {
      if (route.request().method() !== "GET" || !route.request().url().includes(`job_id=eq.${job.id}`)) {
        return route.fallback();
      }
      stubHits += 1;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: "XX000", message: "E2E stubbed gallery failure", details: null, hint: null }),
      });
    };
    await page.route(PHOTOS_URL, failGallery);
    try {
      await page.reload();
      await jobPageReady(page);
      await expect.poll(() => stubHits, { timeout: 30_000 }).toBeGreaterThan(0);
      await expect
        .soft(
          vis(page.getByText("No photos yet.")),
          "the gallery read failed and the job says 'No photos yet.' — a failed read looks exactly like an empty gallery",
        )
        .toHaveCount(0, { timeout: 20_000 });
      await expect
        .soft(
          vis(card.getByText(/couldn.t load|failed to load|error/i)).first(),
          "the failed gallery read shows no error state",
        )
        .toBeVisible({ timeout: 3_000 });
    } finally {
      await page.unroute(PHOTOS_URL, failGallery);
    }
    await page.reload();
    await jobPageReady(page);
    await expect(thumbs).toHaveCount(2, { timeout: 30_000 });

    /* ── The lightbox ── */
    const lightbox = page.getByRole("dialog");
    const openThumb = async (i: number): Promise<"photo" | "video"> => {
      await thumbs.nth(i).click();
      await expect(lightbox).toBeVisible();
      await expect(lightbox.getByText("Tags", { exact: true })).toBeVisible();
      return (await lightbox.locator("video").count()) > 0 ? "video" : "photo";
    };
    const closeLightbox = async () => {
      await page.keyboard.press("Escape");
      await expect(lightbox).toBeHidden();
    };

    let photoIndex = 1;
    if ((await openThumb(0)) === "photo") {
      photoIndex = 0;
      await closeLightbox();
      expect(await openThumb(1), "neither gallery item opened as a video").toBe("video");
    }
    // The video: the same toolbar a photo gets would be the only way to
    // download or delete it from the job.
    await expect
      .soft(
        lightbox.getByRole("button", { name: "Download" }),
        "a video attached to the job cannot be downloaded from the job page — the toolbar renders for photos only",
      )
      .toBeVisible({ timeout: 3_000 });
    await expect
      .soft(
        lightbox.getByRole("button", { name: "Delete", exact: true }),
        "a video attached to the job cannot be deleted from the job page — the toolbar renders for photos only",
      )
      .toBeVisible({ timeout: 3_000 });
    await closeLightbox();

    expect(await openThumb(photoIndex)).toBe("photo");
    const photoState = async (): Promise<PhotoState | undefined> =>
      ((await restSelect(
        page,
        `location_photos?select=id,category,caption,deleted_at&id=eq.${photo!.id}`,
      )) as PhotoState[])[0];

    // Tag.
    await lightbox.getByRole("button", { name: "+ Before" }).click();
    await expect.poll(async () => (await photoState())?.category ?? null, { timeout: 20_000 }).toBe("before");

    // Caption.
    const caption = `${TAG} caption`;
    await lightbox.getByRole("button", { name: "Edit", exact: true }).click();
    await lightbox.getByPlaceholder(/^Add a description/).fill(caption);
    await lightbox.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await photoState())?.caption ?? null, { timeout: 20_000 }).toBe(caption);
    await expect(lightbox.getByText(caption, { exact: true })).toBeVisible();

    // Comment: add, then delete.
    const comment = `${TAG} comment`;
    const commentRows = async () =>
      (await restSelect(
        page,
        `photo_comments?select=id,photo_id,user_id,body&photo_id=eq.${photo!.id}&body=eq.${encodeURIComponent(comment)}`,
      )) as Array<{ id: string; photo_id: string; user_id: string; body: string }>;
    await lightbox.getByPlaceholder(/^Add a comment/).fill(comment);
    await lightbox.getByRole("button", { name: "Post comment" }).click();
    await expect(lightbox.getByText(comment, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect.poll(async () => (await commentRows()).length, { timeout: 20_000 }).toBe(1);
    expect(ownerIds).toContain((await commentRows())[0].user_id);
    await lightbox.getByRole("button", { name: "Delete comment" }).click();
    await expect(lightbox.getByText(comment, { exact: true })).toHaveCount(0);
    await expect.poll(async () => (await commentRows()).length, { timeout: 20_000 }).toBe(0);

    // New Task: nothing links a task to a photo, so the lightbox offers none.
    await expect(lightbox.getByRole("button", { name: "New Task" }), "the lightbox offers a New Task that creates nothing").toHaveCount(0);

    // Download: the plain anchor path (Web Share would open an OS sheet).
    await page.evaluate(() => {
      for (const key of ["share", "canShare"]) {
        try {
          Object.defineProperty(navigator, key, { value: undefined, configurable: true });
        } catch {
          // Not redefinable on this engine; the anchor fallback still runs.
        }
      }
    });
    const downloadButton = lightbox.getByRole("button", { name: "Download" });
    await downloadButton.hover();
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 30_000 }),
      downloadButton.click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.jpg$/i);
    const savedTo = await download.path();
    expect(statSync(savedTo).size, "the downloaded photo is empty").toBeGreaterThan(0);

    // Delete, then Undo.
    page.once("dialog", (d) => void d.accept());
    const deleteButton = lightbox.getByRole("button", { name: "Delete", exact: true });
    await deleteButton.hover();
    await deleteButton.click();
    await expect.poll(async () => (await photoState())?.deleted_at ?? null, { timeout: 20_000 }).not.toBeNull();
    await expect(lightbox).toBeHidden();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await photoState())?.deleted_at ?? null, { timeout: 20_000 }).toBeNull();
    await expect(thumbs).toHaveCount(2, { timeout: 30_000 });
  });

  // The read-only status and the missing Edit Job for a technician are asserted
  // in jobs.spec.ts ("technician on a job"); the /jobs/new?edit= editor a
  // technician can still open is asserted in jobs-office.spec.ts.
  test("what a technician gets on jobs: the Jobs list, Schedule Visit and Create Similar Job, and no Create Invoice", async ({
    signedIn,
    signedInAsTech,
  }, testInfo) => {
    test.setTimeout(240_000);
    adoptCleanupPage(signedIn);
    await fenceFunctions(signedIn, signedInAsTech);
    const TAG = tagFor(testInfo);

    const customer = await seedCustomer(signedIn, TAG);
    const title = `${TAG} tenant job`;
    // Not assigned to the tech: it proves the list is tenant-wide.
    const job = await seedJob(signedIn, {
      title,
      customer_id: customer.id,
      status: "scheduled",
      scheduled_date: localDate(5),
    });

    const tech = signedInAsTech;
    await tech.goto("/my-routes");
    await settle(tech);

    if (isPhone(tech)) {
      const nav = tabBar(tech);
      await nav.getByRole("button", { name: "More", exact: true }).click();
      await nav.getByRole("button", { name: "Jobs", exact: true }).click();
      await expect(tech).toHaveURL(/\/jobs$/, { timeout: 20_000 });
      await settle(tech);
      await searchJobs(tech, title);
      await expect(
        vis(tech.getByText(title, { exact: true })).first(),
        "More > Jobs does not list a job that is not the technician's",
      ).toBeVisible({ timeout: 20_000 });
    } else {
      const sidebar = tech.locator("aside");
      await expect(vis(sidebar.getByRole("link", { name: "Work Orders", exact: true })).first(), "control: the sidebar rendered").toBeVisible({
        timeout: 20_000,
      });
      await expect(sidebar.getByRole("link", { name: "Jobs", exact: true }), "the desktop sidebar offers Jobs to a technician").toHaveCount(0);
    }

    /* ── The job page ── */
    await tech.goto(`/jobs/${job.id}`);
    await jobPageReady(tech);
    await expect(vis(tech.getByRole("button", { name: "Schedule Visit", exact: true })).first(), "Schedule Visit is not offered").toBeVisible();

    await vis(tech.locator("main").getByRole("button", { name: "More", exact: true })).first().click();
    await expect(tech.getByRole("menuitem").first()).toBeVisible();
    const labels = (await tech.getByRole("menuitem").allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    expect(labels, "Create Similar Job is not offered").toContain("Create Similar Job");
    if (isPhone(tech)) expect(labels, "the phone menu does not offer Schedule Visit").toContain("Schedule Visit");
    await tech.keyboard.press("Escape");
    await expect(tech.getByRole("menu")).toHaveCount(0);

    /* ── Create Invoice ── */
    if (!isPhone(tech)) {
      const offered = vis(tech.getByRole("button", { name: "Create Invoice", exact: true }));
      const count = await offered.count();
      expect.soft(count, "Create Invoice is offered to a technician, whom /invoices/new always sends to /home").toBe(0);
      if (count > 0) {
        await offered.first().click();
        await expect(tech, "Create Invoice did not bounce a technician to /home").toHaveURL(/\/home(\?|$)/, {
          timeout: 20_000,
        });
      }
    } else {
      const bar = bottomBar(tech);
      await expect(bar).toBeVisible();
      const primary = await vis(bar.getByRole("button", { name: "Create Invoice", exact: true })).count();
      await bar.getByRole("button", { name: "More actions", exact: true }).click();
      await expect(tech.getByRole("menuitem").first()).toBeVisible();
      const inMenu = tech.getByRole("menuitem", { name: "Create Invoice", exact: true });
      const menuCount = await inMenu.count();
      expect
        .soft(primary + menuCount, "the phone bottom bar offers Create Invoice to a technician, whom /invoices/new sends to /home")
        .toBe(0);
      if (menuCount > 0) {
        await inMenu.click();
        await expect(tech, "Create Invoice did not bounce a technician to /home").toHaveURL(/\/home(\?|$)/, {
          timeout: 20_000,
        });
      } else {
        await tech.keyboard.press("Escape");
      }
    }
  });
});
