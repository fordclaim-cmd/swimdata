import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  Dialog,
  Locator,
  Page,
  Request as PwRequest,
  Response as PwResponse,
  Route,
  TestInfo,
} from "@playwright/test";
import {
  test,
  expect,
  extendExpiredTrial,
  getCreds,
  hasCreds,
  login,
  type TestRole,
} from "./fixtures/auth";
import { invokeFunction, projectUrl, restSelect, restWrite } from "./fixtures/api";
import { canonicalWorkOrderType } from "../supabase/functions/_shared/work-order-types";
import { settle } from "./fixtures/network";

/**
 * Work orders, end to end: the list (badges, filters, search, sort, stats,
 * export), bulk archive / reactivate / delete, the New Work Order form (picker,
 * Add new property, inline address fix, schedule, tech, custom fields),
 * creating one from a lead or a client on a phone, the detail page (edit,
 * location editor, status, triage, archive, assign, delete, notes, custom
 * fields, photos, contact links, print), the phone surfaces, what a technician
 * and a manager are offered, and the homeowner's portal service request.
 *
 * Every test drives the screen the way the office or a tech does and then reads
 * the ROW back through PostgREST with a real session. A toast is never taken as
 * evidence that anything was written.
 *
 * ── KNOWN BUGS ───────────────────────────────────────────────────────────────
 * Every test asserts the CORRECT product behaviour. Tests marked
 * `test.fail(...)` fail today because of a known bug listed, by the claim id in
 * the marker, in docs/e2e-known-bugs-2026-09-16.md. When the bug is fixed the
 * test reports "expected to fail, but passed": take the marker off then.
 * Checks on a defect use `expect.soft` and carry a sentence naming the source
 * line responsible, so one defect does not hide the next one in the same flow.
 * Hard `expect`s are preconditions and behaviour nobody disputes.
 *
 * ── SHARED TENANT RULES THIS FILE KEEPS ──────────────────────────────────────
 * - Every customer this file creates carries `E2E-WO-<project>-<run>` at the
 *   front of first_name (sync_customer_display_name rewrites `name`), and every
 *   work order carries the same tag in its title or description. Nothing is
 *   found by "first row"; nothing asserts a tenant-wide count. The list stats
 *   are recomputed from the very response the page received.
 * - Every row is registered for deletion the instant it exists and removed in
 *   the describe block's afterAll (or the file's), even when a test failed. A
 *   run that died is swept by the next one (rows older than two hours only, so
 *   a colleague's concurrent run of this spec is never touched).
 * - custom_field_definitions is NEVER written: an active required 'request'
 *   definition would block every other spec's work-order save. The definitions
 *   read and the values upsert are stubbed per page with page.route instead.
 * - At most four properties exist at once (one seeded, one made by Add new
 *   property, and two for the two-property client, removed when that test
 *   ends); 'Plan limit reached' skips rather than fails.
 * - Work orders assigned to the technician are dated 30+ days out, so nothing
 *   here lands on the tech's route for today.
 * - No outbound side effects: maps-api (autocomplete/geocode) answers from a
 *   fixture, and every messaging or Stripe-creating function is fulfilled
 *   locally and reported as a failure if any work-order screen calls it.
 *   client-portal create_request is called exactly once per run, for a
 *   customer whose email is on example.test.
 * - One zero-row write is stubbed here: 'a status change the database refuses
 *   is reported as refused' answers the status PATCH with 200 [], exactly what
 *   RLS gives a refused update. A read-only seat is no longer offered the
 *   status select, so roles-shell-dashboards-search.spec.ts can no longer drive
 *   that write; it still asserts what the seat is offered, and the phone
 *   sheet's missing Print.
 *
 * ── WHY THIS FILE SIGNS IN ITS OWN WAY ───────────────────────────────────────
 * The `signedIn*` fixtures log in once per TEST. Supabase rate-limits password
 * logins per IP, this file needs owner, manager and technician sessions across
 * ~35 tests in two projects, and other engineers' specs log in from the same
 * address at the same time. So each role signs in once per file through the
 * same `login()` the fixtures use, in a context carrying the project's device
 * settings. Playwright restarts the worker after every unexpected failure, so
 * the session is kept in a
 * 0600 file in the OS temp dir keyed to this runner process, and reused only
 * while its access token has 15+ minutes left (a context that would have to
 * refresh signs in again instead, so a rotated refresh token is never replayed).
 */

test.describe.configure({ timeout: 240_000 });

/* ══════════════════════════════════════════════════════════════════════════
 * Shapes
 * ══════════════════════════════════════════════════════════════════════════ */

type Role = Exclude<TestRole, "noConnect">;

interface Session {
  page: Page;
  userId: string;
}

interface CustomerRow {
  id: string;
  name: string;
  first_name: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  status: string;
  lead_pipeline_status: string | null;
}

interface PropertyRow {
  id: string;
  customer_id: string;
  nickname: string | null;
  line1: string;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  active: boolean;
}

interface WorkOrderRow {
  id: string;
  title: string;
  status: string;
  customer_id: string | null;
  property_id: string | null;
  location_override: Record<string, unknown> | null;
  scheduled_date: string | null;
  scheduled_time: string | null;
  assigned_to: string | null;
  created_by: string | null;
  description: string | null;
  work_order_type: string | null;
  triaged_at: string | null;
  triaged_by: string | null;
}

const WO_COLS =
  "id,title,status,customer_id,property_id,location_override,scheduled_date,scheduled_time," +
  "assigned_to,created_by,description,work_order_type,triaged_at,triaged_by";

interface Shared {
  tag: string;
  owner: Session;
  ownerName: string | null;
  /** An active client with an address, a phone, an email and (normally) one property. */
  client: CustomerRow;
  /** The client's property, or null when the tenant's plan pool cap refused it. */
  property: PropertyRow | null;
}

interface FieldDefinition {
  id: string;
  field_type: string;
  internal_name: string;
  display_name: string;
  description: string | null;
  is_required: boolean;
  default_value: string | null;
  options: string[] | null;
  applies_to_types: string[] | null;
  sort_order: number;
}

interface Stats {
  triaged: number;
  overdue: number;
  today: number;
  upcoming: number;
  unscheduled: number;
  past30: number;
  rate: string;
}

/* ══════════════════════════════════════════════════════════════════════════
 * Constants and small helpers
 * ══════════════════════════════════════════════════════════════════════════ */

/** Per worker. A restarted worker gets a new run code and seeds afresh. */
const RUN = Date.now().toString(36);

const DESKTOP_ONLY = "Desktop layout: covered in the chromium project";
const PHONE_ONLY = "Phone layout: covered in the mobile project";
const NO_TECH =
  "No technician account configured -- set E2E_TECH_EMAIL / E2E_TECH_PASSWORD and run e2e/provision-test-staff.sql";
const NO_MANAGER =
  "No manager account configured -- set E2E_MANAGER_EMAIL / E2E_MANAGER_PASSWORD and run e2e/provision-test-staff.sql";
const PLAN_LIMIT =
  "The tenant's plan pool cap refused a property insert (enforce_pool_limit); nothing to link a work order to";

const WORK_ORDERS_REST = /\/rest\/v1\/work_orders(\?|$)/;
const DEFS_REST = /\/rest\/v1\/custom_field_definitions(\?|$)/;
const VALUES_REST = /\/rest\/v1\/custom_field_values(\?|$)/;

const vis = (locator: Locator): Locator => locator.filter({ visible: true });
const phoneProject = (ti: TestInfo): boolean => (ti.project.use.viewport?.width ?? 1280) < 768;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const enc = encodeURIComponent;

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function daysAhead(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return ymd(d);
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function clientBody(tag: string, last: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    first_name: tag,
    last_name: last,
    name: `${tag} ${last}`,
    email: `${slug(`${tag}-${last}`)}@example.test`,
    status: "active",
    ...extra,
  };
}

function fakeDefinition(displayName: string, required: boolean): FieldDefinition {
  return {
    id: randomUUID(),
    field_type: "text",
    internal_name: `e2e_${RUN}`,
    display_name: displayName,
    description: null,
    is_required: required,
    default_value: null,
    options: null,
    applies_to_types: null,
    sort_order: 0,
  };
}

/** A write the app itself makes, awaited from before the click that causes it. */
function nextWrite(page: Page, table: string, method: string, timeout = 30_000): Promise<PwResponse | null> {
  const url = new RegExp(`/rest/v1/${table}(\\?|$)`);
  return page
    .waitForResponse((r) => r.request().method() === method && url.test(r.url()), { timeout })
    .catch(() => null);
}

async function workOrder(page: Page, id: string): Promise<WorkOrderRow | undefined> {
  return ((await restSelect(page, `work_orders?select=${WO_COLS}&id=eq.${id}`)) as WorkOrderRow[])[0];
}

/* ══════════════════════════════════════════════════════════════════════════
 * Outbound guard: nothing on these screens may send mail, texts or touch Stripe
 * ══════════════════════════════════════════════════════════════════════════ */

const MESSAGING_OR_STRIPE =
  /\/functions\/v1\/(send-quote-email|send-document-sms|send-transactional-email|send-payment-receipt|collect-deposit|create-subscription-checkout|billing-portal)(\?|$)/;
const MONEY_ROUTERS = /\/functions\/v1\/(manage-invoices|client-portal)(\?|$)/;
const STRIPE_ACTIONS = new Set([
  "collect_payment",
  "auto_charge",
  "refund_charge",
  "get_charge_detail",
  "create_payment_intent",
  "confirm_payment",
  "wallet",
  "create_setup_intent",
  "delete_payment_method",
]);
const MAPS_API = /\/functions\/v1\/maps-api(\?|$)/;

const unexpectedOutbound: string[] = [];
const mapsCalls: string[] = [];

async function guardContext(context: BrowserContext): Promise<void> {
  await context.route(MESSAGING_OR_STRIPE, async (route) => {
    const req = route.request();
    unexpectedOutbound.push(`${req.url().split("/functions/v1/")[1]} ${(req.postData() ?? "").slice(0, 200)}`);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, stubbed_by: "e2e/work-orders.spec.ts" }),
    });
  });
  await context.route(MONEY_ROUTERS, async (route) => {
    const req = route.request();
    let action = "";
    try {
      const parsed = req.postDataJSON() as { action?: unknown } | null;
      action = String(parsed?.action ?? "");
    } catch {
      // Not a JSON body; not one of the Stripe actions either.
    }
    if (!STRIPE_ACTIONS.has(action)) return route.fallback();
    unexpectedOutbound.push(`${req.url().split("/functions/v1/")[1]} action=${action}`);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });
  // The one paid call a work-order screen can make: manual-address autocomplete
  // and geocoding (src/lib/geocode.ts). Answered from a fixture, always.
  await context.route(MAPS_API, async (route) => {
    const url = new URL(route.request().url());
    mapsCalls.push(url.searchParams.get("action") ?? "");
    const action = url.searchParams.get("action");
    const body =
      action === "autocomplete"
        ? { predictions: [] }
        : action === "place-details"
          ? { address: "88 Fixture Way", city: "Jupiter", state: "FL", zip: "33458", lat: 26.9342, lng: -80.0942 }
          : { city: "Jupiter", state: "FL", zip: "33458", lat: 26.9342, lng: -80.0942 };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
}

/* ══════════════════════════════════════════════════════════════════════════
 * Sessions: one sign-in per role per file (see the header)
 * ══════════════════════════════════════════════════════════════════════════ */

const sessions = new Map<Role, Session>();
let anonKey = "";

function contextOptions(ti: TestInfo): BrowserContextOptions {
  const use = ti.project.use;
  return {
    baseURL: use.baseURL,
    viewport: use.viewport,
    userAgent: use.userAgent,
    deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    acceptDownloads: true,
  };
}

function stateFile(ti: TestInfo, role: Role): string {
  return path.join(os.tmpdir(), `e2e-work-orders-${process.ppid}-${ti.project.name}-${role}.json`);
}

/** Reuse a stored session only while it cannot need a token refresh during the run. */
function hasFreshState(file: string): boolean {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as {
      origins?: Array<{ localStorage?: Array<{ name: string; value: string }> }>;
    };
    for (const origin of raw.origins ?? []) {
      for (const kv of origin.localStorage ?? []) {
        if (!/^sb-.+-auth-token$/.test(kv.name)) continue;
        const v = JSON.parse(kv.value) as { expires_at?: number };
        if (typeof v.expires_at === "number" && v.expires_at * 1000 - Date.now() > 15 * 60_000) return true;
      }
    }
  } catch {
    // No file yet, or unreadable: sign in.
  }
  return false;
}

/** The session the app itself stored: access token and auth user id. */
async function storedSession(page: Page): Promise<{ token: string; userId: string } | null> {
  return page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !/^sb-.+-auth-token$/.test(key)) continue;
      try {
        const v = JSON.parse(localStorage.getItem(key) ?? "") as {
          access_token?: string;
          user?: { id?: string };
        };
        if (v.access_token && v.user?.id) return { token: v.access_token, userId: v.user.id };
      } catch {
        // Not the session blob; keep looking.
      }
    }
    return null;
  });
}

async function session(role: Role, browser: Browser, ti: TestInfo): Promise<Session> {
  const open = sessions.get(role);
  if (open && !open.page.isClosed()) return open;

  const file = stateFile(ti, role);
  const reuse = hasFreshState(file);
  const context = await browser.newContext({
    ...contextOptions(ti),
    ...(reuse ? { storageState: file } : {}),
  });
  await extendExpiredTrial(context);
  context.setDefaultTimeout(15_000);
  context.setDefaultNavigationTimeout(45_000);
  await guardContext(context);
  const page = await context.newPage();

  let who: { token: string; userId: string } | null = null;
  if (reuse) {
    await page.goto("/profile");
    await settle(page, 10_000);
    if (!new URL(page.url()).pathname.startsWith("/auth")) who = await storedSession(page);
  }
  if (!who) {
    await login(page, getCreds(role));
    who = await storedSession(page);
    if (!who) throw new Error(`${role} signed in, but the app stored no session`);
    await context.storageState({ path: file });
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // Best effort; Windows ignores POSIX modes.
    }
  }

  // Resolve the project URL and anon key NOW. api.ts navigates to /customers
  // the first time it needs them, which must never happen mid-test.
  const keyed = page
    .waitForRequest((r) => /\/rest\/v1\//.test(r.url()) && !!r.headers()["apikey"], { timeout: 30_000 })
    .catch(() => null);
  await page.goto("/requests");
  const seen = await keyed;
  if (seen && !anonKey) anonKey = seen.headers()["apikey"];
  await restSelect(page, "profiles?select=id&limit=1");

  const s: Session = { page, userId: who.userId };
  sessions.set(role, s);
  return s;
}

/* ══════════════════════════════════════════════════════════════════════════
 * Cleanup registry
 * ══════════════════════════════════════════════════════════════════════════ */

interface Cleanup {
  label: string;
  run: (owner: Page) => Promise<void>;
}

/** Newest last. Drained in reverse, which is children before parents. */
const trash: Cleanup[] = [];

function disposeRow(table: string, id: string): void {
  trash.push({
    label: `${table} ${id}`,
    run: async (owner) => {
      const res = await restWrite(owner, "DELETE", `${table}?id=eq.${id}`);
      if (res.status >= 300) throw new Error(`${res.status} ${res.text.slice(0, 160)}`);
    },
  });
}

async function removeStorage(page: Page, bucket: string, paths: string[]): Promise<number> {
  const who = await storedSession(page);
  if (!who || !anonKey) return 599;
  const res = await page.request.fetch(`${await projectUrl(page)}/storage/v1/object/${bucket}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${who.token}`, apikey: anonKey, "Content-Type": "application/json" },
    data: { prefixes: paths },
    failOnStatusCode: false,
    timeout: 30_000,
  });
  return res.status();
}

function disposeStorage(paths: string[]): void {
  trash.push({
    label: `location-photos ${paths.join(", ")}`,
    run: async (owner) => {
      const status = await removeStorage(owner, "location-photos", paths);
      if (status >= 300) throw new Error(`storage remove answered ${status}`);
    },
  });
}

async function drain(owner: Page, downTo: number): Promise<string[]> {
  const stuck: string[] = [];
  while (trash.length > downTo) {
    const c = trash.pop();
    if (!c) break;
    try {
      await c.run(owner);
    } catch (e) {
      stuck.push(`${c.label}: ${(e as Error).message}`);
    }
  }
  return stuck;
}

async function insertRow<T extends { id: string }>(
  page: Page,
  table: string,
  body: Record<string, unknown>,
): Promise<T> {
  const res = await restWrite(page, "POST", table, body);
  const rows = Array.isArray(res.json) ? (res.json as T[]) : [];
  if (res.status >= 300 || !rows[0]?.id) {
    throw new Error(`could not seed ${table}: ${res.status} ${res.text.slice(0, 300)}`);
  }
  disposeRow(table, rows[0].id);
  return rows[0];
}

/**
 * Remove what an aborted earlier run of THIS spec left behind. Only rows older
 * than two hours: a colleague may be running this same file right now.
 */
async function sweepStale(owner: Page, project: string): Promise<void> {
  const cutoff = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const prefix = `E2E-WO-${project}-`;
  let stale: Array<{ id: string }> = [];
  try {
    stale = (await restSelect(
      owner,
      `customers?select=id&first_name=like.*${prefix}*&created_at=lt.${cutoff}`,
    )) as Array<{ id: string }>;
  } catch (e) {
    console.error(`work-orders stale sweep could not list customers: ${(e as Error).message}`);
    return;
  }
  for (const c of stale) {
    for (const p of [
      `client_portal_tokens?customer_id=eq.${c.id}`,
      `jobs?customer_id=eq.${c.id}`,
      `quotes?customer_id=eq.${c.id}`,
      `work_orders?customer_id=eq.${c.id}`,
      `properties?customer_id=eq.${c.id}`,
      `customers?id=eq.${c.id}`,
    ]) {
      const res = await restWrite(owner, "DELETE", p).catch((e: Error) => ({ status: 599, text: e.message, json: null }));
      if (res.status >= 300) console.error(`work-orders stale sweep ${p}: ${res.status} ${res.text.slice(0, 160)}`);
    }
  }
  // A work order saved with no client carries the tag only in its description.
  await restWrite(
    owner,
    "DELETE",
    `work_orders?customer_id=is.null&description=like.*${prefix}*&created_at=lt.${cutoff}`,
  ).catch(() => undefined);
}

/* ══════════════════════════════════════════════════════════════════════════
 * Seeds: one shared client + property per worker, and one lazy set per block
 * ══════════════════════════════════════════════════════════════════════════ */

let sharedMemo: Shared | null = null;

async function shared(browser: Browser, ti: TestInfo): Promise<Shared> {
  if (sharedMemo) return sharedMemo;
  const owner = await session("owner", browser, ti);
  const page = owner.page;
  await sweepStale(page, ti.project.name);

  const tag = `E2E-WO-${ti.project.name}-${RUN}`;
  const [profile] = (await restSelect(
    page,
    `profiles?select=full_name&user_id=eq.${owner.userId}`,
  )) as Array<{ full_name: string | null }>;

  const client = await insertRow<CustomerRow>(
    page,
    "customers",
    clientBody(tag, "Alpha", {
      phone: "5615550100",
      address: "12 Alpha Street",
      city: "Jupiter",
      state: "FL",
      zip: "33458",
    }),
  );

  let property: PropertyRow | null = null;
  const res = await restWrite(page, "POST", "properties", {
    customer_id: client.id,
    nickname: `${tag} Pool`,
    line1: "34 Pool Road",
    city: "Jupiter",
    state: "FL",
    postal_code: "33458",
  });
  if (res.status < 300 && Array.isArray(res.json) && (res.json as PropertyRow[])[0]) {
    property = (res.json as PropertyRow[])[0];
    disposeRow("properties", property.id);
  } else if (/Plan limit reached/i.test(res.text)) {
    ti.annotations.push({ type: "note", description: `${PLAN_LIMIT}: ${res.text.slice(0, 160)}` });
  } else {
    throw new Error(`could not seed the shared property: ${res.status} ${res.text.slice(0, 300)}`);
  }

  sharedMemo = { tag, owner, ownerName: profile?.full_name ?? null, client, property };
  return sharedMemo;
}

/** Seeds for one describe block, created by the first test that needs them. */
class Block<T> {
  private memo: T | null = null;
  private start: number | null = null;

  constructor(private readonly make: (sh: Shared) => Promise<T>) {}

  async get(browser: Browser, ti: TestInfo): Promise<{ sh: Shared; seeds: T }> {
    const sh = await shared(browser, ti);
    if (this.start === null) this.start = trash.length;
    if (this.memo === null) this.memo = await this.make(sh);
    return { sh, seeds: this.memo };
  }

  async teardown(browser: Browser, ti: TestInfo): Promise<void> {
    const start = this.start;
    this.memo = null;
    this.start = null;
    if (start === null || trash.length <= start) return;
    const owner = await session("owner", browser, ti);
    const stuck = await drain(owner.page, start);
    if (stuck.length > 0) {
      console.error(`work-orders.spec left rows behind (the next run sweeps them):\n${stuck.join("\n")}`);
    }
  }
}

async function seedWorkOrder(sh: Shared, title: string, extra: Record<string, unknown> = {}): Promise<WorkOrderRow> {
  return insertRow<WorkOrderRow>(sh.owner.page, "work_orders", {
    customer_id: sh.client.id,
    title: `${sh.tag} ${title}`,
    created_by: sh.owner.userId,
    ...extra,
  });
}

/* ══════════════════════════════════════════════════════════════════════════
 * Screen helpers
 * ══════════════════════════════════════════════════════════════════════════ */

// ── /requests ────────────────────────────────────────────────────────────────

const listSearch = (page: Page): Locator => page.getByPlaceholder("Search work orders...");
const listHeading = (page: Page): Locator => page.getByRole("heading", { name: /All work orders/ });
const tableRows = (page: Page): Locator => vis(page.locator("tbody tr"));

function listFilter(page: Page, label: "Status" | "Type"): Locator {
  return vis(page.getByText(label, { exact: true })).first().locator("xpath=following-sibling::button[1]");
}

async function openList(page: Page): Promise<void> {
  await page.goto("/requests");
  await expect(listHeading(page)).toBeVisible({ timeout: 30_000 });
  await expect(vis(page.locator("tbody").getByText("Loading…"))).toHaveCount(0, { timeout: 45_000 });
}

async function resultsCount(page: Page): Promise<number> {
  await expect(listHeading(page)).toHaveText(/\(\d+ results\)/);
  const m = /\((\d+) results\)/.exec((await listHeading(page).textContent()) ?? "");
  return m ? Number(m[1]) : -1;
}

const resultsText = (n: number): RegExp => new RegExp(`\\(${n} results\\)`);

async function filterOptions(page: Page, label: "Status" | "Type"): Promise<string[]> {
  await listFilter(page, label).click();
  await expect(page.getByRole("option").first()).toBeVisible();
  const options = (await page.getByRole("option").allTextContents()).map((s) => s.trim());
  await page.keyboard.press("Escape");
  return options;
}

async function chooseFilter(page: Page, label: "Status" | "Type", option: string): Promise<void> {
  await listFilter(page, label).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** The Type option that keeps the currently searched row on screen, or null. */
async function typeOptionKeeping(page: Page): Promise<string | null> {
  const labels = (await filterOptions(page, "Type")).filter((l) => l !== "All");
  let found: string | null = null;
  for (const label of labels) {
    await chooseFilter(page, "Type", label);
    if ((await resultsCount(page)) > 0) {
      found = label;
      break;
    }
  }
  await chooseFilter(page, "Type", "All");
  return found;
}

const statusBadge = (page: Page): Locator => tableRows(page).first().locator("td").last();

function rowForClient(page: Page, clientName: string): Locator {
  return page.getByRole("cell", { name: clientName, exact: true }).locator("xpath=ancestor::tr[1]");
}

async function tick(page: Page, clientName: string): Promise<void> {
  await rowForClient(page, clientName).getByRole("checkbox", { name: "Select work order" }).click();
}

const isListResponse = (res: PwResponse): boolean =>
  res.request().method() === "GET" &&
  /\/rest\/v1\/work_orders\?/.test(res.url()) &&
  /order=created_at\.desc/.test(res.url());

async function expectedStats(page: Page, rows: Array<Record<string, unknown>>): Promise<Stats> {
  // Computed in the browser so "today" and the 30-day window use the same clock
  // and timezone the page used.
  return page.evaluate((list) => {
    const parse = (v: unknown): Date => {
      const s = String(v ?? "").trim();
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
      return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0) : new Date(s);
    };
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const today = start.getTime();
    const effective = list.map((r) => {
      if (r.status !== "new") return String(r.status);
      if (!r.scheduled_date) return "unscheduled";
      const d = parse(r.scheduled_date);
      d.setHours(0, 0, 0, 0);
      return d.getTime() < today ? "overdue" : d.getTime() === today ? "today" : "upcoming";
    });
    const count = (s: string) => effective.filter((e) => e === s).length;
    const past30 = list.filter((r) => {
      if (!r.requested_date) return false;
      const d = parse(r.requested_date);
      if (Number.isNaN(d.getTime())) return false;
      return d >= new Date(Date.now() - 30 * 86_400_000);
    });
    const rate =
      past30.length > 0
        ? Math.round((past30.filter((r) => r.status === "converted").length / past30.length) * 100)
        : 0;
    return {
      triaged: count("triaged"),
      overdue: count("overdue"),
      today: count("today"),
      upcoming: count("upcoming"),
      unscheduled: count("unscheduled"),
      past30: past30.length,
      rate: `${rate}%`,
    };
  }, rows);
}

async function shownStats(page: Page): Promise<Stats> {
  const count = async (label: string): Promise<number> => {
    const text = (await vis(page.getByText(new RegExp(`^${label} \\(\\d+\\)$`))).first().textContent()) ?? "";
    return Number(/\((\d+)\)/.exec(text)?.[1] ?? Number.NaN);
  };
  const big = async (heading: string): Promise<string> =>
    ((await page
      .getByRole("heading", { name: heading, exact: true })
      .locator("xpath=following-sibling::span[1]")
      .textContent()) ?? "").trim();
  return {
    triaged: await count("Triaged"),
    overdue: await count("Overdue"),
    today: await count("Today"),
    upcoming: await count("Upcoming"),
    unscheduled: await count("Unscheduled"),
    past30: Number(await big("New work orders")),
    rate: await big("Conversion rate"),
  };
}

/** RFC 4180-ish: quoted cells, doubled quotes, newlines inside quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

async function exportCsv(page: Page): Promise<{ header: string[]; rows: string[][]; filename: string }> {
  const download = page.waitForEvent("download", { timeout: 30_000 });
  await vis(page.getByRole("button", { name: "More Actions" })).first().click();
  await page.getByRole("menuitem", { name: "Export work orders" }).click();
  const file = await download;
  const localPath = await file.path();
  const [header, ...rows] = parseCsv(fs.readFileSync(localPath, "utf8"));
  return { header: header ?? [], rows, filename: file.suggestedFilename() };
}

// ── /requests/new ────────────────────────────────────────────────────────────

const createTypeTrigger = (page: Page): Locator =>
  vis(page.getByText("Work Order Type")).first().locator("xpath=following-sibling::button[1]");
const createClientTrigger = (page: Page): Locator =>
  vis(page.getByText("Customer - Location")).first().locator("xpath=following-sibling::button[1]");
const createTechTrigger = (page: Page): Locator =>
  vis(page.getByText("Assigned Tech")).first().locator("xpath=following-sibling::div[1]//button[@role='combobox']");
const saveWorkOrder = (page: Page): Locator => vis(page.getByRole("button", { name: "Save Work Order" })).first();
const notesBox = (page: Page): Locator => page.getByPlaceholder("Describe the work needed...");
const pickerOption = (page: Page, text: string): Locator =>
  vis(page.getByRole("button").filter({ hasText: text }));

async function chooseType(page: Page, type: string): Promise<void> {
  await createTypeTrigger(page).click();
  await page.getByRole("option", { name: type, exact: true }).click();
}

async function pickClientOption(page: Page, search: string, optionText: string): Promise<void> {
  await createClientTrigger(page).click();
  await vis(page.getByPlaceholder("Search customers or locations...")).first().fill(search);
  // The picker pages through every customer and property before it can match.
  await pickerOption(page, optionText).first().click({ timeout: 45_000 });
}

/** The 15th, two months out: never today, and always 30+ days ahead. */
async function pickServiceDate(page: Page): Promise<string> {
  await vis(page.getByRole("button", { name: /^Select date$/ })).first().click();
  for (let i = 0; i < 2; i++) await page.locator('button[name="next-month"]').first().click();
  await page
    .locator('button[name="day"]:not(.day-outside)')
    .filter({ hasText: /^15$/ })
    .first()
    .click();
  const now = new Date();
  return ymd(new Date(now.getFullYear(), now.getMonth() + 2, 15));
}

async function pickTech(page: Page, preferred: string | null): Promise<string> {
  await createTechTrigger(page).click();
  const options = page.getByRole("option");
  const any = await options
    .first()
    .waitFor({ state: "visible", timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  if (!any) {
    await page.keyboard.press("Escape");
    test.skip(true, "No assignable staff on this tenant -- run e2e/provision-test-staff.sql");
  }
  const wanted = preferred ? page.getByRole("option", { name: preferred, exact: true }) : null;
  const target = wanted && (await wanted.count()) === 1 ? wanted : options.first();
  const label = ((await target.textContent()) ?? "").trim();
  await target.click();
  return label;
}

function insertedId(body: unknown): string | null {
  if (Array.isArray(body)) return (body[0] as { id?: string } | undefined)?.id ?? null;
  return (body as { id?: string } | null)?.id ?? null;
}

// ── /requests/:id ────────────────────────────────────────────────────────────

async function openDetail(page: Page, id: string): Promise<void> {
  await page.goto(`/requests/${id}`);
  await expect(vis(page.getByText("Work Order Notes", { exact: true })).first()).toBeVisible({ timeout: 30_000 });
}

const STATUS_TRIGGER = /^(New|Triaged|Scheduled|scheduled|Closed|Cancelled|cancelled|Change status)$/;
const statusTrigger = (page: Page): Locator =>
  vis(page.getByRole("combobox").filter({ hasText: STATUS_TRIGGER })).first();
const moreButton = (page: Page): Locator => vis(page.getByRole("button", { name: "More", exact: true })).first();
const assignedTrigger = (page: Page): Locator =>
  vis(page.getByText("Assigned:", { exact: true })).first().locator("xpath=following-sibling::button[1]");
const editInput = (page: Page, label: string): Locator =>
  vis(page.getByText(label, { exact: true })).first().locator("xpath=following-sibling::input[1]");

async function chooseStatus(page: Page, option: string | RegExp, timeout = 30_000): Promise<PwResponse | null> {
  const write = nextWrite(page, "work_orders", "PATCH", timeout);
  await statusTrigger(page).click();
  await page
    .getByRole("option", typeof option === "string" ? { name: option, exact: true } : { name: option })
    .click();
  return write;
}

async function saveEdit(page: Page, timeout = 30_000): Promise<PwResponse | null> {
  const write = nextWrite(page, "work_orders", "PATCH", timeout);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  return write;
}

async function restoreLink(page: Page, id: string, propertyId: string): Promise<void> {
  const res = await restWrite(page, "PATCH", `work_orders?id=eq.${id}`, {
    property_id: propertyId,
    location_override: null,
    scheduled_time: null,
  });
  expect(res.status, `could not reset the work order's location: ${res.text.slice(0, 200)}`).toBeLessThan(300);
}

// ── phone FABs ───────────────────────────────────────────────────────────────

/** Centre of the fixed bottom-right '+' (the global FAB when it renders). */
async function fabPoint(page: Page): Promise<{ x: number; y: number }> {
  const global = vis(page.getByRole("button", { name: "Create new" }));
  await global.first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
  const box = (await global.count()) > 0 ? await global.first().boundingBox() : null;
  if (box) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const size = page.viewportSize() ?? { width: 412, height: 839 };
  // right-4 (16px) and bottom 4.5rem (72px) around an h-14 (56px) button.
  return { x: size.width - 44, y: size.height - 100 };
}

/** Which '+' a finger actually lands on at that point. */
async function buttonAt(page: Page, p: { x: number; y: number }): Promise<string | null> {
  return page.evaluate(({ x, y }) => {
    const b = document.elementFromPoint(x, y)?.closest("button");
    if (!b) return null;
    return b.getAttribute("aria-label") ?? "page +";
  }, p);
}

// ── photos ───────────────────────────────────────────────────────────────────

/** A ~20 KB JPEG of random noise: unique bytes every run, so no dedupe short-circuit. */
async function makeJpeg(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 150;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d canvas context");
    const img = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = Math.floor(Math.random() * 256);
      img.data[i + 1] = Math.floor(Math.random() * 256);
      img.data[i + 2] = Math.floor(Math.random() * 256);
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.7).split(",")[1];
  });
  return Buffer.from(b64, "base64");
}

/* ══════════════════════════════════════════════════════════════════════════
 * File-level hooks
 * ══════════════════════════════════════════════════════════════════════════ */

test.afterEach(async () => {
  const seen = unexpectedOutbound.splice(0);
  expect(
    seen,
    "a work-order screen called a messaging or Stripe-creating function (stubbed here, but it must not be called at all)",
  ).toEqual([]);
});

test.afterAll(async ({ browser }, ti) => {
  if (trash.length > 0) {
    const owner = await session("owner", browser, ti);
    const stuck = await drain(owner.page, 0);
    if (stuck.length > 0) {
      console.error(`work-orders.spec left rows behind (the next run sweeps them):\n${stuck.join("\n")}`);
    }
  }
  sharedMemo = null;
  for (const s of sessions.values()) await s.page.context().close().catch(() => undefined);
  sessions.clear();
});

/* ══════════════════════════════════════════════════════════════════════════
 * 1. The list
 * ══════════════════════════════════════════════════════════════════════════ */

interface ListSeeds {
  bravo: CustomerRow;
  formula: CustomerRow;
  overrideStreet: string;
  commentBody: string;
  wo: Record<
    "fresh" | "triaged" | "scheduled" | "cancelled" | "closed" | "override" | "property" | "formula",
    WorkOrderRow
  >;
}

const listBlock = new Block<ListSeeds>(async (sh) => {
  const page = sh.owner.page;
  const bravo = await insertRow<CustomerRow>(page, "customers", clientBody(sh.tag, "Bravo", { phone: "5615550102" }));
  // A name a spreadsheet would execute. The tag still leads the row's search text.
  const formula = await insertRow<CustomerRow>(page, "customers", {
    ...clientBody(sh.tag, "Formula"),
    first_name: `=2+3 ${sh.tag}`,
    name: `=2+3 ${sh.tag} Formula`,
  });
  // Not a substring of any title or name, so only location_override can match it.
  const overrideStreet = `77 Quillfeather ${RUN} Terrace`;
  const now = new Date().toISOString();

  const wo = {
    fresh: await seedWorkOrder(sh, "list fresh", { description: `${sh.tag} list original description` }),
    triaged: await seedWorkOrder(sh, "list triaged", {
      customer_id: bravo.id,
      status: "triaged",
      triaged_at: now,
      triaged_by: sh.owner.userId,
      scheduled_date: daysAhead(40),
    }),
    scheduled: await seedWorkOrder(sh, "list scheduled", { status: "scheduled", scheduled_date: daysAhead(50) }),
    cancelled: await seedWorkOrder(sh, "list cancelled", {
      customer_id: bravo.id,
      status: "cancelled",
      scheduled_date: daysAhead(10),
    }),
    closed: await seedWorkOrder(sh, "list closed", { status: "closed" }),
    override: await seedWorkOrder(sh, "list override", {
      location_override: { name: "Override spot", address: overrideStreet, city: "Tequesta", state: "FL", zip: "33469" },
    }),
    property: await seedWorkOrder(sh, "list property", {
      property_id: sh.property?.id ?? null,
      scheduled_date: daysAhead(30),
    }),
    formula: await seedWorkOrder(sh, "list formula", { customer_id: formula.id }),
  };
  const commentBody = `${sh.tag} export comment`;
  await insertRow(page, "work_order_comments", {
    work_order_id: wo.fresh.id,
    user_id: sh.owner.userId,
    body: commentBody,
  });
  return { bravo, formula, overrideStreet, commentBody, wo };
});

test.describe("work order list", () => {
  test.afterAll(async ({ browser }, ti) => {
    await listBlock.teardown(browser, ti);
  });

  test("the list badges, filters, searches, sorts and counts exactly what it loaded", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await listBlock.get(browser, ti);
    const page = sh.owner.page;

    // The list is read in pages (offset 0, 1000, ...), and the next page is
    // asked for before the first has answered, so the last response to arrive
    // can be an empty trailing page. Pages are grouped by the load they belong
    // to: an offset-0 request starts a load and later offsets join it.
    const loads: Array<Map<number, Array<Record<string, unknown>>>> = [];
    const loadOf = new Map<PwRequest, Map<number, Array<Record<string, unknown>>>>();
    const offsetOf = (req: PwRequest): number => Number(new URL(req.url()).searchParams.get("offset") ?? 0);
    const track = (req: PwRequest): void => {
      if (req.method() !== "GET" || !/\/rest\/v1\/work_orders\?/.test(req.url()) || !/order=created_at\.desc/.test(req.url())) {
        return;
      }
      if (offsetOf(req) === 0 || loads.length === 0) loads.push(new Map());
      loadOf.set(req, loads[loads.length - 1]);
    };
    const capture = async (res: PwResponse): Promise<void> => {
      if (!isListResponse(res)) return;
      const load = loadOf.get(res.request());
      if (!load) return;
      try {
        load.set(offsetOf(res.request()), (await res.json()) as Array<Record<string, unknown>>);
      } catch {
        // The page navigated before the body was read.
      }
    };
    /** The rows of the newest load whose first page has answered, in page order. */
    const latestRows = (): Array<Record<string, unknown>> | null => {
      for (let i = loads.length - 1; i >= 0; i--) {
        if (!loads[i].has(0)) continue;
        return [...loads[i].entries()].sort((a, b) => a[0] - b[0]).flatMap(([, rows]) => rows);
      }
      return null;
    };
    page.on("request", track);
    page.on("response", capture);
    try {
      await openList(page);

      // ── Stats: recomputed from the response this page received ────────────
      await expect
        .poll(
          async () => {
            const latest = latestRows();
            if (!latest) return "no list response captured yet";
            const want = await expectedStats(page, latest);
            const got = await shownStats(page);
            return JSON.stringify(got) === JSON.stringify(want)
              ? "match"
              : `cards ${JSON.stringify(got)} but the loaded rows give ${JSON.stringify(want)}`;
          },
          { timeout: 20_000 },
        )
        .toBe("match");

      // Badges, the Status filter and what All lists are asserted in the next
      // test, which carries no known-bug marker.

      // ── The Property column's fallbacks, and searching what it shows ──────
      await listSearch(page).fill(seeds.wo.override.title);
      await expect(listHeading(page)).toHaveText(resultsText(1));
      await expect(tableRows(page).first().locator("td").nth(3)).toContainText(seeds.overrideStreet);
      if (sh.property) {
        await listSearch(page).fill(seeds.wo.property.title);
        await expect(listHeading(page)).toHaveText(resultsText(1));
        await expect(tableRows(page).first().locator("td").nth(3)).toContainText(sh.property.line1);
      }
      await listSearch(page).fill(seeds.overrideStreet);
      await expect.soft(
        listHeading(page),
        "searching the address a row displays finds nothing: search (src/lib/work-order-list-search.ts matchesWorkOrderSearch) ignores location_override and the customer's own address",
      ).toHaveText(resultsText(1), { timeout: 3_000 });

      // ── Sorting the seeded rows ───────────────────────────────────────────
      await listSearch(page).fill(`${sh.tag} list`);
      expect(await resultsCount(page)).toBeGreaterThanOrEqual(5);
      const clientCells = vis(page.locator("tbody tr td:nth-child(2)"));
      const scheduledCells = vis(page.locator("tbody tr td:nth-child(6)"));
      const ordered = async (names: string[], dir: "asc" | "desc"): Promise<boolean> =>
        page.evaluate(
          ({ list, d }) =>
            list.every((n, i) => i === 0 || (d === "asc" ? list[i - 1].localeCompare(n) <= 0 : list[i - 1].localeCompare(n) >= 0)),
          { list: names, d: dir },
        );
      const when = (s: string): number => (s.trim() === "—" ? 0 : Date.parse(s.trim()));
      const monotone = (values: number[], dir: "asc" | "desc"): boolean =>
        values.every((v, i) => i === 0 || (dir === "asc" ? values[i - 1] <= v : values[i - 1] >= v));

      await page.getByRole("columnheader", { name: /^Client/ }).click();
      const clientsAsc = (await clientCells.allTextContents()).map((s) => s.trim());
      expect(await ordered(clientsAsc, "asc"), `Client ascending gave ${clientsAsc.join(" | ")}`).toBe(true);
      await page.getByRole("columnheader", { name: /^Client/ }).click();
      const clientsDesc = (await clientCells.allTextContents()).map((s) => s.trim());
      expect(await ordered(clientsDesc, "desc"), `Client descending gave ${clientsDesc.join(" | ")}`).toBe(true);
      expect(new Set(clientsAsc).size, "the seeded rows span more than one client").toBeGreaterThan(1);

      await page.getByRole("columnheader", { name: /^Scheduled/ }).click();
      const datesAsc = (await scheduledCells.allTextContents()).map(when);
      expect(monotone(datesAsc, "asc"), `Scheduled ascending gave ${datesAsc.join(", ")}`).toBe(true);
      await page.getByRole("columnheader", { name: /^Scheduled/ }).click();
      const datesDesc = (await scheduledCells.allTextContents()).map(when);
      expect(monotone(datesDesc, "desc"), `Scheduled descending gave ${datesDesc.join(", ")}`).toBe(true);
      expect(new Set(datesAsc).size, "the seeded rows carry different dates").toBeGreaterThan(1);

      // ── A row opens its work order ────────────────────────────────────────
      await listSearch(page).fill(seeds.wo.fresh.title);
      await expect(listHeading(page)).toHaveText(resultsText(1));
      await tableRows(page).first().locator("td").nth(1).click();
      await page.waitForURL(new RegExp(`/requests/${seeds.wo.fresh.id}$`));
    } finally {
      page.off("request", track);
      page.off("response", capture);
    }
  });

  test("every stored status has its own badge and Status filter option, and All lists only active work orders", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await listBlock.get(browser, ti);
    const page = sh.owner.page;

    await openList(page);

    // ── The Status filter names every stored status, and nothing it cannot hold
    const statusOptions = await filterOptions(page, "Status");
    for (const option of ["All", "Triaged", "Scheduled", "Cancelled", "Archived"]) {
      expect(statusOptions, `the Status filter (${statusOptions.join(", ")}) has no ${option} option`).toContain(option);
    }
    expect(statusOptions).not.toContain("Please Select");
    expect(statusOptions).not.toContain("Assessment complete");
    await expect(vis(page.getByText(/^Triaged \(\d+\)$/)).first(), "the Overview card calls triaged work orders Triaged").toBeVisible();

    // ── Triaged and scheduled work orders are badged by name under All
    await listSearch(page).fill(seeds.wo.triaged.title);
    await expect(listHeading(page)).toHaveText(resultsText(1));
    await expect(statusBadge(page)).toHaveText("Triaged");
    await listSearch(page).fill(seeds.wo.scheduled.title);
    await expect(listHeading(page)).toHaveText(resultsText(1));
    await expect(statusBadge(page), "a scheduled work order fell back to another status's badge").toHaveText("Scheduled");

    // ── A cancelled work order leaves All and is found under Cancelled
    await listSearch(page).fill(seeds.wo.cancelled.title);
    await expect(listHeading(page), "a cancelled work order is listed under All").toHaveText(resultsText(0));
    await chooseFilter(page, "Status", "Cancelled");
    await expect(listHeading(page)).toHaveText(resultsText(1));
    await expect(statusBadge(page)).toHaveText("Cancelled");
    await chooseFilter(page, "Status", "All");

    // ── Archived rows leave All and appear under Archived
    await listSearch(page).fill(seeds.wo.closed.title);
    await expect(listHeading(page)).toHaveText(resultsText(0));
    await chooseFilter(page, "Status", "Archived");
    await expect(listHeading(page)).toHaveText(resultsText(1));
    await expect(statusBadge(page)).toHaveText("Archived");
    await chooseFilter(page, "Status", "All");
  });

  test("Export writes one row per listed work order, with its comments, and cannot inject a formula", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), "Export lives in the page header, which is hidden md:flex -- a phone has no export control");
    const { sh, seeds } = await listBlock.get(browser, ti);
    const page = sh.owner.page;

    await openList(page);
    await listSearch(page).fill(sh.tag);
    const shown = await resultsCount(page);
    expect(shown).toBeGreaterThan(0);

    const { header, rows, filename } = await exportCsv(page);
    expect(filename).toMatch(/^work-orders-\d{4}-\d{2}-\d{2}\.csv$/);
    const col = (name: string): number => {
      const i = header.indexOf(name);
      expect(i, `the CSV has no ${name} column (header: ${header.join(",")})`).toBeGreaterThanOrEqual(0);
      return i;
    };
    const idCol = col("work_order_id");
    expect(rows.length, "one CSV row per work order on screen").toBe(shown);
    const byId = new Map(rows.map((r) => [r[idCol], r]));

    for (const key of ["fresh", "triaged", "scheduled", "override", "property", "formula"] as const) {
      expect(byId.has(seeds.wo[key].id), `the ${key} work order is missing from the export`).toBe(true);
    }
    expect(byId.has(seeds.wo.closed.id), "an archived work order is not in the All list, so not in its export").toBe(false);
    expect(byId.has(seeds.wo.cancelled.id), "a cancelled work order is not in the All list, so not in its export").toBe(false);

    const fresh = byId.get(seeds.wo.fresh.id) ?? [];
    expect(fresh[col("title")]).toBe(seeds.wo.fresh.title);
    expect(fresh[col("customer")]).toBe(sh.client.name);
    expect(fresh[col("description")]).toBe(seeds.wo.fresh.description);
    expect(fresh[col("notes")], "the work order's comment thread").toContain(seeds.commentBody);
    expect(Number(fresh[col("notes_count")])).toBe(1);
    expect(fresh[col("email")]).toBe(sh.client.email);
    // The request text is exported in `description`, asserted above. The
    // original_note column read r.notes, which work_orders never had, so it was
    // always blank and is gone.
    expect(header, "original_note was always blank").not.toContain("original_note");

    const override = byId.get(seeds.wo.override.id) ?? [];
    expect(override[col("property")]).toContain(seeds.overrideStreet);

    const formulaCell = (byId.get(seeds.wo.formula.id) ?? [])[col("customer")] ?? "";
    expect(formulaCell).toContain(sh.tag);
    expect.soft(
      /^[=+\-@\t\r]/.test(formulaCell),
      `the customer cell ${JSON.stringify(formulaCell)} reaches a spreadsheet as a live formula: the CSV escape (Requests.tsx:355-358) only quotes commas, quotes and newlines`,
    ).toBe(false);
  });

  test("a technician's export still carries every listed customer's phone and email", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    test.skip(!hasCreds("tech"), NO_TECH);
    const { sh, seeds } = await listBlock.get(browser, ti);
    const tech = await session("tech", browser, ti);

    await openList(tech.page);
    await listSearch(tech.page).fill(sh.tag);
    const shown = await resultsCount(tech.page);
    expect(shown, "a technician sees the tenant's work orders").toBeGreaterThan(0);

    const { header, rows } = await exportCsv(tech.page);
    expect(rows.length).toBe(shown);
    const row = rows.find((r) => r[header.indexOf("work_order_id")] === seeds.wo.fresh.id);
    expect(row, "the technician's export is missing a listed work order").toBeTruthy();
    expect(row?.[header.indexOf("phone")]).toContain("555-0100");
    expect(row?.[header.indexOf("email")]).toBe(sh.client.email);
  });

  test("a company with more than 500 work orders lists, counts, searches and exports every one of them", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), "Export lives in the page header, which is hidden md:flex -- a phone has no export control");
    // No seeding: 1203 work orders cannot be written to a shared tenant. The
    // list read is answered from synthetic rows the way PostgREST would answer
    // it -- honouring offset and limit, and never more than 1000 rows a
    // response -- so the page's own paging is what is under test.
    const sh = await shared(browser, ti);
    const page = sh.owner.page;
    const TOTAL = 1203;
    const today = ymd(new Date());
    const newest = Date.now() - 60_000;
    const synthetic = Array.from({ length: TOTAL }, (_, i) => {
      const at = new Date(newest - i * 60_000).toISOString();
      return {
        id: randomUUID(),
        title: i === TOTAL - 1 ? `${sh.tag} paged oldest` : `${sh.tag} paged ${i}`,
        status: "new",
        scheduled_date: null,
        scheduled_time: null,
        requested_date: today,
        created_at: at,
        updated_at: at,
        work_order_type: "Repair",
        customer_id: null,
        property_id: null,
        location_override: null,
        assigned_to: null,
        created_by: null,
        description: null,
        customers: { name: `${sh.tag} Paged`, email: null, phone: null, address: null, city: null, state: null, zip: null },
        locations: null,
      };
    });

    const LIST = /\/rest\/v1\/work_orders\?/;
    const COMMENTS = /\/rest\/v1\/work_order_comments\?/;
    const answerList = async (route: Route): Promise<void> => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() !== "GET" || !/^created_at\.desc/.test(url.searchParams.get("order") ?? "")) {
        await route.fallback();
        return;
      }
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 1000), 1000);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(synthetic.slice(offset, offset + limit)),
      });
    };
    const commentIdsPerRequest: number[] = [];
    // Each chunk is paged, and its second page is asked for alongside the first,
    // so the same id is seen more than once; coverage is counted by distinct id.
    const commentIdsAsked = new Set<string>();
    const answerComments = async (route: Route): Promise<void> => {
      const req = route.request();
      if (req.method() !== "GET") {
        await route.fallback();
        return;
      }
      const inList = /^in\.\((.*)\)$/.exec(new URL(req.url()).searchParams.get("work_order_id") ?? "");
      const asked = inList && inList[1] ? inList[1].split(",") : [];
      commentIdsPerRequest.push(asked.length);
      for (const id of asked) commentIdsAsked.add(id);
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    };

    await page.route(LIST, answerList);
    await page.route(COMMENTS, answerComments);
    try {
      await openList(page);
      await expect(
        vis(page.getByText(/^Unscheduled \(\d+\)$/)).first(),
        "the Overview counts only the newest 500 work orders: Requests.tsx read them with .limit(500)",
      ).toHaveText(`Unscheduled (${TOTAL})`, { timeout: 45_000 });

      await listSearch(page).fill(`${sh.tag} paged oldest`);
      await expect(listHeading(page), "the oldest work order cannot be found by search").toHaveText(resultsText(1));

      await listSearch(page).fill("");
      await expect(listHeading(page)).toHaveText(resultsText(TOTAL));
      const { rows } = await exportCsv(page);
      expect(rows.length, "the export stopped short of the work orders the company has").toBe(TOTAL);
      expect(commentIdsPerRequest.length, "the export never read the comments").toBeGreaterThan(0);
      expect(
        Math.max(...commentIdsPerRequest),
        `a comments read carried ${Math.max(...commentIdsPerRequest)} ids in its URL; the gateway refuses a URL with about 600`,
      ).toBeLessThanOrEqual(200);
      expect(commentIdsAsked.size, "every listed work order's comments were asked for").toBe(TOTAL);
    } finally {
      await page.unroute(LIST, answerList);
      await page.unroute(COMMENTS, answerComments);
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 2. Bulk actions
 * ══════════════════════════════════════════════════════════════════════════ */

interface BulkSeeds {
  one: CustomerRow;
  two: CustomerRow;
  three: CustomerRow;
  four: CustomerRow;
  wo: { one: WorkOrderRow; two: WorkOrderRow; three: WorkOrderRow; four: WorkOrderRow };
  quoteId: string;
  jobId: string;
}

const bulkBlock = new Block<BulkSeeds>(async (sh) => {
  const page = sh.owner.page;
  const one = await insertRow<CustomerRow>(page, "customers", clientBody(sh.tag, "Bulk One"));
  const two = await insertRow<CustomerRow>(page, "customers", clientBody(sh.tag, "Bulk Two"));
  const three = await insertRow<CustomerRow>(page, "customers", clientBody(sh.tag, "Bulk Three"));
  const four = await insertRow<CustomerRow>(page, "customers", clientBody(sh.tag, "Bulk Four"));
  const wo = {
    one: await seedWorkOrder(sh, "bulk one", { customer_id: one.id }),
    two: await seedWorkOrder(sh, "bulk two", {
      customer_id: two.id,
      status: "triaged",
      triaged_at: new Date().toISOString(),
      triaged_by: sh.owner.userId,
    }),
    three: await seedWorkOrder(sh, "bulk three", { customer_id: three.id }),
    four: await seedWorkOrder(sh, "bulk four", { customer_id: four.id }),
  };
  const quote = await insertRow<{ id: string }>(page, "quotes", {
    customer_id: three.id,
    work_order_id: wo.three.id,
    subject: `${sh.tag} bulk quote`,
    status: "draft",
    amount_total: 0,
  });
  const job = await insertRow<{ id: string }>(page, "jobs", {
    customer_id: three.id,
    work_order_id: wo.three.id,
    title: `${sh.tag} bulk job`,
    status: "unscheduled",
  });
  await insertRow(page, "work_order_comments", {
    work_order_id: wo.three.id,
    user_id: sh.owner.userId,
    body: `${sh.tag} bulk comment`,
  });
  return { one, two, three, four, wo, quoteId: quote.id, jobId: job.id };
});

async function statusesOf(page: Page, ids: string[]): Promise<Record<string, string>> {
  const rows = (await restSelect(page, `work_orders?select=id,status&id=in.(${ids.join(",")})`)) as Array<{
    id: string;
    status: string;
  }>;
  return Object.fromEntries(rows.map((r) => [r.id, r.status]));
}

async function clearSelection(page: Page): Promise<void> {
  const deselect = vis(page.getByRole("button", { name: "Deselect All" }));
  if ((await deselect.count()) > 0) await deselect.first().click();
  await expect(vis(page.getByText(/^\d+ selected$/))).toHaveCount(0);
}

test.describe("bulk actions", () => {
  test.afterAll(async ({ browser }, ti) => {
    await bulkBlock.teardown(browser, ti);
  });

  test("bulk Archive closes the ticked rows, Make Active reopens them, Delete confirms and unlinks", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), "Bulk selection is desktop-only: the checkboxes live in the hidden md:block table");
    const { sh, seeds } = await bulkBlock.get(browser, ti);
    const page = sh.owner.page;
    const names = { one: seeds.one.name, two: seeds.two.name, three: seeds.three.name };
    const pair = [seeds.wo.one.id, seeds.wo.two.id];

    // ── Archive ───────────────────────────────────────────────────────────────
    await openList(page);
    await listSearch(page).fill(`${sh.tag} Bulk`);
    await expect(page.getByRole("cell", { name: names.three, exact: true })).toBeVisible();
    await clearSelection(page);
    await tick(page, names.one);
    await tick(page, names.two);
    await expect(page.getByText("2 selected")).toBeVisible();
    const archiving = nextWrite(page, "work_orders", "PATCH");
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    expect((await archiving)?.status(), "bulk archive was rejected").toBeLessThan(300);
    await expect(page.getByText("2 work order(s) archived")).toBeVisible();
    expect(Object.values(await statusesOf(page, pair))).toEqual(["closed", "closed"]);

    // ── Make Active ───────────────────────────────────────────────────────────
    await chooseFilter(page, "Status", "Archived");
    await listSearch(page).fill(`${sh.tag} Bulk`);
    await expect(page.getByRole("cell", { name: names.one, exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: names.two, exact: true })).toBeVisible();
    await clearSelection(page);
    await tick(page, names.one);
    await tick(page, names.two);
    const reactivate = nextWrite(page, "work_orders", "PATCH");
    await page.getByRole("button", { name: "Make Active" }).click();
    expect((await reactivate)?.status(), "Make Active was rejected").toBeLessThan(300);
    await expect(page.getByText("2 work order(s) reactivated")).toBeVisible();
    const back = await statusesOf(page, pair);
    expect(back[seeds.wo.one.id]).toBe("new");
    // Archiving overwrote the triaged status and nothing stores the previous
    // one, so 'new' is the neutral re-entry state; restoring 'triaged' from
    // triaged_at would also be correct.
    expect(["new", "triaged"], "Make Active left the triaged work order archived").toContain(back[seeds.wo.two.id]);

    // ── Archive the linked work order, then Delete it ─────────────────────────
    await chooseFilter(page, "Status", "All");
    await listSearch(page).fill(names.three);
    await expect(page.getByRole("cell", { name: names.three, exact: true })).toBeVisible();
    await clearSelection(page);
    await tick(page, names.three);
    const closing = nextWrite(page, "work_orders", "PATCH");
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    expect((await closing)?.status()).toBeLessThan(300);
    expect((await workOrder(page, seeds.wo.three.id))?.status).toBe("closed");

    await chooseFilter(page, "Status", "Archived");
    await expect(page.getByRole("cell", { name: names.three, exact: true })).toBeVisible();
    await tick(page, names.three);
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Delete 1 work order(s)");
    await expect(dialog.getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
    await dialog.getByPlaceholder('Type "delete"').fill("delete");
    const deleting = nextWrite(page, "work_orders", "DELETE");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    expect((await deleting)?.status(), "bulk delete was rejected").toBeLessThan(300);
    await expect(page.getByText("1 work order(s) deleted")).toBeVisible();

    expect(await restSelect(page, `work_orders?select=id&id=eq.${seeds.wo.three.id}`)).toEqual([]);
    expect(
      await restSelect(page, `work_order_comments?select=id&work_order_id=eq.${seeds.wo.three.id}`),
      "the work order's comments outlived it",
    ).toEqual([]);
    const [quote] = (await restSelect(page, `quotes?select=work_order_id&id=eq.${seeds.quoteId}`)) as Array<{
      work_order_id: string | null;
    }>;
    expect(quote, "deleting a work order must not delete its quote").toBeTruthy();
    expect(quote.work_order_id).toBeNull();
    const [job] = (await restSelect(page, `jobs?select=work_order_id&id=eq.${seeds.jobId}`)) as Array<{
      work_order_id: string | null;
    }>;
    expect(job, "deleting a work order must not delete its job").toBeTruthy();
    expect(job.work_order_id).toBeNull();
    await chooseFilter(page, "Status", "All");
  });

  test("a manager is offered no bulk selection", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    test.skip(!hasCreds("manager"), NO_MANAGER);
    const { seeds } = await bulkBlock.get(browser, ti);
    const manager = await session("manager", browser, ti);

    await openList(manager.page);
    await listSearch(manager.page).fill(seeds.four.name);
    await expect(manager.page.getByRole("cell", { name: seeds.four.name, exact: true })).toBeVisible();
    await expect(vis(manager.page.getByRole("checkbox"))).toHaveCount(0);
    await expect(vis(manager.page.getByRole("button", { name: /^(Select All|Deselect All)$/ }))).toHaveCount(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 3. The New Work Order form
 * ══════════════════════════════════════════════════════════════════════════ */

/** No seeds of its own: the block only drains what its tests register. */
const createBlock = new Block<Record<string, never>>(async () => ({}));

test.describe("new work order form", () => {
  test.afterAll(async ({ browser }, ti) => {
    await createBlock.teardown(browser, ti);
  });

  test("Add new property creates the property the form then uses, and an inactive property leaves the picker", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh } = await createBlock.get(browser, ti);
    test.skip(!sh.property, PLAN_LIMIT);
    const page = sh.owner.page;
    const property = sh.property as PropertyRow;
    const seededLabel = `${sh.client.name} — ${property.nickname}`;

    await page.goto("/requests/new");
    await createClientTrigger(page).click();
    const search = vis(page.getByPlaceholder("Search customers or locations...")).first();
    await search.fill(sh.client.name);
    await expect(pickerOption(page, seededLabel).first(), "the picker never loaded the tenant's clients").toBeVisible({
      timeout: 45_000,
    });

    // ── Add new property, for the client already chosen ───────────────────────
    await pickerOption(page, seededLabel).first().click();
    await expect(createClientTrigger(page)).toHaveText(seededLabel);
    await createClientTrigger(page).click();
    await vis(page.getByRole("button", { name: /Add new property/ })).first().click();
    const dialog = page.getByRole("dialog", { name: "Add New Property" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox"), "the dialog should preselect the chosen client").toContainText(sh.client.name);

    const street = `${RUN} Created Cove`;
    const nickname = `${sh.tag} Added Pool`;
    await dialog.getByPlaceholder("123 Main St").fill(street);
    await dialog.getByText("City", { exact: true }).locator("xpath=following-sibling::input[1]").fill("Jupiter");
    await dialog.getByText("State", { exact: true }).locator("xpath=following-sibling::input[1]").fill("FL");
    await dialog.getByText("ZIP", { exact: true }).locator("xpath=following-sibling::input[1]").fill("33458");
    await dialog.getByPlaceholder("Optional").fill(nickname);

    const post = nextWrite(page, "properties", "POST");
    await dialog.getByRole("button", { name: "Create & Use" }).click();
    const res = await post;
    expect(res, "Create & Use never inserted a property").not.toBeNull();
    const text = await (res as PwResponse).text().catch(() => "");
    if ((res as PwResponse).status() >= 300 && /Plan limit reached/i.test(text)) {
      test.skip(true, `${PLAN_LIMIT}: ${text.slice(0, 160)}`);
    }
    expect((res as PwResponse).status(), text.slice(0, 300)).toBe(201);
    const createdId = insertedId(JSON.parse(text));
    expect(createdId).toBeTruthy();
    disposeRow("properties", createdId as string);

    const [created] = (await restSelect(
      page,
      `properties?select=id,customer_id,nickname,line1,city,state,postal_code,active&id=eq.${createdId}`,
    )) as PropertyRow[];
    expect(created).toMatchObject({
      customer_id: sh.client.id,
      nickname,
      line1: street,
      city: "Jupiter",
      state: "FL",
      postal_code: "33458",
      active: true,
    });
    await expect(createClientTrigger(page)).toHaveText(`${sh.client.name} — ${nickname}`, { timeout: 20_000 });

    // ── The same property, made inactive, must drop out of the picker ─────────
    const deactivated = await restWrite(page, "PATCH", `properties?id=eq.${createdId}`, { active: false });
    expect(deactivated.status, deactivated.text).toBeLessThan(300);
    await page.goto("/requests/new");
    await createClientTrigger(page).click();
    const again = vis(page.getByPlaceholder("Search customers or locations...")).first();
    await again.fill(sh.client.name);
    await expect(pickerOption(page, seededLabel).first()).toBeVisible({ timeout: 45_000 });
    await again.fill(nickname);
    await expect(page.getByText("No results found").or(pickerOption(page, nickname).first())).toBeVisible();
    await expect.soft(
      pickerOption(page, nickname),
      "an inactive property is offered for a new work order: the ['all-locations'] read in RequestCreate.tsx has no active filter",
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("Save needs a tech and a street address; Add address fixes the property; the saved row carries every field", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh } = await createBlock.get(browser, ti);
    test.skip(!sh.property, PLAN_LIMIT);
    const page = sh.owner.page;
    const property = sh.property as PropertyRow;

    const blanked = await restWrite(page, "PATCH", `properties?id=eq.${property.id}`, { line1: "" });
    expect(blanked.status, blanked.text).toBeLessThan(300);

    const note = `${sh.tag} full save ${Date.now().toString(36)}`;
    const posts: string[] = [];
    const onRequest = (r: PwRequest): void => {
      if (r.method() === "POST" && WORK_ORDERS_REST.test(r.url())) posts.push(r.url());
    };
    page.on("request", onRequest);
    try {
      await page.goto("/requests/new");
      await chooseType(page, "Service Call");
      await pickClientOption(page, property.nickname ?? "", `${sh.client.name} — ${property.nickname}`);
      await expect(page.getByText("No address on file — add the service address below to continue.")).toBeVisible();
      await notesBox(page).fill(note);
      const date = await pickServiceDate(page);

      // ── No tech ─────────────────────────────────────────────────────────────
      await saveWorkOrder(page).click();
      await expect(page.getByText("Please assign a tech")).toBeVisible();
      expect(posts, "a work order was inserted with no tech").toEqual([]);
      const techLabel = await pickTech(page, sh.ownerName);

      // ── No street address ───────────────────────────────────────────────────
      await saveWorkOrder(page).click();
      await expect(page.getByText("Address needed")).toBeVisible();
      expect(posts, "a work order was inserted for a property with no street address").toEqual([]);

      const street = "34 Pool Road";
      await page.getByPlaceholder("Street address", { exact: true }).fill(street);
      await page.getByPlaceholder("City", { exact: true }).fill("Jupiter");
      await page.getByPlaceholder("State", { exact: true }).fill("FL");
      await page.getByPlaceholder("ZIP", { exact: true }).fill("33458");
      const fixing = nextWrite(page, "properties", "PATCH");
      await page.getByRole("button", { name: "Save address" }).click();
      expect((await fixing)?.status(), "Save address was rejected").toBeLessThan(300);
      await expect(page.getByText("Address saved")).toBeVisible();
      const [fixed] = (await restSelect(
        page,
        `properties?select=line1,city,state,postal_code&id=eq.${property.id}`,
      )) as PropertyRow[];
      expect(fixed).toMatchObject({ line1: street, city: "Jupiter", state: "FL", postal_code: "33458" });
      await expect(page.getByText(`${street}, Jupiter, FL, 33458`)).toBeVisible({ timeout: 20_000 });

      // ── The full save ───────────────────────────────────────────────────────
      await page.locator('input[type="time"]').fill("07:00");
      const inserting = nextWrite(page, "work_orders", "POST");
      await saveWorkOrder(page).click();
      const res = await inserting;
      expect(res, "Save Work Order never inserted").not.toBeNull();
      expect((res as PwResponse).status(), (await (res as PwResponse).text()).slice(0, 300)).toBe(201);

      const [row] = (await restSelect(
        page,
        `work_orders?select=${WO_COLS}&description=eq.${enc(note)}`,
      )) as WorkOrderRow[];
      expect(row, "the saved work order is not in the database").toBeTruthy();
      disposeRow("work_orders", row.id);
      await page.waitForURL(/\/requests$/);

      expect(row).toMatchObject({
        customer_id: sh.client.id,
        property_id: property.id,
        location_override: null,
        scheduled_date: date,
        status: "new",
        title: "Service Call",
        work_order_type: "Service Call",
        created_by: sh.owner.userId,
      });
      // work_orders.scheduled_time is a text column (baseline_09), so the
      // browser's "07:00" is stored as typed rather than normalised to 07:00:00.
      expect(row.scheduled_time, "the picked service time was not written").toMatch(/^07:00(:00)?$/);
      expect(row.assigned_to, "the chosen tech was not written").not.toBeNull();
      if (sh.ownerName && techLabel === sh.ownerName) expect(row.assigned_to).toBe(sh.owner.userId);
    } finally {
      page.off("request", onRequest);
      await restWrite(page, "PATCH", `properties?id=eq.${property.id}`, {
        line1: "34 Pool Road",
        city: "Jupiter",
        state: "FL",
        postal_code: "33458",
      });
    }
  });

  test("Save refuses a work order with no client and no address", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh } = await createBlock.get(browser, ti);
    const page = sh.owner.page;
    const note = `${sh.tag} no client ${Date.now().toString(36)}`;

    await page.goto("/requests/new");
    await chooseType(page, "Repair");
    await expect(createClientTrigger(page)).toHaveText("Select...");
    await notesBox(page).fill(note);
    await pickServiceDate(page);
    await pickTech(page, sh.ownerName);
    const inserting = nextWrite(page, "work_orders", "POST", 10_000);
    await saveWorkOrder(page).click();
    // Read while the toast is up, asserted only once anything saved is registered.
    const refused = await page
      .getByText("Please select a customer or location")
      .waitFor({ state: "visible", timeout: 5_000 })
      .then(
        () => true,
        () => false,
      );
    await inserting;

    const rows = (await restSelect(
      page,
      `work_orders?select=id,customer_id,property_id,location_override&description=eq.${enc(note)}`,
    )) as WorkOrderRow[];
    for (const r of rows) disposeRow("work_orders", r.id);
    expect(refused, "Save with no client picked gave no 'Please select a customer or location' refusal").toBe(true);
    expect.soft(
      rows.filter((r) => !r.customer_id && !r.property_id && !r.location_override).length,
      "a work order was saved with no client, no property and no address: handleSave (RequestCreate.tsx:190-221) never checks customerId though the field is marked required",
    ).toBe(0);
  });

  test("a work order started from a client with two properties waits for them, asks which one, then saves against the one picked", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh } = await createBlock.get(browser, ti);
    const page = sh.owner.page;
    // This test's rows are removed when it ends, not with the block, so the
    // tenant never holds more than the header's count of properties for long.
    const mark = trash.length;
    const note = `${sh.tag} two pools ${Date.now().toString(36)}`;
    const posts: string[] = [];
    const onRequest = (r: PwRequest): void => {
      if (r.method() === "POST" && WORK_ORDERS_REST.test(r.url())) posts.push(r.url());
    };
    // The client's properties are held back until released, standing in for a
    // slow phone connection: nothing may decide what this client has before the
    // read made on this visit to the form lands.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const LOCATIONS_READ = /\/rest\/v1\/locations\?/;
    const holdLocations = async (route: Route): Promise<void> => {
      if (route.request().method() === "GET") await held;
      await route.fallback();
    };

    try {
      const client = await insertRow<CustomerRow>(
        page,
        "customers",
        clientBody(sh.tag, "Two Pools", { address: "5 Billing Boulevard", city: "Jupiter", state: "FL", zip: "33458" }),
      );
      const pools: PropertyRow[] = [];
      for (const [n, street] of [["North", "1"], ["South", "2"]] as const) {
        const res = await restWrite(page, "POST", "properties", {
          customer_id: client.id,
          nickname: `${sh.tag} ${n} Pool`,
          line1: `${street} ${RUN} Two Pool Way`,
          city: "Jupiter",
          state: "FL",
          postal_code: "33458",
        });
        if (res.status >= 300 && /Plan limit reached/i.test(res.text)) test.skip(true, `${PLAN_LIMIT}: ${res.text.slice(0, 160)}`);
        const row = Array.isArray(res.json) ? (res.json as PropertyRow[])[0] : undefined;
        expect(row, `could not seed a property: ${res.status} ${res.text.slice(0, 200)}`).toBeTruthy();
        disposeRow("properties", (row as PropertyRow).id);
        pools.push(row as PropertyRow);
      }
      const second = pools[1];
      const secondLabel = `${client.name} — ${second.nickname}`;

      page.on("request", onRequest);
      await page.route(LOCATIONS_READ, holdLocations);
      await page.goto(`/requests/new?customer=${client.id}`);
      await chooseType(page, "Repair");
      await notesBox(page).fill(note);

      // ── Save before the properties have loaded ─────────────────────────────
      await saveWorkOrder(page).click();
      await expect(
        page.getByText("Still loading this client's properties"),
        "Save before this client's properties loaded was not refused",
      ).toBeVisible();
      expect(posts, "a work order was inserted before the client's properties had loaded").toEqual([]);

      // ── Loaded: two properties, none picked ────────────────────────────────
      release();
      await expect(createClientTrigger(page)).toContainText(client.name, { timeout: 45_000 });
      const date = await pickServiceDate(page);
      await pickTech(page, sh.ownerName);
      // The pool list can arrive in more than one page, so Save may still be
      // told to wait once or twice before the question is asked.
      await expect(async () => {
        await saveWorkOrder(page).click();
        await expect(page.getByText("Pick which property this work order is for")).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 60_000 });
      await expect(page.getByText(`${client.name} has 2 properties.`)).toBeVisible();
      await expect(createClientTrigger(page), "a property was guessed for a client with two").toHaveText(client.name);
      expect(posts, "a work order was inserted for a client with two properties and none picked").toEqual([]);

      // ── Picking one saves against it ───────────────────────────────────────
      await page.keyboard.press("Escape");
      await pickClientOption(page, second.nickname ?? "", secondLabel);
      await expect(createClientTrigger(page)).toHaveText(secondLabel);
      const inserting = nextWrite(page, "work_orders", "POST");
      await saveWorkOrder(page).click();
      const res = await inserting;
      expect(res, "Save Work Order never inserted").not.toBeNull();
      const body = await (res as PwResponse).text();
      expect((res as PwResponse).status(), body.slice(0, 300)).toBe(201);
      const id = insertedId(JSON.parse(body)) as string;
      disposeRow("work_orders", id);
      await page.waitForURL(/\/requests$/);

      const row = await workOrder(page, id);
      expect(row).toMatchObject({
        customer_id: client.id,
        property_id: second.id,
        location_override: null,
        scheduled_date: date,
        description: note,
      });
    } finally {
      release();
      page.off("request", onRequest);
      await page.unroute(LOCATIONS_READ, holdLocations);
      const stuck = await drain(page, mark);
      if (stuck.length > 0) {
        console.error(`work-orders.spec left rows behind (the next run sweeps them):\n${stuck.join("\n")}`);
      }
    }
  });

  test("Save refuses while this client's properties could not be read and while Save's retry of that read runs, and the retry picks the only pool", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh } = await createBlock.get(browser, ti);
    const page = sh.owner.page;
    const note = `${sh.tag} unread pools ${Date.now().toString(36)}`;
    const posts: string[] = [];
    const onRequest = (r: PwRequest): void => {
      if (r.method() === "POST" && WORK_ORDERS_REST.test(r.url())) posts.push(r.url());
    };
    // Reads of the tenant's properties first fail, standing in for a dropped
    // connection, then hang, standing in for a slow one. Neither says whether
    // this client has a pool, so neither may preselect one or let Save
    // snapshot the billing address.
    let mode: "fail" | "hold" = "fail";
    let heldReads = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const LOCATIONS_READ = /\/rest\/v1\/locations\?/;
    const stubLocations = async (route: Route): Promise<void> => {
      if (route.request().method() !== "GET") return route.fallback();
      if (mode === "hold") {
        heldReads += 1;
        await held;
        return route.fallback();
      }
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: "XX000", message: "e2e: locations read stubbed to fail", details: null, hint: null }),
      });
    };
    const stillLoading = page.getByText("Still loading this client's properties");

    try {
      page.on("request", onRequest);
      await page.route(LOCATIONS_READ, stubLocations);
      await page.goto(`/requests/new?customer=${sh.client.id}`);
      await expect(createClientTrigger(page)).toContainText(sh.client.name, { timeout: 45_000 });
      await chooseType(page, "Repair");
      await notesBox(page).fill(note);
      // With a date and a tech picked, the property check is all that stands
      // between Save and an insert against the billing address.
      await pickServiceDate(page);
      await pickTech(page, sh.ownerName);

      // ── The read failed ────────────────────────────────────────────────────
      // The app retries a failed query once, so Save says 'Still loading' until
      // that retry has failed too, and every Save that says 'Couldn't load'
      // starts the read again. A click can land while one of those runs, so the
      // loop looks for an insert first: after one the form has gone to the list
      // and there is no Save to click.
      await expect(async () => {
        expect(posts, "a work order was inserted while this client's properties could not be read").toEqual([]);
        await saveWorkOrder(page).click();
        await expect(page.getByText("Couldn't load this client's properties").first()).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 60_000 });
      await expect(createClientTrigger(page), "a property was picked from a failed read").toHaveText(sh.client.name);
      expect(posts, "a work order was inserted while this client's properties could not be read").toEqual([]);

      // ── Save's retry of the read is still running ──────────────────────────
      // React Query puts a query that never held data back to pending with no
      // error while it retries, so this is not the failed state above.
      mode = "hold";
      await expect(async () => {
        expect(posts, "a work order was inserted while the read Save retried was still running").toEqual([]);
        if (heldReads === 0) await saveWorkOrder(page).click();
        expect(heldReads, "Save did not retry the failed read").toBeGreaterThan(0);
      }).toPass({ timeout: 30_000, intervals: [2_000] });
      await expect(stillLoading).toHaveCount(0, { timeout: 15_000 });
      const inserting = nextWrite(page, "work_orders", "POST", 5_000);
      await saveWorkOrder(page).click();
      const refused = await stillLoading
        .first()
        .waitFor({ state: "visible", timeout: 5_000 })
        .then(
          () => true,
          () => false,
        );
      expect(await inserting, "a work order was inserted while the read Save retried was still running").toBeNull();
      expect(refused, "Save gave no 'Still loading' refusal while the read it retried was still running").toBe(true);
      await expect(createClientTrigger(page), "a property was picked before the retried read landed").toHaveText(sh.client.name);

      // ── The retry lands ────────────────────────────────────────────────────
      release();
      if (sh.property) {
        await expect(createClientTrigger(page), "the read that landed did not pick the client's only pool").toHaveText(
          `${sh.client.name} — ${sh.property.nickname}`,
          { timeout: 45_000 },
        );
      }
      expect(posts).toEqual([]);
    } finally {
      release();
      page.off("request", onRequest);
      await page.unroute(LOCATIONS_READ, stubLocations).catch(() => undefined);
      // Nothing is saved when the form behaves; anything a regression saved is removed with the block.
      const saved = (await restSelect(page, `work_orders?select=id&description=eq.${enc(note)}`)) as WorkOrderRow[];
      for (const r of saved) disposeRow("work_orders", r.id);
    }
  });

  test("a required custom field blocks Save until filled, then is upserted against the new work order", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh } = await createBlock.get(browser, ti);
    test.skip(!sh.property, PLAN_LIMIT);
    const page = sh.owner.page;
    const property = sh.property as PropertyRow;
    const label = `${sh.client.name} — ${property.nickname}`;
    await restWrite(page, "PATCH", `properties?id=eq.${property.id}`, { line1: "34 Pool Road" });

    // Stubbed, never inserted: a live required 'request' definition would block
    // every other spec's work-order save.
    const def = fakeDefinition(`${sh.tag} Gate colour`, true);
    const upserts: Array<{ url: string; body: unknown; prefer: string }> = [];
    const defsRoute = async (route: Route): Promise<void> => {
      if (route.request().method() !== "GET") return route.fallback();
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([def]) });
    };
    const valuesRoute = async (route: Route): Promise<void> => {
      if (route.request().method() !== "POST") return route.fallback();
      upserts.push({
        url: route.request().url(),
        body: route.request().postDataJSON(),
        prefer: route.request().headers()["prefer"] ?? "",
      });
      await route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    };
    const posts: string[] = [];
    const onRequest = (r: PwRequest): void => {
      if (r.method() === "POST" && WORK_ORDERS_REST.test(r.url())) posts.push(r.url());
    };
    await page.route(DEFS_REST, defsRoute);
    await page.route(VALUES_REST, valuesRoute);
    page.on("request", onRequest);
    try {
      await page.goto("/requests/new");
      await chooseType(page, "Repair");
      await expect(page.getByText("Repair Details")).toBeVisible();
      const field = page.locator("label").filter({ hasText: def.display_name }).locator("xpath=following-sibling::input[1]");
      await expect(field).toBeVisible();

      await pickClientOption(page, property.nickname ?? "", label);
      await notesBox(page).fill(`${sh.tag} custom field save`);
      await pickServiceDate(page);
      await pickTech(page, sh.ownerName);

      await saveWorkOrder(page).click();
      await expect(page.getByText(`Required: ${def.display_name}`)).toBeVisible();
      expect(posts, "a work order was inserted with a required field empty").toEqual([]);

      await field.fill("Teal");
      const inserting = nextWrite(page, "work_orders", "POST");
      await saveWorkOrder(page).click();
      const res = await inserting;
      expect(res, "Save Work Order never inserted").not.toBeNull();
      const body = await (res as PwResponse).text();
      expect((res as PwResponse).status(), body.slice(0, 300)).toBe(201);
      const id = insertedId(JSON.parse(body));
      expect(id).toBeTruthy();
      disposeRow("work_orders", id as string);

      await expect.poll(() => upserts.length, { timeout: 15_000 }).toBe(1);
      expect(decodeURIComponent(upserts[0].url)).toContain("on_conflict=field_id,entity_id");
      expect(upserts[0].prefer).toContain("merge-duplicates");
      expect(upserts[0].body).toEqual([
        expect.objectContaining({ field_id: def.id, entity_id: id, value_text: "Teal" }),
      ]);
      await page.waitForURL(/\/requests$/);
    } finally {
      page.off("request", onRequest);
      await page.unroute(DEFS_REST, defsRoute);
      await page.unroute(VALUES_REST, valuesRoute);
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 4. Creating from a lead or a client, on a phone
 * ══════════════════════════════════════════════════════════════════════════ */

function leadBody(tag: string, last: string, phone: string): Record<string, unknown> {
  return {
    ...clientBody(tag, last),
    status: "lead",
    lead_pipeline_status: "lead",
    phone,
    address: `${phone.slice(-3)} Lead Lane`,
    city: "Jupiter",
    state: "FL",
    zip: "33458",
  };
}

const leadBlock = new Block<{ lead: CustomerRow }>(async (sh) => ({
  lead: await insertRow<CustomerRow>(sh.owner.page, "customers", leadBody(sh.tag, "Lead One", "5615550111")),
}));

test.describe("creating from a lead or a client on a phone", () => {
  test.afterAll(async ({ browser }, ti) => {
    await leadBlock.teardown(browser, ti);
  });

  test("Schedule Work Order on a lead prefills the inspection and moves the lead to scheduled", async ({ browser }, ti) => {
    test.skip(!phoneProject(ti), PHONE_ONLY);
    const { sh, seeds } = await leadBlock.get(browser, ti);
    const page = sh.owner.page;
    const lead = seeds.lead;

    await page.goto(`/lead/${lead.id}`);
    await vis(page.getByRole("button", { name: /Schedule Work Order/ })).first().click({ timeout: 30_000 });
    await page.waitForURL(new RegExp(`/requests/new\\?lead=${lead.id}`));
    await expect(createTypeTrigger(page)).toHaveText("New Client Pool Inspection", { timeout: 30_000 });
    await expect(createClientTrigger(page)).toContainText(lead.name, { timeout: 45_000 });
    await pickServiceDate(page);
    await pickTech(page, sh.ownerName);
    const notes = notesBox(page);
    await expect(notes).toHaveValue(new RegExp(`Phone: ${escapeRe(lead.phone ?? "")}`));
    await expect(notes).toHaveValue(new RegExp(`Email: ${escapeRe(lead.email ?? "")}`));
    await expect(notes).toHaveValue(new RegExp(`Address: ${escapeRe(lead.address ?? "")}`));

    const inserting = nextWrite(page, "work_orders", "POST");
    const pipeline = nextWrite(page, "customers", "PATCH");
    await saveWorkOrder(page).click();
    const res = await inserting;
    expect(res, "Save Work Order never inserted").not.toBeNull();
    const body = await (res as PwResponse).text();
    expect((res as PwResponse).status(), body.slice(0, 300)).toBe(201);
    const id = insertedId(JSON.parse(body)) as string;
    disposeRow("work_orders", id);
    expect((await pipeline)?.status(), "the lead's pipeline move was rejected").toBeLessThan(300);

    const row = await workOrder(page, id);
    expect(row).toMatchObject({ customer_id: lead.id, work_order_type: "New Client Pool Inspection", property_id: null });
    const [after] = (await restSelect(page, `customers?select=lead_pipeline_status&id=eq.${lead.id}`)) as CustomerRow[];
    expect(after.lead_pipeline_status).toBe("scheduled");
  });

  test("on a client's page the + opens that client's menu, and Work Order carries the client", async ({ browser }, ti) => {
    test.skip(!phoneProject(ti), PHONE_ONLY);
    const { sh } = await leadBlock.get(browser, ti);
    const page = sh.owner.page;

    await page.goto(`/customer/${sh.client.id}`);
    await expect(vis(page.getByText(sh.client.name)).first()).toBeVisible({ timeout: 30_000 });
    const point = await fabPoint(page);
    expect.soft(
      await buttonAt(page, point),
      "the global MobileCreateFab paints over CustomerDetail's own + (same fixed spot and z-50, rendered later in AppLayout), so the client's scoped menu cannot be tapped",
    ).not.toBe("Create new");

    await page.mouse.click(point.x, point.y);
    await vis(page.getByRole("button", { name: "Work Order", exact: true })).first().click();
    await page.waitForURL(/\/requests\/new/);
    expect.soft(
      page.url(),
      "Work Order from the + on a client's page must start with that client (?customer=), not an empty form",
    ).toContain(`customer=${sh.client.id}`);
  });

  test("on a lead's page the + opens the lead's menu, and Work Order starts the lead's inspection", async ({ browser }, ti) => {
    test.skip(!phoneProject(ti), PHONE_ONLY);
    const { sh, seeds } = await leadBlock.get(browser, ti);
    const page = sh.owner.page;
    const lead = seeds.lead;

    await page.goto(`/lead/${lead.id}`);
    await expect(vis(page.getByRole("button", { name: /Schedule Work Order/ })).first()).toBeVisible({ timeout: 30_000 });
    const point = await fabPoint(page);
    expect(
      await buttonAt(page, point),
      "the global MobileCreateFab paints over LeadDetail's own +, so the lead's scoped menu cannot be tapped",
    ).not.toBe("Create new");

    await page.mouse.click(point.x, point.y);
    await vis(page.getByRole("button", { name: "Work Order", exact: true })).first().click();
    // ?lead= is what the page's Schedule Work Order button sends: it prefills
    // the inspection and moves the pipeline; ?customer= does neither.
    await page.waitForURL(new RegExp(`/requests/new\\?lead=${lead.id}`));
    await expect(createTypeTrigger(page)).toHaveText("New Client Pool Inspection", { timeout: 30_000 });
  });

  test("a work order started from an active client names the client, not a lead, and saves against it", async ({ browser }, ti) => {
    test.skip(!phoneProject(ti), PHONE_ONLY);
    const { sh } = await leadBlock.get(browser, ti);
    const page = sh.owner.page;

    await page.goto(`/requests/new?customer=${sh.client.id}`);
    const trigger = createClientTrigger(page);
    await expect(trigger).toContainText(sh.client.name, { timeout: 45_000 });
    expect.soft(
      ((await trigger.textContent()) ?? "").trim(),
      "an active client is labelled '(Lead)': the trigger appends it for any customer picked without a property (RequestCreate.tsx:477), unlike the preview (:534)",
    ).not.toMatch(/\(Lead\)$/);

    // The recorded product choice (WO-04): a client with exactly one active
    // property gets it preselected, judged from this visit's read of the
    // properties. With none, the work order keeps the client's own address.
    if (sh.property) {
      await expect(
        trigger,
        "the client's only property was not preselected, so the work order would be saved against the billing address",
      ).toHaveText(`${sh.client.name} — ${sh.property.nickname}`, { timeout: 45_000 });
    } else {
      await expect(trigger).toHaveText(sh.client.name);
    }

    await chooseType(page, "Service Call");
    await notesBox(page).fill(`${sh.tag} from client page`);
    await pickServiceDate(page);
    await pickTech(page, sh.ownerName);
    const inserting = nextWrite(page, "work_orders", "POST");
    await saveWorkOrder(page).click();
    const res = await inserting;
    expect(res, "Save Work Order never inserted").not.toBeNull();
    const body = await (res as PwResponse).text();
    expect((res as PwResponse).status(), body.slice(0, 300)).toBe(201);
    const id = insertedId(JSON.parse(body)) as string;
    disposeRow("work_orders", id);

    const row = await workOrder(page, id);
    expect(row?.customer_id).toBe(sh.client.id);
    if (sh.property) {
      expect(row?.property_id, "the work order was not saved against the client's property").toBe(sh.property.id);
      expect(row?.location_override, "a work order at a property must not snapshot the billing address").toBeNull();
    } else {
      expect(row?.property_id).toBeNull();
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 5. The detail page and editing
 * ══════════════════════════════════════════════════════════════════════════ */

const detailBlock = new Block<{ linked: WorkOrderRow }>(async (sh) => ({
  linked: await seedWorkOrder(sh, "detail linked", {
    property_id: sh.property?.id ?? null,
    description: `${sh.tag} the original request text`,
    scheduled_date: daysAhead(45),
  }),
}));

test.describe("detail view and editing", () => {
  test.afterAll(async ({ browser }, ti) => {
    await detailBlock.teardown(browser, ti);
  });

  test("the detail page shows the work order, its request text, and who created and last updated it", async ({ browser }, ti) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-work-orders-7: work_orders records no updated_by until the held migration 20260917150000_work_orders_record_who_last_changed_them.sql is applied; until then the footer names no one for the last change",
    );
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await detailBlock.get(browser, ti);
    const page = sh.owner.page;

    const schemaFaults: string[] = [];
    const onResponse = async (res: PwResponse): Promise<void> => {
      if (res.status() < 400 || !/\/rest\/v1\/(work_orders|work_order_comments|visit_photos|location_photos|profiles)/.test(res.url())) return;
      const text = await res.text().catch(() => "");
      if (/does not exist|could not find|schema cache/i.test(text)) schemaFaults.push(`${res.url()}: ${text.slice(0, 160)}`);
    };
    page.on("response", onResponse);
    try {
      await openDetail(page, seeds.linked.id);
      await expect(vis(page.getByText(sh.client.name, { exact: true })).first()).toBeVisible();
      if (sh.property) await expect(vis(page.getByText(sh.property.nickname ?? "")).first()).toBeVisible();
      await expect(vis(page.getByText(seeds.linked.description ?? "", { exact: true })).first()).toBeVisible();
      await expect(statusTrigger(page)).toHaveText("New");
      await expect(vis(page.getByText("Photos")).first()).toBeVisible();

      const created = page.getByText(/^Created .+ · by /);
      await expect(created).toBeVisible();
      await expect(created, "the creator's name never resolved").not.toHaveText(/by (System|Unknown user)$/);
      const updated = page.getByText(/^Updated .+ · by /);
      await expect(updated).toBeVisible();
      await expect.soft(
        updated,
        "the footer says 'by System' for the last change: RequestDetail.tsx's footer must name someone only when work_orders.updated_by is set",
      ).not.toHaveText(/by System$/, { timeout: 5_000 });
      // The original request text is work_orders.description, asserted visible
      // above. The 'Original note' box that read request.notes, a column this
      // schema never had, is gone.
      expect(schemaFaults, schemaFaults.join("\n")).toEqual([]);
    } finally {
      page.off("response", onResponse);
    }
  });

  test("editing only the title keeps the work order's property", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await detailBlock.get(browser, ti);
    test.skip(!sh.property, PLAN_LIMIT);
    const page = sh.owner.page;
    const property = sh.property as PropertyRow;
    await restoreLink(page, seeds.linked.id, property.id);

    await openDetail(page, seeds.linked.id);
    await vis(page.getByRole("button", { name: "Edit", exact: true })).first().click();
    await expect(page.getByText("Edit Work Order")).toBeVisible();
    const renamed = `${sh.tag} detail linked renamed`;
    await editInput(page, "Title").fill(renamed);
    expect((await saveEdit(page))?.status(), "the edit was rejected").toBeLessThan(300);
    await expect(page.getByText("Work order updated")).toBeVisible();

    const row = await workOrder(page, seeds.linked.id);
    expect(row?.title).toBe(renamed);
    expect.soft(
      row?.property_id ?? null,
      "a title-only edit unlinked the property: startEditing seeds editLocationId from request.location_id (RequestDetail.tsx:359), a column work_orders does not have, and saveEdits writes property_id: null (:288)",
    ).toBe(property.id);
    await restoreLink(page, seeds.linked.id, property.id);
  });

  test("the location editor saves Manual and Saved addresses, and an empty Manual address falls back to the customer's", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await detailBlock.get(browser, ti);
    test.skip(!sh.property, PLAN_LIMIT);
    const page = sh.owner.page;
    const property = sh.property as PropertyRow;
    await restoreLink(page, seeds.linked.id, property.id);

    // ── Manual ────────────────────────────────────────────────────────────────
    await openDetail(page, seeds.linked.id);
    await vis(page.getByRole("button", { name: "Edit", exact: true })).first().click();
    await page.getByRole("button", { name: "Manual", exact: true }).click();
    const manualName = `${sh.tag} side gate`;
    const manualStreet = `${RUN} Fixture Way`;
    await page.getByPlaceholder("Location name (optional)").fill(manualName);
    await page.getByPlaceholder("Street address", { exact: true }).fill(manualStreet);
    await page.getByPlaceholder("City", { exact: true }).fill("Jupiter");
    await page.getByPlaceholder("ST", { exact: true }).fill("FL");
    await page.getByPlaceholder("ZIP", { exact: true }).fill("33458");
    expect((await saveEdit(page))?.status()).toBeLessThan(300);
    await expect(page.getByText("Edit Work Order")).toHaveCount(0);
    let row = await workOrder(page, seeds.linked.id);
    expect(row?.property_id).toBeNull();
    expect(row?.location_override).toMatchObject({
      name: manualName,
      address: manualStreet,
      city: "Jupiter",
      state: "FL",
      zip: "33458",
    });
    await expect(vis(page.getByText(`${manualStreet}, Jupiter, FL, 33458`)).first()).toBeVisible();

    // ── Saved ─────────────────────────────────────────────────────────────────
    await vis(page.getByRole("button", { name: "Edit", exact: true })).first().click();
    await page.getByRole("button", { name: "Saved", exact: true }).click();
    await vis(page.getByRole("combobox").filter({ hasText: /Customer address|Lead address|Pick a location/ })).first().click();
    await page.getByRole("option", { name: new RegExp(`^${escapeRe(property.nickname ?? "")} — `) }).click();
    expect((await saveEdit(page))?.status()).toBeLessThan(300);
    await expect(page.getByText("Edit Work Order")).toHaveCount(0);
    row = await workOrder(page, seeds.linked.id);
    expect(row?.property_id).toBe(property.id);
    expect(row?.location_override).toBeNull();

    // ── Manual, left empty ────────────────────────────────────────────────────
    // No property and no override is a supported state: 'use the customer's own
    // address', the same thing Saved > Customer address writes. Keeping the
    // current location instead would also be correct.
    await openDetail(page, seeds.linked.id);
    await vis(page.getByRole("button", { name: "Edit", exact: true })).first().click();
    await page.getByRole("button", { name: "Manual", exact: true }).click();
    await expect(page.getByPlaceholder("Street address", { exact: true })).toHaveValue("");
    expect((await saveEdit(page))?.status(), "the edit was rejected").toBeLessThan(300);
    await expect(page.getByText("Edit Work Order")).toHaveCount(0);
    row = await workOrder(page, seeds.linked.id);
    if (!row?.property_id && !row?.location_override) {
      const customerLine = `${sh.client.address}, ${sh.client.city}, ${sh.client.state}, ${sh.client.zip}`;
      await expect(vis(page.getByText(customerLine, { exact: true })).first()).toBeVisible();
    }
    await expect(page.getByText("No address on file")).toHaveCount(0);
    expect(mapsCalls.every((a) => ["autocomplete", "place-details", "geocode"].includes(a))).toBe(true);
    await restoreLink(page, seeds.linked.id, property.id);
  });

  test("an edited time outside 6:00 AM to 8:00 PM is refused, as it is on create", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await detailBlock.get(browser, ti);
    const page = sh.owner.page;

    await openDetail(page, seeds.linked.id);
    await vis(page.getByRole("button", { name: "Edit", exact: true })).first().click();
    await editInput(page, "Scheduled Time").fill("23:00");
    // The refusal toast is read while the save's write wait is still running:
    // a refused save sends no PATCH, so that wait only ends at its timeout,
    // after the toast has gone.
    const saving = saveEdit(page, 10_000);
    await expect(
      vis(page.getByText("Service time must be between 6:00 AM and 8:00 PM")).first(),
      "Save gave no refusal for an 11:00 PM visit",
    ).toBeVisible();
    await saving;
    const row = await workOrder(page, seeds.linked.id);
    // scheduled_time is text: the edit stores "23:00" as typed, not "23:00:00".
    expect.soft(
      row?.scheduled_time ?? "",
      "an 11:00 PM visit was saved: RequestCreate refuses times outside 6:00 AM-8:00 PM, saveEdits (RequestDetail.tsx:249) never checks",
    ).not.toMatch(/^23:00(:00)?$/);
    if (sh.property) await restoreLink(page, seeds.linked.id, sh.property.id);
    else await restWrite(page, "PATCH", `work_orders?id=eq.${seeds.linked.id}`, { scheduled_time: null });
  });

});

/* ══════════════════════════════════════════════════════════════════════════
 * 6. Status, archive, assign and delete on the detail page
 * ══════════════════════════════════════════════════════════════════════════ */

interface StatusSeeds {
  triage: WorkOrderRow;
  archive: WorkOrderRow;
  refused: WorkOrderRow;
  doomed: WorkOrderRow;
  quoteId: string;
  jobId: string;
}

const statusBlock = new Block<StatusSeeds>(async (sh) => {
  const page = sh.owner.page;
  const doomed = await seedWorkOrder(sh, "status doomed");
  const quote = await insertRow<{ id: string }>(page, "quotes", {
    customer_id: sh.client.id,
    work_order_id: doomed.id,
    subject: `${sh.tag} status quote`,
    status: "draft",
    amount_total: 0,
  });
  const job = await insertRow<{ id: string }>(page, "jobs", {
    customer_id: sh.client.id,
    work_order_id: doomed.id,
    title: `${sh.tag} status job`,
    status: "unscheduled",
  });
  await insertRow(page, "work_order_comments", {
    work_order_id: doomed.id,
    user_id: sh.owner.userId,
    body: `${sh.tag} doomed comment`,
  });
  return {
    triage: await seedWorkOrder(sh, "status triage", { scheduled_date: daysAhead(45) }),
    archive: await seedWorkOrder(sh, "status archive", { scheduled_date: daysAhead(45) }),
    refused: await seedWorkOrder(sh, "status refused", { scheduled_date: daysAhead(45) }),
    doomed,
    quoteId: quote.id,
    jobId: job.id,
  };
});

test.describe("status controls on the detail page", () => {
  test.afterAll(async ({ browser }, ti) => {
    await statusBlock.teardown(browser, ti);
  });

  test("Triaged stamps who and when once, and Scheduled is written as scheduled", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await statusBlock.get(browser, ti);
    const page = sh.owner.page;
    const id = seeds.triage.id;

    await openDetail(page, id);
    await expect(statusTrigger(page)).toHaveText("New");
    expect((await chooseStatus(page, "Triaged"))?.status(), "triage was rejected").toBeLessThan(300);
    await expect(statusTrigger(page)).toHaveText("Triaged");
    let row = await workOrder(page, id);
    expect(row?.status).toBe("triaged");
    expect(row?.triaged_at, "triaged_at was not stamped").not.toBeNull();
    expect(row?.triaged_by).toBe(sh.owner.userId);
    const firstStamp = Date.parse(row?.triaged_at ?? "");

    expect((await chooseStatus(page, "New"))?.status()).toBeLessThan(300);
    await expect(statusTrigger(page)).toHaveText("New");
    expect((await chooseStatus(page, "Triaged"))?.status()).toBeLessThan(300);
    await expect(statusTrigger(page)).toHaveText("Triaged");
    row = await workOrder(page, id);
    expect(Date.parse(row?.triaged_at ?? ""), "re-triaging moved the original review time").toBe(firstStamp);
    expect(row?.triaged_by).toBe(sh.owner.userId);

    // How the list badges a scheduled row is asserted in the list test.
    expect((await chooseStatus(page, /^scheduled$/i))?.status()).toBeLessThan(300);
    await expect.poll(async () => (await workOrder(page, id))?.status).toBe("scheduled");
  });

  test("a status change the database refuses is reported as refused, not as saved", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await statusBlock.get(browser, ti);
    const page = sh.owner.page;
    const id = seeds.refused.id;

    // 200 [] is exactly what RLS answers a refused UPDATE: no error, no rows.
    const WORK_ORDER_PATCH = new RegExp(`/rest/v1/work_orders\\?.*id=eq\\.${id}`);
    let refusedPatches = 0;
    await page.route(WORK_ORDER_PATCH, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      refusedPatches += 1;
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });
    try {
      await openDetail(page, id);
      await expect(statusTrigger(page)).toHaveText("New");
      await chooseStatus(page, "Closed", 10_000);
      await expect.poll(() => refusedPatches, { message: "the status change never sent its PATCH" }).toBe(1);
      await expect(vis(page.getByText("Couldn't update status")).first(), "a zero-row status update gave no refusal").toBeVisible();
      await expect(page.getByText("Status updated", { exact: true }), "a zero-row status update was reported as saved").toHaveCount(0);
    } finally {
      await page.unroute(WORK_ORDER_PATCH);
    }
    expect((await workOrder(page, id))?.status, "the stubbed write reached the database").toBe("new");
  });

  test("More > Archive closes the work order, and Assigned writes and clears the tech", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await statusBlock.get(browser, ti);
    const page = sh.owner.page;
    const id = seeds.archive.id;

    const dialogs: string[] = [];
    const onDialog = (d: Dialog): void => {
      dialogs.push(d.message());
      void d.dismiss();
    };
    page.on("dialog", onDialog);
    try {
      await openDetail(page, id);
      const archiving = nextWrite(page, "work_orders", "PATCH");
      await moreButton(page).click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
      expect((await archiving)?.status(), "archive was rejected").toBeLessThan(300);
      expect((await workOrder(page, id))?.status).toBe("closed");
      expect(dialogs, "archive asked for confirmation").toEqual([]);
      await expect(page.getByRole("alertdialog")).toHaveCount(0);

      await expect(statusTrigger(page)).toHaveText("Closed");
      const assigned = assignedTrigger(page);
      await expect(assigned, "no Assigned control: get_assignable_staff returned nobody").toBeVisible({ timeout: 20_000 });
      await assigned.click();
      const preferred = sh.ownerName ? page.getByRole("option", { name: sh.ownerName, exact: true }) : null;
      const target =
        preferred && (await preferred.count()) === 1
          ? preferred
          : page.getByRole("option").filter({ hasNotText: /^Unassigned$/ }).first();
      const picked = ((await target.textContent()) ?? "").trim();
      const assigning = nextWrite(page, "work_orders", "PATCH");
      await target.click();
      expect((await assigning)?.status(), "assigning was rejected").toBeLessThan(300);
      const withTech = await workOrder(page, id);
      expect(withTech?.assigned_to, "the Assigned select wrote nothing").not.toBeNull();
      if (sh.ownerName && picked === sh.ownerName) expect(withTech?.assigned_to).toBe(sh.owner.userId);
      await expect(assigned).toHaveText(picked);

      const clearing = nextWrite(page, "work_orders", "PATCH");
      await assigned.click();
      await page.getByRole("option", { name: "Unassigned", exact: true }).click();
      expect((await clearing)?.status()).toBeLessThan(300);
      expect((await workOrder(page, id))?.assigned_to).toBeNull();
    } finally {
      page.off("dialog", onDialog);
    }
  });

  test("More > Delete confirms, removes the work order and its notes, and unlinks its quote and job", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await statusBlock.get(browser, ti);
    const page = sh.owner.page;
    const id = seeds.doomed.id;

    const dialogs: string[] = [];
    const onDialog = (d: Dialog): void => {
      dialogs.push(d.message());
      void d.accept();
    };
    page.on("dialog", onDialog);
    try {
      await openDetail(page, id);
      await moreButton(page).click();
      const deleting = nextWrite(page, "work_orders", "DELETE");
      await page.getByRole("menuitem", { name: "Delete" }).click();
      expect((await deleting)?.status(), "delete was rejected").toBeLessThan(300);
      await page.waitForURL(/\/requests$/);
      expect(dialogs.length, "delete did not ask for confirmation").toBe(1);
    } finally {
      page.off("dialog", onDialog);
    }
    expect(await restSelect(page, `work_orders?select=id&id=eq.${id}`)).toEqual([]);
    expect(await restSelect(page, `work_order_comments?select=id&work_order_id=eq.${id}`)).toEqual([]);
    const [quote] = (await restSelect(page, `quotes?select=work_order_id&id=eq.${seeds.quoteId}`)) as Array<{
      work_order_id: string | null;
    }>;
    expect(quote, "the quote was deleted with the work order").toBeTruthy();
    expect(quote.work_order_id).toBeNull();
    const [job] = (await restSelect(page, `jobs?select=work_order_id&id=eq.${seeds.jobId}`)) as Array<{
      work_order_id: string | null;
    }>;
    expect(job, "the job was deleted with the work order").toBeTruthy();
    expect(job.work_order_id).toBeNull();
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 7. Phone surfaces
 * ══════════════════════════════════════════════════════════════════════════ */

const phoneBlock = new Block<{ sheet: WorkOrderRow; doomed: WorkOrderRow; card: WorkOrderRow }>(async (sh) => ({
  sheet: await seedWorkOrder(sh, "phone sheet"),
  doomed: await seedWorkOrder(sh, "phone doomed"),
  card: await seedWorkOrder(sh, "phone card", { scheduled_date: daysAhead(45) }),
}));

test.describe("phone surfaces", () => {
  test.afterAll(async ({ browser }, ti) => {
    await phoneBlock.teardown(browser, ti);
  });

  test("the detail page hides the tab bar and FAB, and its action sheet archives and deletes", async ({ browser }, ti) => {
    test.skip(!phoneProject(ti), PHONE_ONLY);
    const { sh, seeds } = await phoneBlock.get(browser, ti);
    const page = sh.owner.page;

    await openDetail(page, seeds.sheet.id);
    await expect(vis(page.getByRole("button", { name: "Create new" }))).toHaveCount(0);
    await expect(
      vis(page.getByRole("navigation").filter({ has: page.getByRole("button", { name: "Search", exact: true }) })),
    ).toHaveCount(0);

    await moreButton(page).click();
    const sheet = page.getByRole("dialog", { name: "Work Order Actions" });
    await expect(sheet).toBeVisible();
    for (const name of ["Convert to Quote", "Convert to Job", "Archive", "Delete"]) {
      await expect(sheet.getByRole("button", { name, exact: true })).toBeVisible();
    }
    const archiving = nextWrite(page, "work_orders", "PATCH");
    await sheet.getByRole("button", { name: "Archive", exact: true }).click();
    expect((await archiving)?.status(), "archive from the sheet was rejected").toBeLessThan(300);
    expect((await workOrder(page, seeds.sheet.id))?.status).toBe("closed");

    const accept = (d: Dialog): void => {
      void d.accept();
    };
    page.on("dialog", accept);
    try {
      await openDetail(page, seeds.doomed.id);
      await moreButton(page).click();
      const deleting = nextWrite(page, "work_orders", "DELETE");
      await page.getByRole("dialog", { name: "Work Order Actions" }).getByRole("button", { name: "Delete", exact: true }).click();
      expect((await deleting)?.status(), "delete from the sheet was rejected").toBeLessThan(300);
      await page.waitForURL(/\/requests$/);
    } finally {
      page.off("dialog", accept);
    }
    expect(await restSelect(page, `work_orders?select=id&id=eq.${seeds.doomed.id}`)).toEqual([]);
  });

  test("a technician reaches Work Orders from More and gets cards with no bulk, sort or create controls", async ({ browser }, ti) => {
    test.skip(!phoneProject(ti), PHONE_ONLY);
    test.skip(!hasCreds("tech"), NO_TECH);
    const { sh, seeds } = await phoneBlock.get(browser, ti);
    const tech = await session("tech", browser, ti);
    const page = tech.page;

    await page.goto("/profile");
    const tabBar = vis(
      page.getByRole("navigation").filter({ has: page.getByRole("button", { name: "Search", exact: true }) }),
    ).first();
    await expect(tabBar).toBeVisible({ timeout: 30_000 });
    await tabBar.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Work Orders", exact: true }).click();
    await page.waitForURL(/\/requests$/);

    await listSearch(page).fill(seeds.card.title);
    await expect(vis(page.getByText(sh.client.name, { exact: true })).first()).toBeVisible({ timeout: 45_000 });
    await expect(vis(page.getByRole("columnheader"))).toHaveCount(0);
    await expect(vis(page.getByText(/[⇅↑↓]/))).toHaveCount(0);
    await expect(vis(page.getByRole("checkbox"))).toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: /New Work Order/ }))).toHaveCount(0);
    // exact: a substring match also hits the stats card heading "New work orders".
    await expect(vis(page.getByText("New Work Order", { exact: true }))).toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: "Create new" }))).toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: "More Actions" }))).toHaveCount(0);

    await vis(page.getByText(sh.client.name, { exact: true })).first().click();
    await page.waitForURL(new RegExp(`/requests/${seeds.card.id}$`));
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 8. What a technician and a manager are offered
 * ══════════════════════════════════════════════════════════════════════════ */

const rolesBlock = new Block<{ managerView: WorkOrderRow }>(async (sh) => ({
  managerView: await seedWorkOrder(sh, "roles manager view", { scheduled_date: daysAhead(45) }),
}));

test.describe("roles on the detail page", () => {
  test.afterAll(async ({ browser }, ti) => {
    await rolesBlock.teardown(browser, ti);
  });

  test("a technician reschedules only, cannot delete, and can convert to a job", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    test.skip(!hasCreds("tech"), NO_TECH);
    const { sh } = await rolesBlock.get(browser, ti);
    const tech = await session("tech", browser, ti);
    const page = tech.page;

    const own = await restWrite(page, "POST", "work_orders", {
      customer_id: sh.client.id,
      title: `${sh.tag} tech own`,
      assigned_to: tech.userId,
      created_by: tech.userId,
      scheduled_date: daysAhead(45),
    });
    expect(own.status, `a technician could not create a work order: ${own.text.slice(0, 200)}`).toBe(201);
    const wo = (own.json as WorkOrderRow[])[0];
    disposeRow("work_orders", wo.id);

    const agentTypeCall = page
      .waitForResponse((r) => /\/rest\/v1\/rpc\/get_own_agent_type/.test(r.url()), { timeout: 30_000 })
      .catch(() => null);
    await openDetail(page, wo.id);
    const rpc = await agentTypeCall;
    const agentType = rpc && rpc.ok() ? ((await rpc.json().catch(() => null)) as string | null) : null;

    if (agentType === "technician") {
      await expect(vis(page.getByRole("button", { name: "Reschedule" }))).toHaveCount(1);
      await expect(vis(page.getByRole("button", { name: "Edit", exact: true }))).toHaveCount(0);
      await vis(page.getByRole("button", { name: "Reschedule" })).first().click();
      await expect(page.getByText("Reschedule Work Order")).toBeVisible();
      await expect(vis(page.getByText("Title", { exact: true }))).toHaveCount(0);
      const movedTo = daysAhead(46);
      await editInput(page, "Scheduled Date").fill(movedTo);
      expect((await saveEdit(page))?.status(), "the reschedule was rejected").toBeLessThan(300);
      await expect(page.getByText("Work order rescheduled")).toBeVisible();
      const moved = await workOrder(page, wo.id);
      expect(moved?.scheduled_date, "the new date was not written").toBe(movedTo);
      expect(moved?.title, "a reschedule touched more than the schedule").toBe(wo.title);
      await openDetail(page, wo.id);
    } else {
      ti.annotations.push({
        type: "note",
        description: `get_own_agent_type answered ${JSON.stringify(agentType)} for the technician account, not 'technician'; the reschedule-only branch was not exercised`,
      });
      await expect(vis(page.getByRole("button", { name: /^(Edit|Reschedule)$/ }))).toHaveCount(1);
    }

    // Every viewer gets the status select.
    await expect(statusTrigger(page)).toHaveText("New");

    // ── Delete: refused by the database, so not offered either ────────────────
    await moreButton(page).click();
    await expect(page.getByRole("menuitem", { name: "Convert to Job" })).toBeVisible();
    const quoteOffered = (await page.getByRole("menuitem", { name: "Convert to Quote" }).count()) > 0;
    const deleteOffered = (await page.getByRole("menuitem", { name: "Delete" }).count()) > 0;
    if (deleteOffered) {
      const accept = (d: Dialog): void => {
        void d.accept();
      };
      page.on("dialog", accept);
      try {
        const deleting = nextWrite(page, "work_orders", "DELETE", 15_000);
        await page.getByRole("menuitem", { name: "Delete" }).click();
        await deleting;
        await expect(page.getByText("You don't have permission to delete this work order.")).toBeVisible();
      } finally {
        page.off("dialog", accept);
      }
    } else {
      await page.keyboard.press("Escape");
    }
    expect(
      (await restSelect(page, `work_orders?select=id&id=eq.${wo.id}`)).length,
      "a technician deleted a work order -- role_fence delete has regressed",
    ).toBe(1);
    expect.soft(
      deleteOffered,
      "a technician is offered Delete on their own work order, which the database refuses: canDeleteWorkOrder (src/lib/work-order-rules.ts) and role_fence disagree",
    ).toBe(false);

    // ── Convert to Quote ──────────────────────────────────────────────────────
    // A technician cannot insert quotes (role_fence: quotes insert is owner,
    // dispatcher, office), so either correct product hides the item or makes it
    // lead to the quote form. Offering it and landing on /home is neither.
    if (quoteOffered) {
      await openDetail(page, wo.id);
      await moreButton(page).click();
      await page.getByRole("menuitem", { name: "Convert to Quote" }).click();
      await page.waitForURL((u) => !u.pathname.startsWith("/requests/"), { timeout: 20_000 });
      await settle(page, 8_000);
      expect.soft(
        new URL(page.url()).pathname,
        "Convert to Quote is offered to a technician but dead-ends: QuoteCreate sends anyone but admin/manager to /home (QuoteCreate.tsx:244)",
      ).toMatch(/^\/quotes\/new/);
    }

    // ── Convert to Job ────────────────────────────────────────────────────────
    await openDetail(page, wo.id);
    await moreButton(page).click();
    await page.getByRole("menuitem", { name: "Convert to Job" }).click();
    await page.waitForURL(new RegExp(`/jobs/new\\?.*requestId=${wo.id}`));
    await expect(vis(page.getByPlaceholder("Title", { exact: true })).first()).toHaveValue(wo.title, { timeout: 30_000 });
    const later = vis(page.getByRole("checkbox", { name: "Schedule later" }));
    if ((await later.count()) > 0 && (await later.first().getAttribute("aria-checked")) !== "true") {
      await later.first().click();
    }
    const posting = nextWrite(page, "jobs", "POST");
    await vis(page.getByRole("button", { name: "Save Job" })).first().click();
    const res = await posting;
    expect(res, "Save Job never inserted a job").not.toBeNull();
    const body = await (res as PwResponse).text();
    expect((res as PwResponse).status(), body.slice(0, 300)).toBeLessThan(300);
    const jobs = (await restSelect(
      page,
      `jobs?select=id,work_order_id,customer_id&work_order_id=eq.${wo.id}`,
    )) as Array<{ id: string; work_order_id: string; customer_id: string }>;
    for (const j of jobs) disposeRow("jobs", j.id);
    expect(jobs.length, "the job does not carry work_order_id").toBe(1);
    expect(jobs[0].customer_id).toBe(sh.client.id);
    await expect.poll(async () => (await workOrder(page, wo.id))?.status, { timeout: 15_000 }).toBe("converted");
  });

  test("a manager gets Edit, the status select and the conversions, and no Delete on a work order someone else created", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    test.skip(!hasCreds("manager"), NO_MANAGER);
    const { seeds } = await rolesBlock.get(browser, ti);
    const manager = await session("manager", browser, ti);
    const page = manager.page;

    await openDetail(page, seeds.managerView.id);
    await expect(vis(page.getByRole("button", { name: "Edit", exact: true }))).toHaveCount(1);
    await expect(vis(page.getByRole("button", { name: "Reschedule" }))).toHaveCount(0);
    await expect(statusTrigger(page)).toHaveText("New");
    await moreButton(page).click();
    await expect(page.getByRole("menuitem", { name: "Convert to Job" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Convert to Quote" })).toBeVisible();
    // The product rule (RequestDetail.tsx handleDelete): only the work order's
    // creator or an admin deletes it. The database fence is looser; a UI that is
    // stricter than the database is deliberate.
    await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
    await page.keyboard.press("Escape");
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 9. Notes and custom fields
 * ══════════════════════════════════════════════════════════════════════════ */

const notesBlock = new Block<{ wo: WorkOrderRow }>(async (sh) => ({
  wo: await seedWorkOrder(sh, "notes"),
}));

test.describe("notes and custom fields", () => {
  test.afterAll(async ({ browser }, ti) => {
    await notesBlock.teardown(browser, ti);
  });

  test("a note is saved with its author and removed from its trash icon", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await notesBlock.get(browser, ti);
    const page = sh.owner.page;

    await openDetail(page, seeds.wo.id);
    const body = `${sh.tag} note ${Date.now().toString(36)}`;
    const box = page.getByPlaceholder("Add notes about this work order...");
    await box.fill(body);
    const posting = nextWrite(page, "work_order_comments", "POST");
    await box.locator("xpath=following-sibling::button[1]").click();
    expect((await posting)?.status(), "the note was rejected").toBe(201);
    await expect(page.getByText("Note saved")).toBeVisible();

    const rows = (await restSelect(
      page,
      `work_order_comments?select=id,body,user_id,work_order_id&work_order_id=eq.${seeds.wo.id}&body=eq.${enc(body)}`,
    )) as Array<{ id: string; body: string; user_id: string; work_order_id: string }>;
    expect(rows.length, "the note is not in work_order_comments").toBe(1);
    disposeRow("work_order_comments", rows[0].id);
    expect(rows[0]).toMatchObject({ user_id: sh.owner.userId, work_order_id: seeds.wo.id });

    // One tap deletes your own note: no confirmation is asked for, by design.
    const note = vis(page.getByText(body, { exact: true })).first();
    await expect(note).toBeVisible();
    await note.hover();
    const removing = nextWrite(page, "work_order_comments", "DELETE", 15_000);
    await note
      .locator("xpath=ancestor::div[.//button[@aria-label='Delete note']][1]")
      .getByRole("button", { name: "Delete note" })
      .click();
    expect((await removing)?.status(), "the note delete was rejected").toBeLessThan(300);
    await expect
      .poll(async () => (await restSelect(page, `work_order_comments?select=id&id=eq.${rows[0].id}`)).length)
      .toBe(0);
  });

  test("a manager is not offered the trash icon on the owner's note", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    test.skip(!hasCreds("manager"), NO_MANAGER);
    const { sh, seeds } = await notesBlock.get(browser, ti);
    const seeded = await insertRow<{ id: string; body: string }>(sh.owner.page, "work_order_comments", {
      work_order_id: seeds.wo.id,
      user_id: sh.owner.userId,
      body: `${sh.tag} owner note for the manager`,
    });
    const manager = await session("manager", browser, ti);

    await openDetail(manager.page, seeds.wo.id);
    await expect(vis(manager.page.getByText(seeded.body, { exact: true })).first()).toBeVisible();
    // The UI offers delete to a note's author only (WorkOrderNotes.tsx:99). What
    // the database lets back-office roles remove is not asserted here: job_notes
    // lets back office remove anyone's note, so that is a policy decision.
    await expect(manager.page.getByRole("button", { name: "Delete note" })).toHaveCount(0);
  });

  test("a technician cannot remove, rewrite or sign the owner's note through the API", async ({ browser }, ti) => {
    test.fail(
      ti.project.name === "chromium",
      "Known bug S-wo-notes-delete: work_order_comments lets any staff member delete, rewrite or sign another person's note (fixed by held migration 20260917095000, not yet applied)",
    );
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    test.skip(!hasCreds("tech"), NO_TECH);
    const { sh, seeds } = await notesBlock.get(browser, ti);
    const body = `${sh.tag} owner note a technician tries to change`;
    const seeded = await insertRow<{ id: string; body: string }>(sh.owner.page, "work_order_comments", {
      work_order_id: seeds.wo.id,
      user_id: sh.owner.userId,
      body,
    });
    const tech = await session("tech", browser, ti);
    const stored = async (): Promise<Array<{ body: string; user_id: string }>> =>
      (await restSelect(sh.owner.page, `work_order_comments?select=body,user_id&id=eq.${seeded.id}`)) as Array<{
        body: string;
        user_id: string;
      }>;
    const rowsOf = (json: unknown): Array<{ id?: string }> => (Array.isArray(json) ? (json as Array<{ id?: string }>) : []);

    // A write RLS refuses answers 200 with no rows, so the rows and the stored
    // note are what tell a refusal from a success.
    const del = await restWrite(tech.page, "DELETE", `work_order_comments?id=eq.${seeded.id}`);
    expect(del.status, `unexpected transport failure: ${del.text.slice(0, 200)}`).toBeLessThan(300);
    expect(rowsOf(del.json), "a technician deleted the owner's note").toHaveLength(0);
    expect(await stored(), "the owner's note is gone after a technician's DELETE").toHaveLength(1);

    const patch = await restWrite(tech.page, "PATCH", `work_order_comments?id=eq.${seeded.id}`, {
      body: `${sh.tag} rewritten by a technician`,
    });
    expect(patch.status, `unexpected transport failure: ${patch.text.slice(0, 200)}`).toBeLessThan(300);
    expect(rowsOf(patch.json), "a technician rewrote the owner's note").toHaveLength(0);
    expect((await stored())[0]).toMatchObject({ body, user_id: sh.owner.userId });

    const forged = await restWrite(tech.page, "POST", "work_order_comments", {
      work_order_id: seeds.wo.id,
      user_id: sh.owner.userId,
      body: `${sh.tag} signed as the owner by a technician`,
    });
    const forgedId = rowsOf(forged.json)[0]?.id;
    if (forgedId) disposeRow("work_order_comments", forgedId);
    expect(forged.status, "a technician posted a note signed as the owner").toBe(403);

    const own = await restWrite(tech.page, "POST", "work_order_comments", {
      work_order_id: seeds.wo.id,
      user_id: tech.userId,
      body: `${sh.tag} a technician's own note`,
    });
    const ownId = rowsOf(own.json)[0]?.id;
    if (ownId) disposeRow("work_order_comments", ownId);
    expect(own.status, `a technician's own note was refused: ${own.text.slice(0, 200)}`).toBe(201);
  });

  test("typing into a custom field survives the values load, and Save upserts on field_id,entity_id", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await notesBlock.get(browser, ti);
    const page = sh.owner.page;

    const def = fakeDefinition(`${sh.tag} Chlorine reading`, false);
    let valueReads = 0;
    let firstReadDone = false;
    const upserts: Array<{ url: string; body: unknown; prefer: string }> = [];
    const defsRoute = async (route: Route): Promise<void> => {
      if (route.request().method() !== "GET") return route.fallback();
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([def]) });
    };
    const valuesRoute = async (route: Route): Promise<void> => {
      const method = route.request().method();
      if (method === "GET") {
        valueReads++;
        await new Promise<void>((resolve) => setTimeout(resolve, 5_000));
        await route.fulfill({ status: 200, contentType: "application/json", body: "[]" }).catch(() => undefined);
        firstReadDone = true;
        return;
      }
      if (method === "POST") {
        upserts.push({
          url: route.request().url(),
          body: route.request().postDataJSON(),
          prefer: route.request().headers()["prefer"] ?? "",
        });
        await route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
        return;
      }
      return route.fallback();
    };
    await page.route(DEFS_REST, defsRoute);
    await page.route(VALUES_REST, valuesRoute);
    try {
      await page.goto(`/requests/${seeds.wo.id}`);
      const field = page.locator("label").filter({ hasText: def.display_name }).locator("xpath=following-sibling::input[1]");
      await expect(field).toBeVisible({ timeout: 30_000 });

      const typed = `${RUN}-7.4`;
      await field.fill(typed, { timeout: 5_000 }).catch(() => undefined);
      await page.waitForTimeout(1_500);
      expect.soft(
        await field.inputValue().catch(() => ""),
        "what was typed is wiped while the values load: WorkOrderCustomFields.tsx must not reseed the form from a values read that has not landed",
      ).toBe(typed);

      await expect.poll(() => firstReadDone, { timeout: 20_000 }).toBe(true);
      await page.waitForTimeout(1_000);
      expect.soft(
        valueReads,
        "custom_field_values was requested again and again while the first read was pending (render loop)",
      ).toBeLessThan(5);

      await field.fill(typed);
      await expect(field).toHaveValue(typed);
      await page.getByText("Type Details", { exact: true }).locator("xpath=following-sibling::button[1]").click();
      await expect.poll(() => upserts.length, { timeout: 15_000 }).toBe(1);
      expect(decodeURIComponent(upserts[0].url)).toContain("on_conflict=field_id,entity_id");
      expect(upserts[0].prefer).toContain("merge-duplicates");
      expect(upserts[0].body).toEqual([
        expect.objectContaining({ field_id: def.id, entity_id: seeds.wo.id, value_text: typed }),
      ]);
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    } finally {
      await page.unroute(DEFS_REST, defsRoute);
      await page.unroute(VALUES_REST, valuesRoute);
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 10. Photos (desktop and phone)
 * ══════════════════════════════════════════════════════════════════════════ */

const photoBlock = new Block<{ wo: WorkOrderRow }>(async (sh) => ({
  wo: await seedWorkOrder(sh, "photos", { property_id: sh.property?.id ?? null }),
}));

test.describe("photos", () => {
  test.afterAll(async ({ browser }, ti) => {
    await photoBlock.teardown(browser, ti);
  });

  test("an uploaded photo is recorded against this work order and appears in its gallery", async ({ browser }, ti) => {
    const { sh, seeds } = await photoBlock.get(browser, ti);
    const page = sh.owner.page;

    const galleryReads: string[] = [];
    const onRequest = (r: PwRequest): void => {
      if (r.method() === "GET" && /\/rest\/v1\/location_photos(\?|$)/.test(r.url())) galleryReads.push(r.url());
    };
    page.on("request", onRequest);
    try {
      await openDetail(page, seeds.wo.id);
      const upload = page.locator('input[type="file"][multiple]');
      await expect(upload).toHaveCount(1);
      if (phoneProject(ti)) {
        await expect(page.locator('input[type="file"][capture="environment"]')).toHaveCount(1);
        await expect(vis(page.getByRole("button", { name: "Camera" }))).toHaveCount(1);
      } else {
        await expect(vis(page.getByRole("button", { name: "Camera" }))).toHaveCount(0);
      }

      const jpeg = await makeJpeg(page);
      expect(jpeg.length).toBeGreaterThan(5_000);
      const stored = page.waitForRequest(
        (r) =>
          r.method() === "POST" &&
          /\/storage\/v1\/object\/location-photos\/.+\.jpg/.test(r.url()) &&
          !/\/d(320|1200)\//.test(r.url()),
        { timeout: 60_000 },
      );
      await upload.setInputFiles({ name: `${sh.tag}.jpg`, mimeType: "image/jpeg", buffer: jpeg });
      const req = await stored;
      const objectPath = decodeURIComponent(new URL(req.url()).pathname.split("/storage/v1/object/location-photos/")[1] ?? "");
      const photoId = (objectPath.split("/").pop() ?? "").replace(/\.jpg$/, "");
      const company = objectPath.split("/")[0];
      // Registered before any assertion can throw.
      disposeStorage([objectPath, `${company}/d320/${photoId}.jpg`, `${company}/d1200/${photoId}.jpg`]);
      disposeRow("visit_photos", photoId);

      await expect(page.getByText(/^\d+ photos? uploaded$/).first(), "the upload was not confirmed").toBeVisible({
        timeout: 60_000,
      });
      const [row] = (await restSelect(
        page,
        `visit_photos?select=id,property_id,work_order_id,taken_by,storage_path&id=eq.${photoId}`,
      )) as Array<{ id: string; property_id: string | null; work_order_id: string | null; taken_by: string | null; storage_path: string }>;
      expect(row, "the upload left no visit_photos row").toBeTruthy();
      expect(row.taken_by).toBe(sh.owner.userId);
      expect(row.storage_path).toBe(`location-photos/${objectPath}`);
      expect.soft(
        row.work_order_id,
        "the photo is not recorded against the work order: UploadLocationPhotoOpts has no work-order field, so visit_photos.work_order_id is never written",
      ).toBe(seeds.wo.id);
      if (sh.property) {
        expect.soft(
          row.property_id,
          "the photo lost the work order's property: RequestDetail passes request.location_id (RequestDetail.tsx:829), which is always undefined",
        ).toBe(sh.property.id);
      }
      expect.soft(
        galleryReads.length,
        "the gallery never asks for photos: with locationId null RequestPhotos returns [] without a query (RequestPhotos.tsx:52)",
      ).toBeGreaterThan(0);
      await expect.soft(
        page.getByText("No photos yet — tap to add"),
        "the work order's gallery stays empty after a successful upload",
      ).toHaveCount(0, { timeout: 10_000 });
    } finally {
      page.off("request", onRequest);
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 11. Contact links, print and the portal
 * ══════════════════════════════════════════════════════════════════════════ */

interface ContactSeeds {
  lead: CustomerRow;
  portalClient: CustomerRow;
  leadWo: WorkOrderRow;
  clientWo: WorkOrderRow;
}

const contactBlock = new Block<ContactSeeds>(async (sh) => {
  const lead = await insertRow<CustomerRow>(sh.owner.page, "customers", leadBody(sh.tag, "Lead Contact", "5615550131"));
  const portalClient = await insertRow<CustomerRow>(sh.owner.page, "customers", clientBody(sh.tag, "Portal"));
  return {
    lead,
    portalClient,
    leadWo: await seedWorkOrder(sh, "contact lead", { customer_id: lead.id }),
    clientWo: await seedWorkOrder(sh, "contact client", { property_id: sh.property?.id ?? null }),
  };
});

test.describe("contact links, print and portal requests", () => {
  test.afterAll(async ({ browser }, ti) => {
    await contactBlock.teardown(browser, ti);
  });

  test("the contact links dial, copy, email, and open the lead, the client and the property", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), DESKTOP_ONLY);
    const { sh, seeds } = await contactBlock.get(browser, ti);
    const page = sh.owner.page;
    const phone = seeds.lead.phone ?? "";
    const email = seeds.lead.email ?? "";

    await openDetail(page, seeds.leadWo.id);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });

    const dial = vis(page.getByRole("link", { name: phone, exact: true })).first();
    await expect(dial).toHaveAttribute("href", `quo://dial?number=${enc(phone)}`);
    await dial.locator("xpath=following-sibling::button[1]").click();
    await expect(page.getByText("Phone number copied")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(phone);
    await expect(vis(page.getByRole("link", { name: email, exact: true })).first()).toHaveAttribute("href", `mailto:${email}`);

    // A lead's own address is not a property page.
    const leadAddress = vis(page.getByText(`${seeds.lead.address}, Jupiter, FL, 33458`, { exact: true })).first();
    await expect(leadAddress.locator("xpath=ancestor::button[1]")).toBeDisabled();
    await vis(page.getByRole("button", { name: seeds.lead.name, exact: true })).first().click();
    await page.waitForURL(new RegExp(`/lead/${seeds.lead.id}$`));

    await openDetail(page, seeds.clientWo.id);
    await vis(page.getByRole("button", { name: sh.client.name, exact: true })).first().click();
    await page.waitForURL(new RegExp(`/customer/${sh.client.id}$`));

    if (sh.property) {
      await openDetail(page, seeds.clientWo.id);
      const propertyButton = vis(page.getByRole("button", { name: new RegExp(`^${escapeRe(sh.property.nickname ?? "")}`) })).first();
      await expect(propertyButton).toBeEnabled();
      await propertyButton.click();
      await page.waitForURL(new RegExp(`/location/${sh.property.id}$`));
    }
  });

  test("More > Print prints the page", async ({ browser }, ti) => {
    test.skip(
      phoneProject(ti),
      "Desktop More menu; the phone action sheet's Print is asserted in roles-shell-dashboards-search.spec.ts",
    );
    const { sh, seeds } = await contactBlock.get(browser, ti);
    const page = sh.owner.page;

    await page.addInitScript(() => {
      const w = window as unknown as { __e2ePrints: number; print: () => void };
      w.__e2ePrints = 0;
      w.print = () => {
        w.__e2ePrints += 1;
      };
    });
    await openDetail(page, seeds.clientWo.id);
    await moreButton(page).click();
    await page.getByRole("menuitem", { name: "Print" }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __e2ePrints?: number }).__e2ePrints ?? 0))
      .toBe(1);
  });

  test("a portal service request lands as a new work order the office can find and filter", async ({ browser }, ti) => {
    test.skip(phoneProject(ti), "One create_request per run (rate limited per token and IP); it runs in the chromium project");
    const { sh, seeds } = await contactBlock.get(browser, ti);
    const page = sh.owner.page;

    const token = `e2e${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}`;
    await insertRow(page, "client_portal_tokens", {
      customer_id: seeds.portalClient.id,
      token,
      revoked: false,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });

    const title = `${sh.tag} portal request`;
    const created = await invokeFunction(page, "client-portal", {
      token,
      action: "create_request",
      title,
      description: `${sh.tag} the heater clicks and will not light`,
    });
    if (created.status === 429) {
      test.skip(true, "client-portal create_request is rate limited right now (5/hour per token, 20/hour per IP)");
    }
    expect(created.status, created.body.slice(0, 300)).toBe(200);
    const request = (created.json as { request?: WorkOrderRow }).request;
    expect(request?.id, "create_request returned no work order").toBeTruthy();
    disposeRow("work_orders", (request as WorkOrderRow).id);
    const id = (request as WorkOrderRow).id;

    const row = await workOrder(page, id);
    expect(row).toMatchObject({
      customer_id: seeds.portalClient.id,
      title,
      property_id: null,
      status: "new",
    });
    // The deployed function may still write the legacy "service"; the office
    // reads both as Service Call (WO-17).
    expect(canonicalWorkOrderType((row as { work_order_type?: string | null }).work_order_type)).toBe("Service Call");

    const listed = await invokeFunction(page, "client-portal", { token, action: "list_requests" });
    expect(listed.status, listed.body.slice(0, 300)).toBe(200);
    expect(((listed.json as { requests?: Array<{ id: string }> }).requests ?? []).map((r) => r.id)).toContain(id);

    await openList(page);
    await listSearch(page).fill(title);
    await expect(listHeading(page)).toHaveText(resultsText(1));
    await expect(tableRows(page).first().locator("td").nth(1)).toHaveText(seeds.portalClient.name);
    const keeps = await typeOptionKeeping(page);
    expect.soft(
      keeps,
      "no Type filter option selects a portal request: its type 'service' (client-portal/index.ts:1866) is not one the office UI knows (Requests.tsx:38)",
    ).not.toBeNull();
  });
});
