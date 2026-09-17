import type {
  BrowserContext,
  Dialog,
  Frame,
  Locator,
  Page,
  Request,
  Response,
  Route,
  TestInfo,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, expect, getCreds, hasCreds, type TestRole } from "./fixtures/auth";
import { invokeFunction, projectUrl, restSelect, restWrite } from "./fixtures/api";
import { NetworkWatcher, settle } from "./fixtures/network";

/**
 * Jobs, from the office's side of the desk.
 *
 * e2e/jobs.spec.ts reads the list and the job page and drives the clock, notes
 * and the trash fence. This file drives every OTHER control an office user
 * reaches for, and checks each one against the row it writes:
 *
 *   the list      status / derived filters, their counts, the Overview cards,
 *                 the Job Type filter, the four sort headers, and the phone list
 *   the trash     bulk Delete, the Trash view, Restore and Delete Forever, and
 *                 the manager's list, which offers none of them
 *   the form      a fully specified create from a client page, the "Save and…"
 *                 menu, "Create new item", the phone catalog sheet, edit-save,
 *                 clone, and a technician on the edit form
 *   the job page  header status, Reopen, rename, the Assignment card, the money
 *                 panels (expenses, margin, time entries, show_costs, the rail)
 *                 and the extras (CSV, print, client preview, history, client
 *                 card, the controls shipped disabled)
 *
 * KNOWN BUGS. Every test asserts the CORRECT behaviour. A test marked
 * `test.fail(...)` fails today because of a known bug listed in
 * docs/e2e-known-bugs-2026-09-16.md (the marker names the claim ids). When the
 * bug is fixed, Playwright reports that test as "expected to fail, but passed";
 * take the marker off then. The defect checks inside those tests are
 * `expect.soft`, so one bug does not hide the next check in the same journey.
 *
 * Not asserted, on purpose: the database is deliberately looser than the UI
 * for jobs (20260827120000_role_fence_in_the_database.sql puts jobs under
 * FIELD WORK, where UPDATE stays open to every staff role and only DELETE
 * narrows). So a technician's REST write to jobs.status or jobs.deleted_at, and
 * a dispatcher's REST DELETE of a job, are not treated as defects here.
 *
 * SHARED TENANT RULES this file keeps:
 *   - every row is created by this file, carries a tag of the form
 *     E2E-JO-<PROJECT>-<run>-<what>, hangs off a customer of its own, and is
 *     registered for removal the instant it exists (`onCleanup`), drained in
 *     afterEach whether the test passed or not;
 *   - list counts are recomputed only from the jobs and invoices responses the
 *     page itself received, never from a separate tenant-wide read;
 *   - dated jobs that carry an assignee are 30+ days away from today, so nothing
 *     lands on a technician's route for today, and nobody is ever clocked in;
 *   - messaging and Stripe-creating edge functions are intercepted on every
 *     context this file opens; company_settings and document_settings are
 *     stubbed on the GET, never written;
 *   - the storage objects this file uploads (a photo and its two derivatives)
 *     live under the tenant prefix, are named by their own uuid, and are
 *     removed in cleanup;
 *   - activity_log is the one exception: the role fence lets nobody update or
 *     delete the audit log, so the rows the app (and the Job history check)
 *     write about this file's jobs stay behind, recognisable by their tagged
 *     entity_label.
 */

/* ── Plumbing ─────────────────────────────────────────────────────────────── */

/** Only what is on screen. Desktop and phone trees are both mounted on these pages. */
const vis = (locator: Locator): Locator => locator.filter({ visible: true });

/** Pixel 7 is 412px wide; Tailwind's `md` is 768. */
function isPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 768;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Integer cents rendered the way src/lib/money.ts renders them. */
const money = (cents: number): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

/** Local calendar date, `offsetDays` from today, as YYYY-MM-DD. */
function localDate(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

/** A CLOSED shift of exactly `minutes`, ending half an hour ago on a minute boundary. */
function closedShift(minutes = 60): { started_at: string; ended_at: string } {
  const end = Math.floor(Date.now() / 60_000) * 60_000 - 30 * 60_000;
  return {
    started_at: new Date(end - minutes * 60_000).toISOString(),
    ended_at: new Date(end).toISOString(),
  };
}

/** Re-read until `done` or the budget runs out; returns the last value either way. */
async function pollUntil<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    value = await read();
  }
  return value;
}

/** The phone's fixed bars swallow a click that auto-scroll leaves under them. */
async function clickCentered(locator: Locator): Promise<void> {
  await locator.evaluate((el) => el.scrollIntoView({ block: "center", inline: "center" }));
  await locator.click();
}

/** What src/pages/JobDetail.tsx csvCell writes for one value. */
function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/* ── Tags and cleanup ─────────────────────────────────────────────────────── */

const RUN = Date.now().toString(36);
let tagSerial = 0;

/** E2E-JO-<PROJECT>-<run><n>-<WHAT>. Unique per call, per project, per run. */
function makeTag(testInfo: TestInfo, what: string): string {
  tagSerial += 1;
  const project = testInfo.project.name.replace(/[^a-z0-9]/gi, "").slice(0, 8).toUpperCase();
  return `E2E-JO-${project}-${RUN}${tagSerial.toString(36)}-${what}`;
}

interface Cleanup {
  label: string;
  run: (page: Page) => Promise<void>;
}

/**
 * Everything the current test created, in creation order. Drained in reverse,
 * which is children before parents for free: a customer's purge is registered
 * first and therefore runs last.
 */
let cleanups: Cleanup[] = [];

function onCleanup(label: string, run: (page: Page) => Promise<void>): void {
  cleanups.push({ label, run });
}

function disposeRest(path: string): void {
  onCleanup(path, async (page) => {
    const res = await restWrite(page, "DELETE", path);
    if (res.status >= 300) throw new Error(`${res.status} ${res.text.slice(0, 160)}`);
  });
}

async function drainCleanups(page: Page): Promise<void> {
  const pending = [...cleanups].reverse();
  cleanups = [];
  const stuck: string[] = [];
  for (const c of pending) {
    try {
      await c.run(page);
    } catch (e) {
      stuck.push(`${c.label} → ${(e as Error).message.slice(0, 200)}`);
    }
  }
  expect(stuck, `cleanup left rows behind in the shared tenant:\n${stuck.join("\n")}`).toEqual([]);
}

test.afterEach(async ({ signedIn }) => {
  await drainCleanups(signedIn);
});

/* ── Outbound guard ───────────────────────────────────────────────────────── */

interface OutboundCall {
  fn: string;
  action: string | null;
  body: Record<string, unknown> | null;
}

const MESSAGING_OR_STRIPE_FN =
  /\/functions\/v1\/(send-[a-z0-9-]+|quo-comms[a-z0-9-]*|collect-deposit|create-subscription-checkout|billing-portal)(?:[/?]|$)/;
const STRIPE_INVOICE_ACTIONS = new Set([
  "collect_payment",
  "auto_charge",
  "refund_charge",
  "get_charge_detail",
  "finalize",
  "send",
]);
const STRIPE_PORTAL_ACTIONS = new Set([
  "create_payment_intent",
  "confirm_payment",
  "wallet",
  "create_setup_intent",
  "delete_payment_method",
  "create_deposit_payment_intent",
  "confirm_deposit_payment",
]);

function corsHeaders(): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, x-client-info, apikey, content-type, x-region",
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "content-type": "application/json",
  };
}

function jsonBody(req: Request): Record<string, unknown> | null {
  try {
    const value: unknown = req.postDataJSON();
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function stubFunction(route: Route, calls: OutboundCall[]): Promise<void> {
  const req = route.request();
  if (req.method() === "OPTIONS") {
    await route.fulfill({ status: 204, headers: corsHeaders() });
    return;
  }
  const fn = /\/functions\/v1\/([^/?]+)/.exec(req.url())?.[1] ?? "unknown";
  const body = jsonBody(req);
  calls.push({ fn, action: typeof body?.action === "string" ? body.action : null, body });
  await route.fulfill({
    status: 200,
    headers: corsHeaders(),
    body: JSON.stringify({ success: true, sent: true, id: "e2e_stubbed", url: "https://example.test/e2e-stub" }),
  });
}

const guardedContexts = new WeakMap<BrowserContext, OutboundCall[]>();

/**
 * Nothing this file does may text, email or charge anybody. Installed on the
 * CONTEXT, so every page and every navigation in it is covered. Returns the
 * calls that were intercepted, for tests that assert on them.
 */
async function guardOutbound(context: BrowserContext): Promise<OutboundCall[]> {
  const existing = guardedContexts.get(context);
  if (existing) return existing;
  const calls: OutboundCall[] = [];
  guardedContexts.set(context, calls);
  await context.route(MESSAGING_OR_STRIPE_FN, (route) => stubFunction(route, calls));
  await context.route(/\/functions\/v1\/manage-invoices(?:[/?]|$)/, (route) => {
    const body = jsonBody(route.request());
    return typeof body?.action === "string" && STRIPE_INVOICE_ACTIONS.has(body.action)
      ? stubFunction(route, calls)
      : route.fallback();
  });
  await context.route(/\/functions\/v1\/client-portal(?:[/?]|$)/, (route) => {
    const body = jsonBody(route.request());
    return typeof body?.action === "string" && STRIPE_PORTAL_ACTIONS.has(body.action)
      ? stubFunction(route, calls)
      : route.fallback();
  });
  return calls;
}

/* ── Sessions and storage ─────────────────────────────────────────────────── */

async function readAccessToken(page: Page): Promise<string> {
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

let anonKeyCache: string | null = null;

/** Project URL, anon key and the page's own token, for the storage API. */
async function storageConn(page: Page): Promise<{ url: string; headers: Record<string, string> }> {
  const url = await projectUrl(page);
  if (!anonKeyCache) {
    const seen = page.waitForRequest((r) => /\/rest\/v1\//.test(r.url()) && !!r.headers()["apikey"], {
      timeout: 30_000,
    });
    await page.goto("/jobs");
    anonKeyCache = (await seen).headers()["apikey"];
  }
  const token = await readAccessToken(page);
  return { url, headers: { Authorization: `Bearer ${token}`, apikey: anonKeyCache ?? "" } };
}

/** A 1x1 JPEG. Its bytes are irrelevant; its existence in the bucket is the subject. */
const TINY_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64",
);

/** Uploads TINY_JPEG to `path` in location-photos and registers its removal. */
async function uploadTestObject(page: Page, path: string): Promise<string> {
  const conn = await storageConn(page);
  const res = await page.request.post(`${conn.url}/storage/v1/object/location-photos/${path}`, {
    headers: { ...conn.headers, "Content-Type": "image/jpeg", "x-upsert": "true" },
    data: TINY_JPEG,
    failOnStatusCode: false,
    timeout: 30_000,
  });
  if (res.ok()) {
    onCleanup(`storage location-photos/${path}`, async (p) => {
      const c = await storageConn(p);
      const del = await p.request.fetch(`${c.url}/storage/v1/object/location-photos/${path}`, {
        method: "DELETE",
        headers: c.headers,
        failOnStatusCode: false,
      });
      // Already gone is fine — Delete Forever may have removed it.
      if (del.status() >= 500) throw new Error(`storage delete ${del.status()}`);
    });
  }
  expect(res.status(), `could not upload the test photo: ${(await res.text()).slice(0, 200)}`).toBeLessThan(300);
  return path;
}

async function objectExists(page: Page, path: string): Promise<boolean> {
  const conn = await storageConn(page);
  // Asks the bucket's object table, not for the object itself: an authenticated
  // GET kept answering 200 from the storage CDN after the app had removed the
  // file (the cleanup's own DELETE then got "not found"), which read as "kept".
  const slash = path.lastIndexOf("/");
  const folder = path.slice(0, slash);
  const file = path.slice(slash + 1);
  const res = await page.request.post(`${conn.url}/storage/v1/object/list/location-photos`, {
    headers: { ...conn.headers, "Content-Type": "application/json" },
    data: { prefix: folder, search: file, limit: 10, offset: 0 },
    failOnStatusCode: false,
  });
  expect(res.status(), `could not list location-photos/${folder}: ${(await res.text()).slice(0, 200)}`).toBeLessThan(300);
  const rows = (await res.json()) as Array<{ name?: string }>;
  return rows.some((r) => r.name === file);
}

/* ── Rows ─────────────────────────────────────────────────────────────────── */

interface Profile {
  id: string;
  user_id: string | null;
  full_name: string | null;
  company_id: string | null;
}

interface CustomerRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
}

interface PropertyRow {
  id: string;
  nickname: string | null;
  line1: string | null;
}

interface JobRow {
  id: string;
  job_number: number | null;
  title: string;
  status: string;
  scheduled_date: string | null;
  scheduled_time: string | null;
  completed_at: string | null;
  deleted_at: string | null;
  description: string | null;
  estimated_cost_cents: number;
  actual_cost_cents: number;
  assigned_agent_id: string | null;
  salesperson_id: string | null;
  priority: string;
  job_type: string;
  quote_id: string | null;
  customer_id: string;
  property_id: string | null;
}

const JOB_COLS =
  "id,job_number,title,status,scheduled_date,scheduled_time,completed_at,deleted_at,description," +
  "estimated_cost_cents,actual_cost_cents,assigned_agent_id,salesperson_id,priority,job_type,quote_id," +
  "customer_id,property_id";

async function profileFor(page: Page, role: TestRole): Promise<Profile | null> {
  if (!hasCreds(role)) return null;
  const rows = (await restSelect(
    page,
    `profiles?select=id,user_id,full_name,company_id&email=eq.${encodeURIComponent(getCreds(role).email)}`,
  )) as Profile[];
  return rows[0] ?? null;
}

/** The technician when that account exists, otherwise the owner: somebody assignable. */
async function crewMember(page: Page): Promise<Profile & { user_id: string; full_name: string }> {
  const tech = await profileFor(page, "tech");
  const who = tech?.user_id && tech.full_name ? tech : await profileFor(page, "owner");
  expect(who?.user_id, "neither the technician nor the owner has a profile in this tenant").toBeTruthy();
  expect(who?.full_name, "the assignable profile has no full_name to pick it by").toBeTruthy();
  return who as Profile & { user_id: string; full_name: string };
}

/** Somebody else assignable, told apart from `crew` on screen by name: the owner, or else the manager. */
async function secondMember(
  page: Page,
  crew: { user_id: string; full_name: string },
): Promise<Profile & { user_id: string; full_name: string }> {
  for (const role of ["owner", "manager"] as const) {
    const who = await profileFor(page, role);
    if (who?.user_id && who.full_name && who.user_id !== crew.user_id && who.full_name !== crew.full_name) {
      return who as Profile & { user_id: string; full_name: string };
    }
  }
  throw new Error("no second assignable profile with its own full_name in this tenant (owner or manager)");
}

/** Insert one row through the signed-in session, registering its removal before any assertion. */
async function insertRow<T extends { id: string }>(
  page: Page,
  table: string,
  body: Record<string, unknown>,
  select = "id",
): Promise<T> {
  const res = await restWrite(page, "POST", `${table}?select=${select}`, body);
  const row = Array.isArray(res.json) ? (res.json[0] as T | undefined) : undefined;
  if (row?.id) disposeRest(`${table}?id=eq.${row.id}`);
  expect(res.status, `could not seed ${table}: ${res.status} ${res.text.slice(0, 300)}`).toBeLessThan(300);
  expect(row?.id, `seeding ${table} returned no row`).toBeTruthy();
  return row as T;
}

/** Everything that can hang off one of this file's customers, then the customer. */
async function purgeCustomer(page: Page, customerId: string): Promise<void> {
  const problems: string[] = [];
  const invoices = (await restSelect(page, `invoices?select=id&customer_id=eq.${customerId}`)) as Array<{ id: string }>;
  for (const inv of invoices) {
    // The delete ACTION: Stripe-free while stripe_invoice_id is null, and it
    // clears the invoice's line items with it.
    const r = await invokeFunction(page, "manage-invoices", { action: "delete", invoice_id: inv.id });
    if (r.status >= 300) problems.push(`invoice ${inv.id} → ${r.status} ${r.body.slice(0, 120)}`);
  }
  const jobs = (await restSelect(page, `jobs?select=id&customer_id=eq.${customerId}`)) as Array<{ id: string }>;
  const paths: string[] = [];
  if (jobs.length > 0) {
    const inList = jobs.map((j) => j.id).join(",");
    paths.push(`expenses?job_id=in.(${inList})`, `visit_photos?job_id=in.(${inList})`, `visits?job_id=in.(${inList})`);
  }
  paths.push(
    `jobs?customer_id=eq.${customerId}`,
    `quotes?customer_id=eq.${customerId}`,
    `properties?customer_id=eq.${customerId}`,
    `customers?id=eq.${customerId}`,
  );
  for (const path of paths) {
    const res = await restWrite(page, "DELETE", path).catch((e: Error) => ({ status: 599, text: e.message, json: null }));
    if (res.status >= 300) problems.push(`${path} → ${res.status} ${res.text.slice(0, 120)}`);
  }
  if (problems.length > 0) throw new Error(problems.join("; "));
}

async function seedCustomer(page: Page, tag: string): Promise<CustomerRow> {
  // sync_customer_display_name rewrites `name` as "first last", so the tag
  // leads the FIRST name.
  const res = await restWrite(page, "POST", "customers?select=id,name,email,phone", {
    first_name: tag,
    last_name: "Office",
    name: `${tag} Office`,
    email: `${tag.toLowerCase()}@example.test`,
    phone: "555-0142",
    status: "active",
  });
  const row = Array.isArray(res.json) ? (res.json[0] as CustomerRow | undefined) : undefined;
  if (row?.id) onCleanup(`customer ${row.id}`, (p) => purgeCustomer(p, row.id));
  expect(res.status, `could not seed a customer: ${res.status} ${res.text.slice(0, 300)}`).toBeLessThan(300);
  expect(row?.id, "seeding customers returned no row").toBeTruthy();
  return row as CustomerRow;
}

async function seedProperty(page: Page, customerId: string, tag: string): Promise<PropertyRow> {
  return insertRow<PropertyRow>(
    page,
    "properties",
    {
      customer_id: customerId,
      nickname: `${tag} Pool`,
      line1: `${tag} 1 Poolside Way`,
      city: "Tampa",
      state: "FL",
      postal_code: "33601",
      active: true,
    },
    "id,nickname,line1",
  );
}

async function seedJob(
  page: Page,
  customerId: string,
  title: string,
  extra: Record<string, unknown> = {},
): Promise<JobRow> {
  const row = await insertRow<JobRow>(
    page,
    "jobs",
    { title, customer_id: customerId, status: "scheduled", job_type: "service_call", ...extra },
    JOB_COLS,
  );
  return row;
}

async function readJob(page: Page, id: string): Promise<JobRow | null> {
  const rows = (await restSelect(page, `jobs?select=${JOB_COLS}&id=eq.${id}`)) as JobRow[];
  return rows[0] ?? null;
}

/** Jobs the APP created, found by their unique title and registered for removal. */
async function adoptJobsTitled(page: Page, title: string, excludeId?: string): Promise<JobRow[]> {
  const rows = await pollUntil(
    async () =>
      ((await restSelect(
        page,
        `jobs?select=${JOB_COLS}&title=eq.${encodeURIComponent(title)}` + (excludeId ? `&id=neq.${excludeId}` : ""),
      )) as JobRow[]),
    (r) => r.length > 0,
    20_000,
  );
  for (const r of rows) {
    disposeRest(`jobs?id=eq.${r.id}`);
  }
  return rows;
}

/* ── UI helpers ───────────────────────────────────────────────────────────── */

/** Past the job page's textless spinner. "Job Stage" renders for every role and layout. */
async function jobPageReady(page: Page): Promise<void> {
  await expect(vis(page.getByText("Job Stage", { exact: true })).first()).toBeVisible({ timeout: 30_000 });
}

/** The value half of a DetailRow / TotalsRow: `<span>{label}</span><span>{value}</span>`. */
function fieldValue(page: Page, label: string): Locator {
  return vis(page.getByText(label, { exact: true })).first().locator("xpath=following-sibling::span[1]");
}

/** Desktop "Search jobs..." (three dots) or the phone's toggled "Search jobs…" (U+2026). */
async function searchJobs(page: Page, text: string): Promise<void> {
  const desktop = vis(page.getByPlaceholder("Search jobs...", { exact: true }));
  if ((await desktop.count()) > 0) {
    await desktop.first().fill(text);
    return;
  }
  const phoneBox = vis(page.getByPlaceholder("Search jobs…", { exact: true }));
  if ((await phoneBox.count()) === 0) {
    await vis(page.locator("main").getByRole("button", { name: "Search", exact: true })).first().click();
  }
  await vis(page.getByPlaceholder("Search jobs…", { exact: true })).first().fill(text);
}

/**
 * Open a Radix dropdown. A click on its trigger while the previous menu is
 * still animating closed is swallowed by the dismiss layer, so wait for that
 * menu to go and retry the click until items render.
 */
async function openMenuFrom(page: Page, trigger: Locator): Promise<void> {
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(async () => {
    if ((await page.getByRole("menuitem").count()) === 0) await trigger.click();
    await expect(page.getByRole("menuitem").first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}

async function openMore(page: Page): Promise<void> {
  await openMenuFrom(page, vis(page.locator("main").getByRole("button", { name: "More", exact: true })).first());
}

async function chooseStatus(page: Page, label: string): Promise<void> {
  const trigger = vis(page.getByRole("combobox", { name: "Job status" })).first();
  await expect(trigger).toBeEnabled({ timeout: 20_000 });
  await trigger.click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

/** The Select trigger that follows a `<Label>` in JobCreate's create layout. */
function labelledTrigger(page: Page, label: string): Locator {
  return vis(page.locator("label").filter({ hasText: new RegExp(`^${escapeRe(label)}$`) }))
    .first()
    .locator("xpath=following-sibling::button[1]");
}

interface LineInput {
  name: string;
  cost: string;
  price: string;
  desc: string;
}

/**
 * Fill one JobLineItemRow. Cost, price and description go in BEFORE the name:
 * typing a name opens the catalog dropdown underneath it, and that dropdown
 * covers the fields below until a mousedown lands outside it.
 */
async function fillLine(page: Page, index: number, line: LineInput): Promise<void> {
  const nameInput = vis(page.getByPlaceholder("Search or type product/service name")).nth(index);
  const row = nameInput.locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' mb-6 ')][1]");
  await row.getByPlaceholder("$0.00").nth(0).fill(line.cost);
  await row.getByPlaceholder("$0.00").nth(1).fill(line.price);
  await row.getByPlaceholder("Description").fill(line.desc);
  await nameInput.fill(line.name);
  // A mousedown outside the name field closes the dropdown without choosing
  // anything — in particular without "Create new item".
  await row.getByText("Quantity", { exact: true }).click();
}

/** The chevron beside Save Job, which opens the "Save and…" menu. */
async function openSaveAndMenu(page: Page): Promise<void> {
  const save = vis(page.getByRole("button", { name: "Save Job", exact: true })).first();
  await clickCentered(save.locator("xpath=following-sibling::button[1]"));
  await expect(page.getByRole("menuitem").first()).toBeVisible();
}

function isJobsPost(r: Request | Response): boolean {
  const req = "request" in r ? r.request() : r;
  return req.method() === "POST" && /\/rest\/v1\/jobs(\?|$)/.test(req.url());
}

function cardWithHeading(page: Page, heading: string): Locator {
  return vis(page.getByRole("heading", { name: heading, exact: true }))
    .first()
    .locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' rounded-2xl ')][1]");
}

function toast(page: Page, text: string | RegExp): Locator {
  return page.getByRole("status").filter({ hasText: text }).first();
}

async function expectActivity(page: Page, entityId: string, action: string | string[], label?: string): Promise<void> {
  const actions = Array.isArray(action) ? action : [action];
  const rows = await pollUntil(
    async () =>
      (await restSelect(
        page,
        `activity_log?select=action,entity_label&entity_id=eq.${entityId}&action=in.(${actions.join(",")})`,
      )) as Array<{ action: string; entity_label: string | null }>,
    (r) => r.length > 0 && (!label || r.some((x) => x.entity_label === label)),
    20_000,
  );
  expect(rows.length, `no activity_log "${action}" row was written for ${entityId}`).toBeGreaterThan(0);
  if (label) expect(rows.map((r) => r.entity_label), `the "${action}" activity row is not labelled "${label}"`).toContain(label);
}

/* ── List helpers ─────────────────────────────────────────────────────────── */

interface ListJob {
  id: string;
  status: string;
  scheduled_date: string | null;
  estimated_cost: number | string | null;
}

/** Rebuild what paginateAll assembled: pages in offset order, stopping at the first short page. */
async function rebuildPages<T>(pages: Map<number, Promise<T[]>>): Promise<T[]> {
  const out: T[] = [];
  for (const offset of [...pages.keys()].sort((a, b) => a - b)) {
    const rows = await (pages.get(offset) as Promise<T[]>);
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

/** Jobs.tsx's overview maths, re-derived from the rows the page received. */
function computeOverview(jobs: ListJob[], invoiced: Set<string>) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const past30 = new Date(now);
  past30.setDate(past30.getDate() - 30);
  const next30 = new Date(now);
  next30.setDate(next30.getDate() + 30);
  const closed = new Set(["complete", "invoiced", "cancelled"]);
  const day = (d: string, t: string) => new Date(`${d}T${t}`);
  const recent = jobs.filter((j) => !!j.scheduled_date && day(j.scheduled_date, "00:00:00") > past30 && day(j.scheduled_date, "00:00:00") < today);
  const upcoming = jobs.filter((j) => !!j.scheduled_date && day(j.scheduled_date, "00:00:00") > today && day(j.scheduled_date, "00:00:00") < next30);
  const total = (xs: ListJob[]) => xs.reduce((s, j) => s + (Number(j.estimated_cost) || 0), 0);
  return {
    late: jobs.filter((j) => !!j.scheduled_date && day(j.scheduled_date, "23:59:59") < today && !closed.has(j.status)).length,
    actionRequired: jobs.filter((j) => j.status === "unscheduled").length,
    unscheduled: jobs.filter((j) => !j.scheduled_date && !closed.has(j.status)).length,
    requiresInvoicing: jobs.filter((j) => j.status === "complete" && !invoiced.has(j.id)).length,
    recentCount: recent.length,
    recentTotal: total(recent),
    upcomingCount: upcoming.length,
    upcomingTotal: total(upcoming),
  };
}

const dollarsLabel = (n: number): string => `$${n.toLocaleString("en-US", { minimumFractionDigits: 0 })}`;

async function resultsCount(page: Page): Promise<number> {
  const text = await vis(page.getByRole("heading", { level: 2 }).filter({ hasText: /\(\d+ results\)/ }))
    .first()
    .innerText();
  return Number(/\((\d+) results\)/.exec(text)?.[1] ?? Number.NaN);
}

/**
 * Open the desktop Status pill's popover, read every entry called `label`, click
 * the first, close. The pill is a `<div>` with no role; the only other exact
 * "Status" in <main> is the table's sort header, which comes later in the DOM.
 */
async function applyStatusPopover(page: Page, label: string): Promise<number[]> {
  await vis(page.locator("main").getByText("Status", { exact: true })).first().click();
  await expect(vis(page.getByPlaceholder("Search statuses")).first()).toBeVisible();
  const entries = vis(page.getByRole("button").filter({ hasText: new RegExp(`^${escapeRe(label)} \\(\\d+\\)$`) }));
  await expect(entries.first()).toBeVisible();
  const counts = (await entries.allInnerTexts()).map((t) => Number(/\((\d+)\)\s*$/.exec(t.trim())?.[1] ?? Number.NaN));
  await entries.first().click();
  await page.keyboard.press("Escape");
  await expect(vis(page.getByPlaceholder("Search statuses"))).toHaveCount(0);
  return counts;
}

async function seededTitlesShown(page: Page, seeds: JobRow[]): Promise<string[]> {
  const texts = await vis(page.locator("table tbody tr")).allInnerTexts();
  return seeds.filter((s) => texts.some((t) => t.includes(s.title))).map((s) => s.title).sort();
}

async function seededOrder(page: Page, seeds: JobRow[]): Promise<JobRow[]> {
  const texts = await vis(page.locator("table tbody tr")).allInnerTexts();
  const out: JobRow[] = [];
  for (const t of texts) {
    const hit = seeds.find((s) => t.includes(s.title));
    if (hit) out.push(hit);
  }
  return out;
}

function isSortedBy<T>(xs: T[], cmp: (a: T, b: T) => number, dir: "asc" | "desc"): boolean {
  for (let i = 1; i < xs.length; i++) {
    const c = cmp(xs[i - 1], xs[i]);
    if (dir === "asc" ? c > 0 : c < 0) return false;
  }
  return true;
}

/* ══════════════════════════════════════════════════════════════════════════
 * 1. The list
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("jobs list", () => {
  test("desktop: counters, derived filters, Job Type and the four sort headers agree with the rows the page loaded", async ({
    signedIn,
  }, testInfo) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-jobs-office-12, S-jobs-list-status-filter: the Status popover lists 'Unscheduled' twice, and its count is not the number of rows it shows",
    );
    const page = signedIn;
    test.skip(isPhone(page), "Overview cards, the Status pill, Job Type and sort headers are desktop-only; the phone list has its own test");
    test.setTimeout(240_000);
    await guardOutbound(page.context());

    const tag = makeTag(testInfo, "LIST");
    const custA = await seedCustomer(page, `${tag}-A`);
    const custB = await seedCustomer(page, `${tag}-B`);
    const j1 = await seedJob(page, custA.id, `${tag} J1`, { status: "scheduled", job_type: "repair", estimated_cost: 100 });
    const j2 = await seedJob(page, custB.id, `${tag} J2`, { status: "unscheduled", job_type: "service_call", scheduled_date: localDate(40), estimated_cost: 250 });
    const j3 = await seedJob(page, custA.id, `${tag} J3`, { status: "in_progress", job_type: "service_call", scheduled_date: localDate(-45), estimated_cost: 50 });
    const j4 = await seedJob(page, custB.id, `${tag} J4`, { status: "complete", job_type: "repair", scheduled_date: localDate(-40), estimated_cost: 400 });
    const j5 = await seedJob(page, custA.id, `${tag} J5`, { status: "invoiced", job_type: "service_call", scheduled_date: localDate(45), estimated_cost: 300 });
    const j6 = await seedJob(page, custB.id, `${tag} J6`, { status: "cancelled", job_type: "repair", scheduled_date: localDate(50), estimated_cost: 10 });
    const seeds = [j1, j2, j3, j4, j5, j6];
    // j1 (undated, status scheduled) adds one to the no-date rule and j2 (dated,
    // status unscheduled) adds one to the status count, so on their own the
    // seeds cancel out and "Unscheduled (N)" could never disagree with its rows.
    // A second undated scheduled job tips the balance. Kept out of `seeds`, so
    // the per-seed filter and sort checks are unchanged.
    await seedJob(page, custB.id, `${tag} J7`, { status: "scheduled", job_type: "service_call", estimated_cost: 20 });
    const customerName = new Map([
      [custA.id, custA.name],
      [custB.id, custB.name],
    ]);

    // Capture exactly the responses the list renders from. Counts are only
    // ever recomputed from these: other clusters create jobs concurrently.
    const jobPages = new Map<number, Promise<ListJob[]>>();
    const invoicePages = new Map<number, Promise<Array<{ job_id: string | null }>>>();
    const onResponse = (res: Response) => {
      if (res.request().method() !== "GET" || res.status() >= 300) return;
      const u = new URL(res.url());
      const offset = Number(u.searchParams.get("offset") ?? "0");
      if (/\/rest\/v1\/jobs$/.test(u.pathname) && u.searchParams.get("select") === "*,customers(name),locations(name,address)" && u.searchParams.get("deleted_at") === "is.null") {
        jobPages.set(offset, res.json().then((v) => v as ListJob[]).catch(() => []));
      }
      if (/\/rest\/v1\/invoices$/.test(u.pathname) && u.searchParams.get("select") === "job_id" && u.searchParams.get("job_id") === "not.is.null") {
        invoicePages.set(offset, res.json().then((v) => v as Array<{ job_id: string | null }>).catch(() => []));
      }
    };
    page.on("response", onResponse);
    const net = NetworkWatcher.attach(page);

    await page.goto("/jobs");
    await settle(page);
    await expect(vis(page.getByText(/^Requires Invoicing \(\d+\)$/)).first()).toBeVisible({ timeout: 30_000 });
    page.off("response", onResponse);
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);

    const snapshot = await rebuildPages(jobPages);
    const invoiced = new Set((await rebuildPages(invoicePages)).map((r) => r.job_id).filter((x): x is string => !!x));
    expect(snapshot.length, "the page's jobs response was not captured").toBeGreaterThan(0);
    for (const s of seeds) {
      expect(snapshot.map((j) => j.id), `seeded ${s.title} is not in the list the page loaded`).toContain(s.id);
    }
    const exp = computeOverview(snapshot, invoiced);

    // ── Overview cards, recomputed from the captured responses.
    const overview = vis(page.locator("main").getByText("Overview", { exact: true })).first().locator("xpath=..");
    await expect(overview).toContainText(`Late (${exp.late})`);
    await expect(overview).toContainText(`Action Required (${exp.actionRequired})`);
    await expect(overview).toContainText(`Unscheduled (${exp.unscheduled})`);
    await expect(overview).toContainText(`Requires Invoicing (${exp.requiresInvoicing})`);
    const recentCard = vis(page.locator("main").getByText("Recent Jobs", { exact: true })).first().locator("xpath=..");
    await expect(recentCard.locator("span").first()).toHaveText(String(exp.recentCount));
    await expect(recentCard.locator("p").nth(1)).toHaveText(dollarsLabel(exp.recentTotal));
    const upcomingCard = vis(page.locator("main").getByText("Jobs Scheduled", { exact: true })).first().locator("xpath=..");
    await expect(upcomingCard.locator("span").first()).toHaveText(String(exp.upcomingCount));
    await expect(upcomingCard.locator("p").nth(1)).toHaveText(dollarsLabel(exp.upcomingTotal));
    await expect.poll(() => resultsCount(page)).toBe(snapshot.length);

    // ── Derived filters: each entry's count is the number of rows it shows,
    //    and the seeded rows it keeps are exactly the ones its rule selects.
    const derived: Array<{ label: string; keeps: JobRow[] }> = [
      { label: "Late", keeps: [j3] },
      { label: "Action Required", keeps: [j2] },
      { label: "Requires Invoicing", keeps: [j4] },
    ];
    for (const d of derived) {
      await searchJobs(page, "");
      const [count] = await applyStatusPopover(page, d.label);
      await expect.poll(() => resultsCount(page), { message: `"${d.label} (${count})" shows a different number of rows` }).toBe(count);
      await searchJobs(page, tag);
      await expect.poll(() => seededTitlesShown(page, seeds), { message: `${d.label} kept the wrong seeded jobs` }).toEqual(d.keeps.map((s) => s.title).sort());
      await searchJobs(page, "");
      await applyStatusPopover(page, d.label); // the same entry again toggles back to All
      await expect.poll(() => resultsCount(page)).toBe(snapshot.length);
    }

    // "Unscheduled" is keyed twice: once as the derived no-date filter and once
    // as the status. statusCounts.unscheduled is overwritten by the status
    // count, while the filter still applies the no-date rule.
    await searchJobs(page, "");
    const unscheduledCounts = await applyStatusPopover(page, "Unscheduled");
    const unscheduledRows = await pollUntil(() => resultsCount(page), (n) => n !== snapshot.length, 10_000);
    expect.soft(
      unscheduledCounts.length,
      `the status popover renders ${unscheduledCounts.length} "Unscheduled" entries sharing one React key (Jobs.tsx derived list + statusConfig)`,
    ).toBe(1);
    for (const n of unscheduledCounts) {
      expect.soft(
        n,
        `"Unscheduled (${n})" but choosing it shows ${unscheduledRows} rows — statusCounts.unscheduled counts status='unscheduled' while the filter keeps undated open jobs`,
      ).toBe(unscheduledRows);
    }
    await applyStatusPopover(page, "Unscheduled");
    await expect.poll(() => resultsCount(page)).toBe(snapshot.length);

    // ── Job Type filter, on the seeded rows only.
    await searchJobs(page, tag);
    await expect.poll(() => seededTitlesShown(page, seeds)).toEqual(seeds.map((s) => s.title).sort());
    const typeTrigger = vis(page.locator("main").getByText("Job Type", { exact: true })).first().locator("xpath=following-sibling::button[1]");
    await typeTrigger.click();
    await page.getByRole("option", { name: "Repair", exact: true }).click();
    await expect.poll(() => seededTitlesShown(page, seeds), { message: "Repair kept the wrong rows" }).toEqual([j1, j4, j6].map((s) => s.title).sort());
    await typeTrigger.click();
    await page.getByRole("option", { name: "Service Call", exact: true }).click();
    await expect.poll(() => seededTitlesShown(page, seeds), { message: "Service Call kept the wrong rows" }).toEqual([j2, j3, j5].map((s) => s.title).sort());
    await typeTrigger.click();
    await page.getByRole("option", { name: "All", exact: true }).click();
    await expect.poll(() => seededTitlesShown(page, seeds)).toEqual(seeds.map((s) => s.title).sort());

    // ── Sort headers, both directions, over the six seeded rows.
    // Jobs.tsx: localeCompare for client / schedule ("9999" for undated) /
    // status, numeric for total; the first click on a new header is ascending.
    const compare = (a: string | number, b: string | number): number =>
      typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
    const sorts: Array<{ header: string; key: (j: JobRow) => string | number }> = [
      { header: "client", key: (j) => customerName.get(j.customer_id) ?? "" },
      { header: "schedule", key: (j) => j.scheduled_date ?? "9999" },
      { header: "status", key: (j) => j.status },
      { header: "total", key: (j) => j.estimated_cost_cents },
    ];
    for (const s of sorts) {
      const header = vis(page.getByRole("button", { name: `Sort by ${s.header}` })).first();
      for (const dir of ["asc", "desc"] as const) {
        await header.click();
        await expect
          .poll(
            async () => {
              const rows = await seededOrder(page, seeds);
              return rows.length === seeds.length && isSortedBy(rows.map(s.key), compare, dir);
            },
            { message: `Sort by ${s.header} (${dir}) did not order the seeded rows` },
          )
          .toBe(true);
        if (s.header === "schedule" && dir === "asc") {
          const rows = await seededOrder(page, seeds);
          expect(rows[rows.length - 1]?.id, "an undated job did not sort after every dated one").toBe(j1.id);
        }
      }
    }
  });

  test("phone: chips, the header search and the filter popover narrow the list; no desktop-only controls; + offers Job", async ({
    signedIn,
  }, testInfo) => {
    const page = signedIn;
    test.skip(!isPhone(page), "the phone list only exists below md");
    test.setTimeout(150_000);
    await guardOutbound(page.context());

    const tag = makeTag(testInfo, "PHONE");
    const cust = await seedCustomer(page, tag);
    const scheduled = await seedJob(page, cust.id, `${tag} scheduled`, { scheduled_date: localDate(40) });
    const inProgress = await seedJob(page, cust.id, `${tag} in progress`, { status: "in_progress", scheduled_date: localDate(45) });
    const late = await seedJob(page, cust.id, `${tag} late`, { scheduled_date: localDate(-40) });
    const unbilled = await seedJob(page, cust.id, `${tag} unbilled`, { status: "complete", scheduled_date: localDate(-35) });

    await page.goto("/jobs");
    await settle(page);
    const chip = (label: string) => vis(page.locator("button").filter({ hasText: new RegExp(`^${escapeRe(label)}\\s*\\d+$`) })).first();
    await expect(chip("All")).toBeVisible({ timeout: 30_000 });

    // Desktop-only controls are not on a phone at all.
    await expect(vis(page.getByRole("button", { name: /^Sort by / }))).toHaveCount(0);
    await expect(vis(page.locator("main").getByText("Job Type", { exact: true }))).toHaveCount(0);
    await expect(vis(page.locator("main").getByText("Overview", { exact: true }))).toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: "Trash", exact: true }))).toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: /^(Select|Deselect) All$/ }))).toHaveCount(0);
    await expect(vis(page.getByRole("checkbox"))).toHaveCount(0);

    const shown = (job: JobRow) => vis(page.getByText(job.title, { exact: true }));

    // Status chips + the header search toggle.
    await chip("In Progress").click();
    await searchJobs(page, tag);
    await expect(shown(inProgress).first()).toBeVisible();
    await expect(shown(scheduled)).toHaveCount(0);
    await chip("Scheduled").click();
    await expect(shown(scheduled).first()).toBeVisible();
    await expect(shown(inProgress)).toHaveCount(0);
    await chip("All").click();
    for (const j of [scheduled, inProgress, late, unbilled]) await expect(shown(j).first()).toBeVisible();

    // The header filter popover carries the derived filters.
    const derived = async (label: string) => {
      await vis(page.getByRole("button", { name: "Filter", exact: true })).first().click();
      await vis(page.getByRole("button").filter({ hasText: new RegExp(`^${escapeRe(label)} \\(\\d+\\)$`) })).first().click();
    };
    await derived("Late");
    await expect(shown(late).first()).toBeVisible();
    await expect(shown(scheduled)).toHaveCount(0);
    await expect(shown(unbilled)).toHaveCount(0);
    await derived("Requires Invoicing");
    await expect(shown(unbilled).first()).toBeVisible();
    await expect(shown(late)).toHaveCount(0);
    await chip("All").click();

    // The empty state offers New Job to an office user.
    await searchJobs(page, `${tag}-matches-nothing`);
    await expect(vis(page.getByText("No jobs yet", { exact: true })).first()).toBeVisible();
    await expect(vis(page.getByRole("button", { name: "New Job", exact: true })).first()).toBeVisible();

    // The global + button offers Job and lands on the form.
    await vis(page.getByRole("button", { name: "Create new", exact: true })).first().click();
    const jobItem = vis(page.getByRole("button", { name: "Job", exact: true })).first();
    await expect(jobItem).toBeVisible();
    await jobItem.click();
    await expect(page).toHaveURL(/\/jobs\/new$/);
  });

  // The missing "+" for a technician is asserted in roles-shell-dashboards-search.spec.ts.
  test("phone: a technician's empty Jobs list offers no New Job", async ({ signedInAsTech }, testInfo) => {
    const page = signedInAsTech;
    test.skip(!isPhone(page), "the phone list only exists below md");
    await guardOutbound(page.context());
    const tag = makeTag(testInfo, "TECHPHONE");

    await page.goto("/jobs");
    await settle(page);
    await expect(vis(page.locator("button").filter({ hasText: /^All\s*\d+$/ })).first()).toBeVisible({ timeout: 30_000 });

    await searchJobs(page, `${tag}-matches-nothing`);
    await expect(vis(page.getByText("No jobs yet", { exact: true })).first()).toBeVisible();
    await expect(vis(page.getByRole("button", { name: "New Job", exact: true }))).toHaveCount(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 2. Trash, restore and permanent delete
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("jobs trash", () => {
  test("bulk Delete sets deleted_at, Trash lists it, Restore clears it, Delete Forever takes the job's entries, notes and visit link with it", async ({
    signedIn,
  }, testInfo) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-jobs-office-6: Delete Forever leaves the job's scheduled visit pointing at the deleted job (visits.job_id has no foreign key)",
    );
    const page = signedIn;
    test.skip(isPhone(page), "selection, Trash, Restore and Delete Forever are desktop-only");
    test.setTimeout(240_000);
    await guardOutbound(page.context());

    const owner = await profileFor(page, "owner");
    expect(owner?.company_id && owner.user_id, "the owner has no profile or company").toBeTruthy();
    const crew = await crewMember(page);
    const tag = makeTag(testInfo, "TRASH");
    const cust = await seedCustomer(page, tag);
    const prop = await seedProperty(page, cust.id, tag);
    const jobA = await seedJob(page, cust.id, `${tag} restore me`, { scheduled_date: localDate(40), property_id: prop.id });
    const jobB = await seedJob(page, cust.id, `${tag} purge me`, { scheduled_date: localDate(42), property_id: prop.id });

    // What hangs off job B: payroll, a note and a visit. Its photos have a test
    // of their own below.
    await insertRow(page, "job_time_entries", { job_id: jobB.id, agent_id: crew.id, note: `${tag} shift`, ...closedShift(45) });
    await insertRow(page, "job_notes", { job_id: jobB.id, body: `${tag} note`, user_id: owner!.user_id });
    const visit = await insertRow<{ id: string }>(page, "visits", {
      property_id: prop.id,
      job_id: jobB.id,
      scheduled_date: localDate(42),
      visit_type: "one_off",
      status: "scheduled",
      title: `${tag} visit`,
    });

    await page.goto("/jobs");
    await settle(page);
    await searchJobs(page, tag);
    await expect(vis(page.getByText(jobA.title, { exact: true })).first()).toBeVisible({ timeout: 30_000 });
    await expect(vis(page.getByText(jobB.title, { exact: true })).first()).toBeVisible();

    // ── Bulk Delete → trash.
    await page.getByRole("checkbox", { name: `Select job ${jobA.title}` }).click();
    await page.getByRole("checkbox", { name: `Select job ${jobB.title}` }).click();
    await expect(vis(page.getByText("2 selected", { exact: true })).first()).toBeVisible();
    await vis(page.getByRole("button", { name: "Delete", exact: true })).first().click();
    const trashDialog = page.getByRole("dialog");
    await expect(trashDialog).toContainText(/moved to trash/i);
    await trashDialog.getByRole("button", { name: "Move to Trash" }).click();
    const both = await pollUntil(
      async () => [await readJob(page, jobA.id), await readJob(page, jobB.id)],
      (rows) => rows.every((r) => !!r?.deleted_at),
      20_000,
    );
    expect(both.map((r) => !!r?.deleted_at), "bulk Delete did not set deleted_at on both jobs").toEqual([true, true]);
    await expect(vis(page.getByText(jobA.title, { exact: true }))).toHaveCount(0);

    // ── The Trash view lists them.
    await vis(page.getByRole("button", { name: "Trash", exact: true })).first().click();
    await expect(vis(page.getByRole("heading", { level: 2 }).filter({ hasText: /^Trash/ })).first()).toBeVisible();
    await searchJobs(page, tag);
    await expect(vis(page.getByText(jobA.title, { exact: true })).first()).toBeVisible({ timeout: 20_000 });
    await expect(vis(page.getByText(jobB.title, { exact: true })).first()).toBeVisible();

    // ── Restore.
    await page.getByRole("checkbox", { name: `Select job ${jobA.title}` }).click();
    await vis(page.getByRole("button", { name: "Restore", exact: true })).first().click();
    const restored = await pollUntil(() => readJob(page, jobA.id), (r) => !r?.deleted_at, 20_000);
    expect(restored?.deleted_at ?? null, "Restore did not clear deleted_at").toBeNull();
    await expect(vis(page.getByText(jobA.title, { exact: true }))).toHaveCount(0, { timeout: 20_000 });

    // ── Delete Forever, after typing "delete".
    await page.getByRole("checkbox", { name: `Select job ${jobB.title}` }).click();
    await vis(page.getByRole("button", { name: "Delete Forever", exact: true })).first().click();
    const purge = page.getByRole("dialog");
    const confirm = purge.getByRole("button", { name: "Delete Forever" });
    await expect(confirm).toBeDisabled();
    await purge.getByPlaceholder('Type "delete" here...').fill("delete");
    await confirm.click();

    const gone = await pollUntil(() => readJob(page, jobB.id), (r) => r === null, 20_000);
    expect(gone, "Delete Forever left the jobs row in place").toBeNull();

    const entries = (await restSelect(page, `job_time_entries?select=id&job_id=eq.${jobB.id}`)) as unknown[];
    const notes = (await restSelect(page, `job_notes?select=id&job_id=eq.${jobB.id}`)) as unknown[];
    expect(entries, "time entries outlived their job").toEqual([]);
    expect(notes, "notes outlived their job").toEqual([]);

    const visits = (await restSelect(page, `visits?select=id,status,job_id&id=eq.${visit.id}`)) as Array<{ status: string; job_id: string | null }>;
    expect.soft(
      visits.length === 0 || visits[0].job_id === null || visits[0].status !== "scheduled",
      `a scheduled visit still references job ${jobB.id}, which no longer exists (visits.job_id has no foreign key)`,
    ).toBe(true);
  });

  // JB-11. visit_photos.job_id has no foreign key, so nothing in the database
  // takes a job's photos with it; Jobs.tsx has to. Unmarked on purpose: the test
  // above is marked for the visit link, and a failure inside it would pass.
  test("Delete Forever takes the job's photo row, its original and both derivatives with it", async ({
    signedIn,
  }, testInfo) => {
    const page = signedIn;
    test.skip(isPhone(page), "the Trash view and Delete Forever are desktop-only");
    test.setTimeout(180_000);
    await guardOutbound(page.context());

    const owner = await profileFor(page, "owner");
    expect(owner?.company_id, "the owner has no profile or company").toBeTruthy();
    const company = owner!.company_id!;
    const tag = makeTag(testInfo, "PURGEPHOTO");
    const cust = await seedCustomer(page, tag);
    const prop = await seedProperty(page, cust.id, tag);
    const job = await seedJob(page, cust.id, `${tag} purge photos`, { scheduled_date: localDate(44), property_id: prop.id });

    // Stored the way upload-location-photo.ts stores a photo: the original under
    // <company>/<property>/, and the ladder under the company folder only.
    const photoId = randomUUID();
    const original = await uploadTestObject(page, `${company}/${prop.id}/${photoId}.jpg`);
    const d320 = await uploadTestObject(page, `${company}/d320/${photoId}.jpg`);
    const d1200 = await uploadTestObject(page, `${company}/d1200/${photoId}.jpg`);
    await insertRow(page, "visit_photos", {
      id: photoId,
      property_id: prop.id,
      job_id: job.id,
      storage_path: `location-photos/${original}`,
      media_type: "photo",
      caption: `${tag} photo`,
    });
    for (const object of [original, d320, d1200]) {
      expect(await objectExists(page, object), `control: ${object} is not in the bucket`).toBe(true);
    }

    const trashed = await restWrite(page, "PATCH", `jobs?id=eq.${job.id}&select=id`, { deleted_at: new Date().toISOString() });
    expect(trashed.status, `could not trash the job: ${trashed.status} ${trashed.text.slice(0, 200)}`).toBeLessThan(300);

    await page.goto("/jobs");
    await settle(page);
    await vis(page.getByRole("button", { name: "Trash", exact: true })).first().click();
    await expect(vis(page.getByRole("heading", { level: 2 }).filter({ hasText: /^Trash/ })).first()).toBeVisible();
    await searchJobs(page, tag);
    await expect(vis(page.getByText(job.title, { exact: true })).first()).toBeVisible({ timeout: 30_000 });

    await page.getByRole("checkbox", { name: `Select job ${job.title}` }).click();
    await vis(page.getByRole("button", { name: "Delete Forever", exact: true })).first().click();
    const purge = page.getByRole("dialog");
    await expect.soft(purge, "the confirmation does not say the photos go with the job").toContainText(/time entries, notes and photos/);
    await purge.getByPlaceholder('Type "delete" here...').fill("delete");
    await purge.getByRole("button", { name: "Delete Forever" }).click();

    const gone = await pollUntil(() => readJob(page, job.id), (r) => r === null, 20_000);
    expect(gone, "Delete Forever left the jobs row in place").toBeNull();

    const photoRows = await pollUntil(
      async () => (await restSelect(page, `visit_photos?select=id,job_id&id=eq.${photoId}`)) as Array<{ job_id: string | null }>,
      (rows) => rows.length === 0,
      20_000,
    );
    expect(
      photoRows,
      `Delete Forever left the photo's visit_photos row pointing at the deleted job ${job.id}; the property gallery shows it as a broken image`,
    ).toEqual([]);

    // The storage sweep is fire-and-forget after the rows go, so poll for it.
    for (const object of [original, d320, d1200]) {
      const kept = await pollUntil(() => objectExists(page, object), (exists) => !exists, 20_000);
      expect(kept, `Delete Forever left location-photos/${object} in the bucket`).toBe(false);
    }
  });

  // A dispatcher's REST DELETE of a job is allowed by the role fence on purpose
  // (jobs DELETE is owner + dispatcher + office), so only the UI is checked.
  test("a manager is offered no Trash toggle and no selection", async ({
    signedIn,
    signedInAsManager,
  }, testInfo) => {
    const page = signedIn;
    const manager = signedInAsManager;
    test.skip(isPhone(manager), "the Trash toggle and selection are desktop-only; on a phone nobody has them");
    await guardOutbound(page.context());
    await guardOutbound(manager.context());

    const tag = makeTag(testInfo, "MGRTRASH");
    const cust = await seedCustomer(page, tag);
    const job = await seedJob(page, cust.id, `${tag} manager`, { scheduled_date: localDate(40) });

    await manager.goto("/jobs");
    await settle(manager);
    await searchJobs(manager, tag);
    await expect(vis(manager.getByText(job.title, { exact: true })).first()).toBeVisible({ timeout: 30_000 });
    await expect(vis(manager.getByRole("button", { name: "Trash", exact: true }))).toHaveCount(0);
    await expect(vis(manager.getByRole("button", { name: /^(Select|Deselect) All$/ }))).toHaveCount(0);
    await expect(vis(manager.getByRole("checkbox"))).toHaveCount(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 3. The job form
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("job form", () => {
  test("New > Job from a client books a fully specified job, and every field reaches the row", async ({
    signedIn,
  }, testInfo) => {
    const page = signedIn;
    test.skip(isPhone(page), "the phone form has its own tests; this one drives the desktop client page and line-item rows");
    test.setTimeout(180_000);
    await guardOutbound(page.context());

    const crew = await crewMember(page);
    const tag = makeTag(testInfo, "CREATE");
    const cust = await seedCustomer(page, tag);
    const prop = await seedProperty(page, cust.id, tag);

    // ── From the client page.
    await page.goto(`/customer/${cust.id}`);
    await settle(page);
    await vis(page.getByRole("button", { name: /More Actions/ })).first().click();
    await page.getByRole("menuitem", { name: "Job", exact: true }).click();
    await expect(page).toHaveURL(/\/jobs\/new\?/, { timeout: 20_000 });
    expect(new URL(page.url()).searchParams.get("customer"), "New > Job did not carry the client").toBe(cust.id);
    await expect(vis(page.getByRole("combobox").filter({ hasText: cust.name })).first()).toBeVisible({ timeout: 30_000 });

    // ── ?location= preselects the property as well.
    await page.goto(`/jobs/new?customer=${cust.id}&location=${prop.id}`);
    await settle(page);
    await expect(vis(page.getByRole("combobox").filter({ hasText: cust.name })).first()).toBeVisible({ timeout: 30_000 });
    await expect(vis(page.getByRole("combobox").filter({ hasText: prop.nickname! })).first()).toBeVisible({ timeout: 20_000 });

    const title = `${tag} full job`;
    const date = localDate(35);
    await vis(page.getByPlaceholder("Title", { exact: true })).first().fill(title);

    await vis(page.getByRole("combobox").filter({ hasText: "Select salesperson" })).first().click();
    await page.getByRole("option", { name: crew.full_name, exact: true }).click();

    await labelledTrigger(page, "Priority").click();
    await page.getByRole("option", { name: "High", exact: true }).click();

    await vis(page.locator("label").filter({ hasText: /^Start date$/ })).first().locator("xpath=following-sibling::input[1]").fill(date);
    await labelledTrigger(page, "Start time").click();
    await page.getByRole("option", { name: "9:00 AM", exact: true }).click();

    const endTime = labelledTrigger(page, "End time");
    const hasEndTime = (await endTime.count()) > 0;
    if (hasEndTime) {
      await endTime.click();
      await page.getByRole("option", { name: "11:00 AM", exact: true }).click();
    }
    const remind = page.locator("#remind-invoice");
    const hasRemind = (await remind.count()) > 0;
    if (hasRemind) {
      await remind.click();
      await expect(remind).toHaveAttribute("data-state", "unchecked");
      await remind.click();
      await expect(remind).toHaveAttribute("data-state", "checked");
    }

    await labelledTrigger(page, "Assign").click();
    await page.getByRole("option", { name: crew.full_name, exact: true }).click();

    // Binary fractions, so the totals are exact: 125.50 + 74.25 and 40.25 + 20.50.
    const lines: LineInput[] = [
      { name: `${tag} pump seal`, cost: "40.25", price: "125.50", desc: `${tag} replace the pump seal` },
      { name: `${tag} filter clean`, cost: "20.50", price: "74.25", desc: `${tag} clean the cartridge` },
    ];
    await fillLine(page, 0, lines[0]);
    await vis(page.getByRole("button", { name: "Add Line Item" })).first().click();
    await fillLine(page, 1, lines[1]);
    await expect(vis(page.getByText("$199.75", { exact: true })).first()).toBeVisible();
    await expect(vis(page.getByText("$60.75", { exact: true })).first()).toBeVisible();

    const postReq = page.waitForRequest(isJobsPost, { timeout: 20_000 });
    const postRes = page.waitForResponse(isJobsPost, { timeout: 20_000 });
    await vis(page.getByRole("button", { name: "Save Job", exact: true })).first().click();
    const request = await postReq;
    const response = await postRes;
    const [row] = await adoptJobsTitled(page, title);
    expect(response.status(), `POST /jobs was rejected: ${(await response.text()).slice(0, 300)}`).toBeLessThan(300);
    await expect(page).toHaveURL(/\/jobs$/);

    const raw: unknown = request.postDataJSON();
    const payload = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown>;
    const keys = Object.keys(payload ?? {});

    expect(row, "the job did not land").toBeTruthy();
    expect(row.customer_id).toBe(cust.id);
    expect(row.property_id).toBe(prop.id);
    expect(row.estimated_cost_cents, "estimated_cost_cents is not the sum of the line prices").toBe(19_975);
    expect(row.actual_cost_cents, "actual_cost_cents is not the sum of the line costs").toBe(6_075);
    expect(row.description, "description is not the line descriptions joined").toBe(`${lines[0].desc}\n${lines[1].desc}`);
    expect(row.assigned_agent_id, "the Assign choice did not reach assigned_agent_id").toBe(crew.user_id);
    expect(row.salesperson_id, "salesperson_id is not the chosen person's profiles.id").toBe(crew.id);
    expect(row.priority).toBe("high");
    expect(row.status).toBe("scheduled");
    expect(row.scheduled_date).toBe(date);
    expect(row.scheduled_time ?? "").toMatch(/^09:00/);
    expect(row.job_number, "zz_assign_document_number did not number the job").not.toBeNull();
    expect(
      ((await restSelect(page, `profiles?select=id&id=eq.${row.salesperson_id}`)) as unknown[]).length,
      "salesperson_id does not resolve to a profiles.id",
    ).toBe(1);

    if (hasEndTime) {
      expect.soft(
        keys.some((k) => /end/i.test(k)),
        `the form collected an End time and the insert carried none of it (keys: ${keys.join(", ")})`,
      ).toBe(true);
    }
    if (hasRemind) {
      expect.soft(
        keys.some((k) => /remind/i.test(k)),
        `the form collected "Remind me to invoice" and the insert carried none of it (keys: ${keys.join(", ")})`,
      ).toBe(true);
    }

    // ── The job page shows what was chosen.
    await page.goto(`/jobs/${row.id}`);
    await jobPageReady(page);
    await expect(fieldValue(page, "Job Stage")).toHaveText("Scheduled");
    await expect(fieldValue(page, "Salesperson")).toContainText(crew.full_name);
    await expect(vis(page.getByText("High priority", { exact: true })).first()).toBeVisible();

    // Last, so a missing audit row does not hide the checks above. No database
    // trigger audits the insert; the form's logActivity writes "created".
    await expectActivity(page, row.id, ["create", "created"]);
  });

  test("Save and Create Another saves the job and leaves a blank form; Schedule later saves no date", async ({
    signedIn,
  }, testInfo) => {
    const page = signedIn;
    test.setTimeout(120_000);
    await guardOutbound(page.context());
    const tag = makeTag(testInfo, "ANOTHER");
    const cust = await seedCustomer(page, tag);

    await page.goto(`/jobs/new?customer=${cust.id}`);
    await settle(page);
    await expect(vis(page.getByRole("combobox").filter({ hasText: cust.name })).first()).toBeVisible({ timeout: 30_000 });
    const title = `${tag} another`;
    await vis(page.getByPlaceholder("Title", { exact: true })).first().fill(title);
    await clickCentered(page.locator("#schedule-later"));
    await expect(vis(page.locator("label").filter({ hasText: /^Start date$/ }))).toHaveCount(0);

    const post = page.waitForResponse(isJobsPost, { timeout: 20_000 });
    await openSaveAndMenu(page);
    await page.getByRole("menuitem", { name: /Create Another/ }).click();
    const res = await post;
    const [row] = await adoptJobsTitled(page, title);
    expect(res.status(), `POST /jobs was rejected: ${(await res.text()).slice(0, 300)}`).toBeLessThan(300);
    expect(row, "Save and Create Another did not save the job").toBeTruthy();
    expect(row.scheduled_date, "Schedule later still saved a date").toBeNull();
    expect(row.scheduled_time).toBeNull();
    expect(row.status).toBe("unscheduled");

    await settle(page);
    const path = new URL(page.url()).pathname;
    expect.soft(path, `"Save and Create Another" went to ${path} instead of a fresh form`).toBe("/jobs/new");
    if (path === "/jobs/new") {
      await expect.soft(vis(page.getByPlaceholder("Title", { exact: true })).first(), "the next form is not blank").toHaveValue("");
    }
  });

  test("Save and Email / Text Booking Confirmation either send a confirmation for the job or are not offered", async ({
    signedIn,
  }, testInfo) => {
    const page = signedIn;
    test.setTimeout(150_000);
    await guardOutbound(page.context());

    // Record-and-fulfil EVERY function call from this page, so a regression
    // that wires these items up still cannot text or email anyone.
    const fnCalls: OutboundCall[] = [];
    await page.route(/\/functions\/v1\//, (route) => stubFunction(route, fnCalls));

    const tag = makeTag(testInfo, "BOOKING");
    const cust = await seedCustomer(page, tag);

    for (const item of ["Email Booking Confirmation", "Text Booking Confirmation"]) {
      const before = fnCalls.length;
      const title = `${tag} ${item.split(" ")[0].toLowerCase()}`;
      await page.goto(`/jobs/new?customer=${cust.id}`);
      await settle(page);
      await expect(vis(page.getByRole("combobox").filter({ hasText: cust.name })).first()).toBeVisible({ timeout: 30_000 });
      await vis(page.getByPlaceholder("Title", { exact: true })).first().fill(title);
      await vis(page.locator("label").filter({ hasText: /^Start date$/ })).first().locator("xpath=following-sibling::input[1]").fill(localDate(40));

      await openSaveAndMenu(page);
      const menuItem = page.getByRole("menuitem", { name: item });
      const disabled =
        (await menuItem.getAttribute("aria-disabled")) === "true" || (await menuItem.getAttribute("data-disabled")) !== null;
      if (disabled) {
        await page.keyboard.press("Escape");
        continue;
      }
      const post = page.waitForResponse(isJobsPost, { timeout: 20_000 });
      await menuItem.click();
      const res = await post;
      const [row] = await adoptJobsTitled(page, title);
      expect(res.status(), `${item}: POST /jobs was rejected: ${(await res.text()).slice(0, 300)}`).toBeLessThan(300);
      expect(row, `${item} did not save the job`).toBeTruthy();
      await settle(page);

      const sends = fnCalls.slice(before).filter((c) => /^send-|^quo-comms/.test(c.fn));
      expect.soft(
        sends.length,
        `"Save and ${item}" saved job ${row.id} and requested no send at all — the menu promises a confirmation it never sends`,
      ).toBeGreaterThan(0);
      for (const s of sends) {
        expect.soft(
          JSON.stringify(s.body ?? {}),
          `${item} sent a confirmation that names neither the job nor its client`,
        ).toMatch(new RegExp(`${row.id}|${cust.id}|${escapeRe(cust.email ?? "@example.test")}`));
      }
    }
  });

  test("Create new item saves the typed line to the catalog at its PRICE", async ({ signedIn }, testInfo) => {
    const page = signedIn;
    test.setTimeout(120_000);
    await guardOutbound(page.context());
    const tag = makeTag(testInfo, "CATALOG");
    const name = `${tag} catalog item`;
    onCleanup(`products_services named ${name}`, async (p) => {
      const res = await restWrite(p, "DELETE", `products_services?name=eq.${encodeURIComponent(name)}`);
      if (res.status >= 300) throw new Error(`${res.status} ${res.text.slice(0, 160)}`);
    });

    await page.goto("/jobs/new");
    await settle(page);
    const nameInput = vis(page.getByPlaceholder("Search or type product/service name")).first();
    const row = nameInput.locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' mb-6 ')][1]");
    await row.getByPlaceholder("$0.00").nth(0).fill("12.50");
    await row.getByPlaceholder("$0.00").nth(1).fill("30.25");
    await nameInput.fill(name);

    const create = vis(page.getByRole("button", { name: /Create new item/ })).first();
    await expect(create).toBeVisible();
    const post = page
      .waitForResponse((r) => r.request().method() === "POST" && /\/rest\/v1\/products_services(\?|$)/.test(r.url()), { timeout: 20_000 })
      .catch(() => null);
    await create.click();
    const res = await post;
    expect(res, "Create new item never POSTed to products_services").not.toBeNull();
    expect(res!.status(), `the catalog insert was rejected: ${(await res!.text()).slice(0, 200)}`).toBeLessThan(300);

    const rows = await pollUntil(
      async () =>
        (await restSelect(page, `products_services?select=id,name,unit_price_cents&name=eq.${encodeURIComponent(name)}`)) as Array<{
          id: string;
          unit_price_cents: number;
        }>,
      (r) => r.length > 0,
      15_000,
    );
    expect(rows.length, "the catalog row did not land").toBe(1);
    expect.soft(
      rows[0].unit_price_cents,
      `the catalog price was taken from the line's unit COST ($12.50), not its unit price ($30.25)`,
    ).toBe(3025);
  });

  test("a technician's Create new item is refused by the database, and the form says so", async ({
    signedIn,
    signedInAsTech,
  }, testInfo) => {
    test.fail(
      true,
      "Known bug T-jobs-office-15: when the catalog insert from the job form is refused, the form shows nothing (saveNewProduct has no onError)",
    );
    const tech = signedInAsTech;
    test.setTimeout(120_000);
    await guardOutbound(tech.context());
    const tag = makeTag(testInfo, "TECHCATALOG");
    const name = `${tag} tech item`;
    onCleanup(`products_services named ${name}`, async (p) => {
      const res = await restWrite(p, "DELETE", `products_services?name=eq.${encodeURIComponent(name)}`);
      if (res.status >= 300) throw new Error(`${res.status} ${res.text.slice(0, 160)}`);
    });

    await tech.goto("/jobs/new");
    await settle(tech);
    const nameInput = vis(tech.getByPlaceholder("Search or type product/service name")).first();
    await expect(nameInput).toBeVisible({ timeout: 30_000 });
    const row = nameInput.locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' mb-6 ')][1]");
    await row.getByPlaceholder("$0.00").nth(0).fill("5.00");
    await row.getByPlaceholder("$0.00").nth(1).fill("9.00");
    await nameInput.fill(name);
    const post = tech
      .waitForResponse((r) => r.request().method() === "POST" && /\/rest\/v1\/products_services(\?|$)/.test(r.url()), { timeout: 20_000 })
      .catch(() => null);
    await vis(tech.getByRole("button", { name: /Create new item/ })).first().click();
    const res = await post;

    const rows = (await restSelect(signedIn, `products_services?select=id&name=eq.${encodeURIComponent(name)}`)) as unknown[];
    expect(rows.length, "a technician wrote to the tenant-wide catalog (products_services is office-only)").toBe(0);
    expect.soft(res?.status() ?? 0, "the technician's catalog insert was not refused").toBeGreaterThanOrEqual(400);
    await expect
      .soft(
        toast(tech, /couldn.t|could not|error|failed|not saved|permission|not allowed/i),
        "the refused catalog insert failed silently — saveNewProduct has no onError",
      )
      .toBeVisible({ timeout: 8_000 });
  });

  test("phone: a catalog line picked in the sheet saves the product's cost, not its price, as the job's cost", async ({
    signedIn,
  }, testInfo) => {
    const page = signedIn;
    test.skip(!isPhone(page), "LineItemPickerSheet is the phone's line-item path");
    test.setTimeout(150_000);
    await guardOutbound(page.context());
    const tag = makeTag(testInfo, "PICKER");
    const cust = await seedCustomer(page, tag);
    const product = await insertRow<{ id: string; name: string }>(
      page,
      "products_services",
      { name: `${tag} picker product`, description: `${tag} seeded`, unit_price_cents: 10_000, unit_cost_cents: 4_000, unit_cost: 40 },
      "id,name",
    );

    await page.goto(`/jobs/new?customer=${cust.id}`);
    await settle(page);
    await expect(vis(page.getByRole("combobox").filter({ hasText: cust.name })).first()).toBeVisible({ timeout: 30_000 });
    const title = `${tag} picked`;
    await vis(page.getByPlaceholder("Title", { exact: true })).first().fill(title);
    await vis(page.locator("label").filter({ hasText: /^Start date$/ })).first().locator("xpath=following-sibling::input[1]").fill(localDate(40));

    await clickCentered(vis(page.getByRole("heading", { name: "Line items", exact: true, level: 3 })).first().locator("xpath=following-sibling::button[1]"));
    await expect(vis(page.getByRole("heading", { name: "Add line item", exact: true })).first()).toBeVisible();
    await vis(page.getByPlaceholder("Search line items")).first().fill(tag);
    await vis(page.getByRole("button").filter({ hasText: product.name })).first().click();
    await vis(page.getByRole("button", { name: "Add 1 item", exact: true })).first().click();
    await expect(vis(page.getByPlaceholder("Search or type product/service name")).first()).toHaveValue(product.name);

    const post = page.waitForResponse(isJobsPost, { timeout: 20_000 });
    await clickCentered(vis(page.getByRole("button", { name: "Save Job", exact: true })).first());
    const res = await post;
    const [row] = await adoptJobsTitled(page, title);
    expect(res.status(), `POST /jobs was rejected: ${(await res.text()).slice(0, 300)}`).toBeLessThan(300);
    expect(row, "the picked-line job did not save").toBeTruthy();
    expect(row.estimated_cost_cents, "the picked line's price did not become the job's price").toBe(10_000);
    expect.soft(
      row.actual_cost_cents,
      "the phone picker sets unit_cost to the product's SALE price, so the job's cost equals its price and the margin reads 0%",
    ).toBe(4_000);
  });

  // Not asserted: a job converted from a quote has no desktop link to this form
  // (its pencil opens the quote). That is a missing shortcut, not lost data.
  test("Update Job keeps what the office did not touch", async ({ signedIn }, testInfo) => {
    const page = signedIn;
    test.skip(isPhone(page), "the edit form is the same on a phone; the desktop run covers the save path");
    test.setTimeout(300_000);
    await guardOutbound(page.context());

    const tag = makeTag(testInfo, "EDIT");
    const cust = await seedCustomer(page, tag);
    const inProgress = await seedJob(page, cust.id, `${tag} in progress`, { status: "in_progress", scheduled_date: localDate(40) });
    const complete = await seedJob(page, cust.id, `${tag} complete`, { status: "complete", completed_at: isoDaysAgo(1), scheduled_date: localDate(-40) });
    const cancelled = await seedJob(page, cust.id, `${tag} cancelled`, { status: "cancelled", scheduled_date: localDate(45) });
    const undated = await seedJob(page, cust.id, `${tag} undated`, { status: "unscheduled" });
    const priced = await seedJob(page, cust.id, `${tag} priced`, { scheduled_date: localDate(50), estimated_cost: 150, actual_cost: 50, description: `${tag} priced line` });
    const zero = await seedJob(page, cust.id, `${tag} zero`, { scheduled_date: localDate(55), description: `${tag} keep this description` });
    const team = await seedJob(page, cust.id, `${tag} team`, { scheduled_date: localDate(60) });
    // A crew with no lead, the shape ScheduleVisitDialog writes.
    const crew = await crewMember(page);
    const crewOnly = await seedJob(page, cust.id, `${tag} crew no lead`, { scheduled_date: localDate(65) });
    await insertRow(page, "job_team_members", { job_id: crewOnly.id, agent_id: crew.user_id });
    disposeRest(`job_team_members?job_id=eq.${crewOnly.id}`);

    const openEdit = async (job: JobRow) => {
      await page.goto(`/jobs/new?edit=${job.id}`);
      await settle(page);
      await expect(vis(page.getByPlaceholder("Title", { exact: true })).first()).toHaveValue(job.title, { timeout: 30_000 });
    };
    const update = async (job: JobRow, newTitle: string) => {
      await vis(page.getByPlaceholder("Title", { exact: true })).first().fill(newTitle);
      const patch = page.waitForResponse((r) => r.request().method() === "PATCH" && /\/rest\/v1\/jobs\?/.test(r.url()), { timeout: 20_000 });
      await vis(page.getByRole("button", { name: "Update Job", exact: true })).first().click();
      const res = await patch;
      expect(res.status(), `Update Job was rejected: ${(await res.text()).slice(0, 200)}`).toBeLessThan(300);
      await page.waitForURL(new RegExp(`/jobs/${job.id}$`), { timeout: 20_000 });
      const after = await readJob(page, job.id);
      expect(after?.title, "Update Job did not save the new title").toBe(newTitle);
      return after as JobRow;
    };
    const stamp = (v: string | null) => (v ? Date.parse(v) : null);

    // ── A title-only edit must not rewrite the lifecycle.
    for (const job of [inProgress, complete, cancelled]) {
      await openEdit(job);
      const after = await update(job, `${job.title} edited`);
      expect.soft(after.status, `editing only the title of a "${job.status}" job rewrote its status (JobCreate.tsx derives status from the date on every save)`).toBe(job.status);
      expect.soft(stamp(after.completed_at), `editing only the title of a "${job.status}" job changed completed_at`).toBe(stamp(job.completed_at));
    }

    // ── An undated job stays undated.
    await openEdit(undated);
    const undatedAfter = await update(undated, `${undated.title} edited`);
    expect.soft(undatedAfter.scheduled_date, "saving an undated job from the edit form booked it for today").toBeNull();
    expect.soft(undatedAfter.status, "saving an undated job from the edit form made it scheduled").toBe("unscheduled");

    // ── A price set to $0 is saved as $0.
    await openEdit(priced);
    const pricedRow = vis(page.getByPlaceholder("Search or type product/service name"))
      .first()
      .locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' mb-6 ')][1]");
    await expect(pricedRow.getByPlaceholder("$0.00").nth(1)).toHaveValue("150");
    await pricedRow.getByPlaceholder("$0.00").nth(1).fill("0");
    const pricedAfter = await update(priced, `${priced.title} edited`);
    expect.soft(
      pricedAfter.estimated_cost_cents,
      "setting the price to $0 sent estimated_cost null, which jobs_reconcile_money ignores — the old price stayed",
    ).toBe(0);

    // ── A zero-priced job keeps its description.
    await openEdit(zero);
    const zeroAfter = await update(zero, `${zero.title} edited`);
    expect.soft(zeroAfter.description, "editing a zero-priced job erased its description").toBe(zero.description);

    // ── A lead-less crew stays lead-less. The tech already has the visit as a
    // stop, so promoting them on a title-only save would add the job beside it.
    await openEdit(crewOnly);
    const crewOnlyAfter = await update(crewOnly, `${crewOnly.title} edited`);
    expect.soft(
      crewOnlyAfter.assigned_agent_id,
      "a title-only save promoted a lead-less crew to the job's lead, which puts the job on their route next to the visit they already have",
    ).toBeNull();
    const crewOnlyRows = (await restSelect(page, `job_team_members?select=agent_id&job_id=eq.${crewOnly.id}`)) as Array<{ agent_id: string }>;
    expect.soft(crewOnlyRows.map((r) => r.agent_id), "a title-only save changed a lead-less job's crew").toEqual([crew.user_id]);

    // ── Every team chip is saved, not just the first.
    await openEdit(team);
    await vis(page.getByRole("button", { name: "Assign", exact: true })).first().click();
    const picker = vis(page.getByRole("dialog").filter({ hasText: "Select team" })).first();
    await expect(picker).toBeVisible();
    const names = [...new Set((await picker.getByRole("button").allInnerTexts()).map((t) => t.trim()).filter(Boolean))].slice(0, 3);
    if (names.length < 2) {
      testInfo.annotations.push({ type: "note", description: "fewer than two assignable staff; the multi-chip save was not exercised" });
      await page.keyboard.press("Escape");
    } else {
      for (const n of names) await picker.getByRole("button", { name: n, exact: true }).first().click();
      await page.keyboard.press("Escape");
      // Not exact: each chip's text also carries the person's initials.
      for (const n of names) await expect(vis(page.getByText(n)).first()).toBeVisible();
      disposeRest(`job_team_members?job_id=eq.${team.id}`);
      const teamAfter = await update(team, `${team.title} edited`);
      const staff = (await restSelect(page, "profiles?select=id,user_id,full_name&limit=500")) as Profile[];
      const firstUserId = staff.find((p) => p.full_name === names[0])?.user_id ?? null;
      expect(teamAfter.assigned_agent_id, "the first team chip did not become assigned_agent_id").toBe(firstUserId);
      const members = (await restSelect(page, `job_team_members?select=agent_id&job_id=eq.${team.id}`)) as unknown[];
      expect.soft(
        members.length,
        `${names.length} team chips were added and ${members.length} job_team_members rows exist — the edit form saves only the first chip, to assigned_agent_id`,
      ).toBe(names.length);
    }
  });

  // The copy keeps the source's date, which the form shows before Save; moving
  // it is the user's call, so the date is not asserted. ?edit= on a trashed job
  // is asserted in jobs.spec.ts.
  test("Create Similar Job copies a job; ?clone= refuses a trashed source", async ({ signedIn }, testInfo) => {
    const page = signedIn;
    test.setTimeout(180_000);
    await guardOutbound(page.context());
    const tag = makeTag(testInfo, "CLONE");
    const cust = await seedCustomer(page, tag);
    const past = await seedJob(page, cust.id, `${tag} past`, {
      scheduled_date: localDate(-60),
      estimated_cost: 80,
      actual_cost: 20,
      priority: "high",
      job_type: "repair",
    });

    await page.goto(`/jobs/${past.id}`);
    await jobPageReady(page);
    await openMore(page);
    await page.getByRole("menuitem", { name: "Create Similar Job" }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/new\\?clone=${past.id}`));
    await expect(vis(page.getByPlaceholder("Title", { exact: true })).first()).toHaveValue(past.title, { timeout: 30_000 });

    const post = page.waitForResponse(isJobsPost, { timeout: 20_000 });
    await clickCentered(vis(page.getByRole("button", { name: "Save Job", exact: true })).first());
    const res = await post;
    const clones = await adoptJobsTitled(page, past.title, past.id);
    expect(res.status(), `the clone POST was rejected: ${(await res.text()).slice(0, 300)}`).toBeLessThan(300);
    expect(clones.length, "Create Similar Job did not save exactly one copy").toBe(1);
    const clone = clones[0];
    expect(clone.customer_id).toBe(cust.id);
    expect(clone.priority).toBe("high");
    expect(clone.job_type).toBe("repair");
    expect(clone.estimated_cost_cents).toBe(8_000);
    expect(clone.actual_cost_cents).toBe(2_000);
    expect(clone.quote_id).toBeNull();

    // ── A trashed source is refused, with no prefill.
    const trashed = await seedJob(page, cust.id, `${tag} trashed`, { scheduled_date: localDate(40) });
    const trash = await restWrite(page, "PATCH", `jobs?id=eq.${trashed.id}&select=id`, { deleted_at: new Date().toISOString() });
    expect(Array.isArray(trash.json) ? trash.json.length : 0, "could not trash the source job").toBe(1);
    await page.goto(`/jobs/new?clone=${trashed.id}`);
    await settle(page);
    await expect(vis(page.getByText(/is in the trash/i)).first()).toBeVisible({ timeout: 30_000 });
    await expect(vis(page.getByText(/a deleted job can.t be copied/i)).first()).toBeVisible();
    await expect(vis(page.getByPlaceholder("Title", { exact: true })), "?clone= prefilled a form from a trashed job").toHaveCount(0);
    await expect(vis(page.getByRole("button", { name: /^(Update|Save) Job$/ }))).toHaveCount(0);
  });

  // What happens to a trashed job's visits is asserted in
  // jobs-field-schedule-photos.spec.ts ("a job trashed while the technician has it open").
  test("a technician who opens /jobs/new?edit= gets no editor and cannot trash the job; the owner's Restore clears deleted_at", async ({
    signedIn,
    signedInAsTech,
  }, testInfo) => {
    const page = signedIn;
    const tech = signedInAsTech;
    test.setTimeout(240_000);
    await guardOutbound(page.context());
    await guardOutbound(tech.context());

    const tag = makeTag(testInfo, "TECHEDIT");
    const cust = await seedCustomer(page, tag);
    const job = await seedJob(page, cust.id, `${tag} tech edit`, { scheduled_date: localDate(40) });

    await tech.goto(`/jobs/new?edit=${job.id}`);
    await settle(tech);
    const techTitle = vis(tech.getByPlaceholder("Title", { exact: true })).first();
    const editorShown = await techTitle.waitFor({ state: "visible", timeout: 20_000 }).then(
      () => true,
      () => false,
    );
    expect.soft(editorShown, "a technician who types /jobs/new?edit= gets the full job editor (JobCreate has no role check)").toBe(false);

    if (editorShown) {
      await expect(techTitle).toHaveValue(job.title, { timeout: 20_000 });
      await techTitle.fill(`${job.title} by tech`);
      const patch = tech.waitForResponse((r) => r.request().method() === "PATCH" && /\/rest\/v1\/jobs\?/.test(r.url()), { timeout: 20_000 }).catch(() => null);
      await clickCentered(vis(tech.getByRole("button", { name: "Update Job", exact: true })).first());
      await patch;
      const afterEdit = await pollUntil(() => readJob(page, job.id), (r) => r?.title !== job.title, 8_000);
      expect.soft(afterEdit?.title, "a technician's Update Job rewrote the job").toBe(job.title);
      if (afterEdit && afterEdit.title !== job.title) {
        await restWrite(page, "PATCH", `jobs?id=eq.${job.id}`, { title: job.title });
      }

      await tech.goto(`/jobs/new?edit=${job.id}`);
      await settle(tech);
      const del = vis(tech.getByRole("button", { name: "Delete", exact: true })).first();
      const deleteShown = await del.waitFor({ state: "visible", timeout: 20_000 }).then(
        () => true,
        () => false,
      );
      if (deleteShown) {
        let confirmText = "";
        tech.once("dialog", (dialog: Dialog) => {
          confirmText = dialog.message();
          dialog.accept().catch(() => undefined);
        });
        await clickCentered(del);
        const trashedByTech = await pollUntil(() => readJob(page, job.id), (r) => !!r?.deleted_at, 15_000);
        expect.soft(
          confirmText,
          "the edit form's Delete confirmation says the delete cannot be undone, but it is a restorable soft delete",
        ).not.toMatch(/cannot be undone/i);
        expect.soft(trashedByTech?.deleted_at ?? null, "a technician trashed a job from the edit form").toBeNull();
      }
    }

    // ── The owner restores from the job page.
    if (!(await readJob(page, job.id))?.deleted_at) {
      const res = await restWrite(page, "PATCH", `jobs?id=eq.${job.id}&select=id`, { deleted_at: new Date().toISOString() });
      expect(Array.isArray(res.json) ? res.json.length : 0, "could not trash the job for the restore check").toBe(1);
    }
    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);
    await expect(vis(page.getByText("This job is in the trash")).first()).toBeVisible();
    await clickCentered(vis(page.getByRole("button", { name: /Restore Job/ })).first());
    const restored = await pollUntil(() => readJob(page, job.id), (r) => !r?.deleted_at, 20_000);
    expect(restored?.deleted_at ?? null, "the owner's Restore Job did not clear deleted_at").toBeNull();
    await expect(page.getByText("This job is in the trash")).toHaveCount(0, { timeout: 20_000 });
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 4. The job page header: status, reopen, rename
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("job header", () => {
  // Choosing "Invoiced" by hand on a job with no invoice, and Reopen Job on an
  // invoiced job, are deliberate manual overrides, so neither is refused here.
  test("the status select, Reopen Job and the title pencil write the row and the activity log", async ({
    signedIn,
  }, testInfo) => {
    test.fail(
      true,
      "Known bug T-jobs-office-5, S-jobs-status-change: the header status select keys completed_at on the OLD status being 'complete', so complete → invoiced wipes it and invoiced → scheduled keeps a stale one",
    );
    const page = signedIn;
    test.setTimeout(300_000);
    await guardOutbound(page.context());
    const tag = makeTag(testInfo, "STATUS");
    const cust = await seedCustomer(page, tag);
    const job = await seedJob(page, cust.id, `${tag} status`, { scheduled_date: localDate(40) });
    const closedInvoiced = await seedJob(page, cust.id, `${tag} invoiced closed`, { status: "invoiced", completed_at: isoDaysAgo(2), scheduled_date: localDate(42) });
    const undatedInvoiced = await seedJob(page, cust.id, `${tag} reopen undated`, { status: "invoiced", completed_at: isoDaysAgo(3) });

    // ── Completed sets completed_at.
    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);
    await chooseStatus(page, "Completed");
    const completed = await pollUntil(() => readJob(page, job.id), (r) => r?.status === "complete" && !!r.completed_at, 20_000);
    expect(completed?.status).toBe("complete");
    expect(completed?.completed_at, "Completed did not set completed_at").not.toBeNull();
    await expect(fieldValue(page, "Marked closed")).not.toHaveText("No", { timeout: 20_000 });
    await expectActivity(page, job.id, "completed");

    // ── Invoiced, by hand: still a closed job, so it keeps its completion time.
    await chooseStatus(page, "Invoiced");
    const invoicedByHand = await pollUntil(() => readJob(page, job.id), (r) => r?.status === "invoiced", 20_000);
    expect(invoicedByHand?.status, "choosing Invoiced did not save").toBe("invoiced");
    expect.soft(
      invoicedByHand?.completed_at ?? null,
      "complete → invoiced from the header select wiped completed_at (it is cleared whenever the OLD status is 'complete')",
    ).toBe(completed?.completed_at ?? null);

    // ── Back to Scheduled: completed_at is cleared and the header says so.
    await chooseStatus(page, "Scheduled");
    const reopenedBySelect = await pollUntil(() => readJob(page, job.id), (r) => r?.status === "scheduled", 20_000);
    expect(reopenedBySelect?.status).toBe("scheduled");
    expect(reopenedBySelect?.completed_at ?? null, "complete → invoiced → scheduled left completed_at set").toBeNull();
    await expect(fieldValue(page, "Marked closed")).toHaveText("No", { timeout: 20_000 });
    await expectActivity(page, job.id, "updated");

    // ── An invoiced job that carries completed_at, moved to Scheduled.
    await page.goto(`/jobs/${closedInvoiced.id}`);
    await jobPageReady(page);
    await chooseStatus(page, "Scheduled");
    const leftInvoiced = await pollUntil(() => readJob(page, closedInvoiced.id), (r) => r?.status === "scheduled", 20_000);
    expect(leftInvoiced?.status).toBe("scheduled");
    expect.soft(
      leftInvoiced?.completed_at ?? null,
      "moving an invoiced job back to Scheduled kept completed_at (it is only cleared when the OLD status is 'complete')",
    ).toBeNull();

    // ── Reopen Job on an invoiced job with no invoice.
    await page.goto(`/jobs/${undatedInvoiced.id}`);
    await jobPageReady(page);
    await openMore(page);
    await page.getByRole("menuitem", { name: "Reopen Job" }).click();
    const reopened = await pollUntil(() => readJob(page, undatedInvoiced.id), (r) => r?.status !== "invoiced", 20_000);
    expect(reopened?.status, "Reopen on an undated job must make it unscheduled").toBe("unscheduled");
    expect(reopened?.completed_at ?? null, "Reopen did not clear completed_at").toBeNull();
    await expectActivity(page, undatedInvoiced.id, "reopened");

    // ── Rename: desktop pencil, Enter saves, Escape discards. The phone has none.
    if (isPhone(page)) {
      await page.goto(`/jobs/${job.id}`);
      await jobPageReady(page);
      await expect(vis(page.getByRole("combobox", { name: "Job status" })).first()).toBeVisible();
      await expect(vis(page.getByRole("button", { name: "Edit job title" }))).toHaveCount(0);
    } else {
      await page.goto(`/jobs/${job.id}`);
      await jobPageReady(page);
      const renamed = `${job.title} renamed`;
      await vis(page.getByRole("button", { name: "Edit job title" })).first().click();
      const input = vis(page.getByRole("textbox", { name: "Job title" })).first();
      await input.fill(renamed);
      await input.press("Enter");
      const afterRename = await pollUntil(() => readJob(page, job.id), (r) => r?.title === renamed, 20_000);
      expect(afterRename?.title, "Enter did not save the new title").toBe(renamed);
      await expect(vis(page.getByRole("heading", { level: 1, name: renamed })).first()).toBeVisible();
      await expectActivity(page, job.id, "updated", renamed);

      await vis(page.getByRole("button", { name: "Edit job title" })).first().click();
      const again = vis(page.getByRole("textbox", { name: "Job title" })).first();
      await again.fill(`${job.title} discarded`);
      await again.press("Escape");
      await expect(vis(page.getByRole("textbox", { name: "Job title" }))).toHaveCount(0);
      const afterEscape = await pollUntil(() => readJob(page, job.id), (r) => r?.title !== renamed, 3_000);
      expect(afterEscape?.title, "Escape saved the discarded title").toBe(renamed);
    }
  });

});

/* ══════════════════════════════════════════════════════════════════════════
 * 5. The Assignment card
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("job assignment", () => {
  test("the team toggle writes job_team_members, should set the route assignment, and refuses to write blind", async ({
    signedIn,
  }, testInfo) => {
    const page = signedIn;
    test.skip(isPhone(page), "the Assignment card is the same on a phone; the desktop run covers it");
    test.setTimeout(240_000);
    await guardOutbound(page.context());
    const crew = await crewMember(page);
    const tag = makeTag(testInfo, "TEAM");
    const cust = await seedCustomer(page, tag);
    const jobA = await seedJob(page, cust.id, `${tag} team`, { scheduled_date: localDate(40) });
    disposeRest(`job_team_members?job_id=eq.${jobA.id}`);
    const jobB = await seedJob(page, cust.id, `${tag} assigned in form`, { scheduled_date: localDate(41), assigned_agent_id: crew.user_id });

    const teamRows = async (jobId: string) =>
      (await restSelect(page, `job_team_members?select=agent_id&job_id=eq.${jobId}`)) as Array<{ agent_id: string }>;
    const memberBox = (name: string) =>
      vis(page.getByRole("dialog").filter({ hasText: "Assign team members" }))
        .first()
        .getByText(name, { exact: true })
        .locator("xpath=ancestor::label[1]")
        .getByRole("checkbox");
    const crewBox = () => memberBox(crew.full_name);
    const isTeamWrite = (req: Request) =>
      req.method() !== "GET" && req.method() !== "HEAD" && /\/rest\/v1\/job_team_members(\?|$)/.test(req.url());
    /** The job_team_members writes the page sends while `run` drives it. */
    const teamWritesDuring = async (run: () => Promise<void>): Promise<string[]> => {
      const seen: string[] = [];
      const note = (req: Request) => {
        if (isTeamWrite(req)) seen.push(req.method());
      };
      page.on("request", note);
      try {
        await run();
      } finally {
        page.off("request", note);
      }
      return seen;
    };
    const writeBehindPage = async (jobId: string, body: Record<string, unknown>) => {
      const res = await restWrite(page, "PATCH", `jobs?id=eq.${jobId}&select=id`, body);
      expect(res.status, `could not change the job behind the page: ${res.text.slice(0, 200)}`).toBeLessThan(300);
      expect(((res.json as unknown[] | null) ?? []).length, "the write behind the page matched no rows").toBe(1);
    };

    // ── Add.
    await page.goto(`/jobs/${jobA.id}`);
    await jobPageReady(page);
    await expect(vis(page.getByText("None assigned", { exact: true })).first()).toBeVisible();
    await vis(page.getByRole("button", { name: "Edit team" })).first().click();
    const insert = page.waitForResponse((r) => r.request().method() === "POST" && /\/rest\/v1\/job_team_members(\?|$)/.test(r.url()), { timeout: 20_000 });
    await crewBox().click();
    expect((await insert).status(), "the team insert was rejected").toBeLessThan(300);
    const added = await pollUntil(() => teamRows(jobA.id), (r) => r.length === 1, 15_000);
    expect(added.map((r) => r.agent_id)).toEqual([crew.user_id]);
    const routeAfterAdd = await readJob(page, jobA.id);
    expect.soft(
      routeAfterAdd?.assigned_agent_id ?? null,
      "adding a tech on the Assignment card left jobs.assigned_agent_id null — MyRoutes, TechRouteDetail and the list avatar read that column, so the job is not on their route",
    ).toBe(crew.user_id);

    // ── Remove.
    const remove = page.waitForResponse((r) => r.request().method() === "DELETE" && /\/rest\/v1\/job_team_members(\?|$)/.test(r.url()), { timeout: 20_000 });
    await crewBox().click();
    expect((await remove).status(), "the team delete was rejected").toBeLessThan(300);
    const removed = await pollUntil(() => teamRows(jobA.id), (r) => r.length === 0, 15_000);
    expect(removed, "unchecking did not delete the job_team_members row").toEqual([]);
    expect(
      (await readJob(page, jobA.id))?.assigned_agent_id ?? null,
      "removing the only team member left the job on their route",
    ).toBeNull();
    await page.keyboard.press("Escape");

    // ── A job assigned in the form.
    await page.goto(`/jobs/${jobB.id}`);
    await jobPageReady(page);
    await expect(vis(page.getByRole("heading", { name: "Assignment" })).first()).toBeVisible();
    await expect
      .soft(
        vis(page.getByText("None assigned", { exact: true })),
        "a job assigned to a tech in the form shows 'None assigned' — the card reads only job_team_members",
      )
      .toHaveCount(0);

    // ── Removing that lead. They have no crew row, so the lead write is the
    // whole change and no crew DELETE is sent.
    const teamDeletes: string[] = [];
    const noteTeamDelete = (req: Request) => {
      if (req.method() === "DELETE" && /\/rest\/v1\/job_team_members(\?|$)/.test(req.url())) teamDeletes.push(req.url());
    };
    page.on("request", noteTeamDelete);
    try {
      await vis(page.getByRole("button", { name: "Edit team" })).first().click();
      const leadPatch = page.waitForResponse((r) => r.request().method() === "PATCH" && /\/rest\/v1\/jobs\?/.test(r.url()), { timeout: 20_000 });
      await crewBox().click();
      expect((await leadPatch).status(), "the lead write was rejected").toBeLessThan(300);
      const jobBAfter = await pollUntil(() => readJob(page, jobB.id), (j) => (j?.assigned_agent_id ?? null) === null, 15_000);
      expect(jobBAfter?.assigned_agent_id ?? null, "unchecking a lead assigned in the form left the job on their route").toBeNull();
      await page.keyboard.press("Escape");
      await expect(vis(page.getByText("None assigned", { exact: true })).first()).toBeVisible({ timeout: 15_000 });
    } finally {
      page.off("request", noteTeamDelete);
    }
    expect(teamDeletes, "removing a lead with no crew row sent a job_team_members DELETE").toEqual([]);
    expect(await teamRows(jobB.id)).toEqual([]);

    // ── A job trashed while its page is open. The lead write is fenced on
    // deleted_at and matches no row, so the card has to say the job moved
    // under it rather than flick the checkbox back with nothing said.
    const jobC = await seedJob(page, cust.id, `${tag} trashed under the page`, { scheduled_date: localDate(42), assigned_agent_id: crew.user_id });
    await page.goto(`/jobs/${jobC.id}`);
    await jobPageReady(page);
    await writeBehindPage(jobC.id, { deleted_at: new Date().toISOString() });
    const staleWrites = await teamWritesDuring(async () => {
      await vis(page.getByRole("button", { name: "Edit team" })).first().click();
      await crewBox().click();
      await expect(toast(page, "Couldn't remove them from the team"), "a lead write that matched no row said nothing").toBeVisible({ timeout: 15_000 });
      await expect(toast(page, /moved to the trash or deleted after this page loaded/)).toBeVisible();
    });
    expect((await readJob(page, jobC.id))?.assigned_agent_id ?? null, "the trashed job's lead changed").toBe(crew.user_id);
    expect(staleWrites, "the toggle wrote job_team_members for a job that moved under the page").toEqual([]);
    await page.keyboard.press("Escape");

    // ── Adding to a job with no lead, trashed while its page is open. The lead
    // write matches no row, and the crew insert must not land on the trashed
    // job.
    const second = await secondMember(page, crew);
    const jobD = await seedJob(page, cust.id, `${tag} lead-less trashed under the page`, { scheduled_date: localDate(43) });
    disposeRest(`job_team_members?job_id=eq.${jobD.id}`);
    await page.goto(`/jobs/${jobD.id}`);
    await jobPageReady(page);
    await expect(vis(page.getByText("None assigned", { exact: true })).first()).toBeVisible();
    await writeBehindPage(jobD.id, { deleted_at: new Date().toISOString() });
    const leadlessTrashWrites = await teamWritesDuring(async () => {
      await vis(page.getByRole("button", { name: "Edit team" })).first().click();
      await crewBox().click();
      await expect(toast(page, "Couldn't add them to the team"), "adding to a lead-less job trashed under the page said nothing").toBeVisible({ timeout: 15_000 });
      await expect(toast(page, /moved to the trash or deleted after this page loaded/)).toBeVisible();
    });
    expect(leadlessTrashWrites, "the toggle inserted a crew row on a lead-less job trashed under the page").toEqual([]);
    expect(await teamRows(jobD.id)).toEqual([]);
    expect((await readJob(page, jobD.id))?.assigned_agent_id ?? null, "the trashed job was given a lead").toBeNull();
    await page.keyboard.press("Escape");

    // ── Adding a second person to a job WITH a lead, trashed while its page is
    // open. The lead write was never meant to land here, so zero rows alone
    // does not show the job moved; the page has to look before the insert.
    const jobE = await seedJob(page, cust.id, `${tag} led trashed under the page`, { scheduled_date: localDate(44), assigned_agent_id: crew.user_id });
    disposeRest(`job_team_members?job_id=eq.${jobE.id}`);
    await page.goto(`/jobs/${jobE.id}`);
    await jobPageReady(page);
    await writeBehindPage(jobE.id, { deleted_at: new Date().toISOString() });
    const ledTrashWrites = await teamWritesDuring(async () => {
      await vis(page.getByRole("button", { name: "Edit team" })).first().click();
      await expect(crewBox(), "the page did not show the job's lead").toBeChecked();
      await memberBox(second.full_name).click();
      await expect(toast(page, "Couldn't add them to the team"), "adding to a led job trashed under the page said nothing").toBeVisible({ timeout: 15_000 });
      await expect(toast(page, /moved to the trash or deleted after this page loaded/)).toBeVisible();
    });
    expect(ledTrashWrites, "the toggle inserted a crew row on a led job trashed under the page").toEqual([]);
    expect(await teamRows(jobE.id)).toEqual([]);
    expect((await readJob(page, jobE.id))?.assigned_agent_id ?? null, "the trashed job's lead changed").toBe(crew.user_id);
    await page.keyboard.press("Escape");

    // ── A job with no lead, given one behind the open page. The page still
    // shows no lead, so its lead write matches no row; but the job is live and
    // simply has a lead now, so the person ticked joins the crew and the lead
    // stays. Two quick ticks, or a second tick before the page has re-read the
    // job after the first, reach the same state.
    const jobF = await seedJob(page, cust.id, `${tag} lead set behind the page`, { scheduled_date: localDate(46) });
    disposeRest(`job_team_members?job_id=eq.${jobF.id}`);
    await page.goto(`/jobs/${jobF.id}`);
    await jobPageReady(page);
    await expect(vis(page.getByText("None assigned", { exact: true })).first()).toBeVisible();
    await writeBehindPage(jobF.id, { assigned_agent_id: crew.user_id });
    await vis(page.getByRole("button", { name: "Edit team" })).first().click();
    await expect(crewBox(), "the page re-read the job, so this step no longer tests a stale page").not.toBeChecked();
    const crewInsert = page.waitForResponse((r) => isTeamWrite(r.request()) && r.request().method() === "POST", { timeout: 20_000 });
    await memberBox(second.full_name).click();
    expect((await crewInsert).status(), "adding to a job whose lead was set behind the page sent no crew insert, or it was rejected").toBeLessThan(300);
    const joined = await pollUntil(() => teamRows(jobF.id), (r) => r.length === 1, 15_000);
    expect(joined.map((r) => r.agent_id), "the person ticked did not join the crew").toEqual([second.user_id]);
    expect((await readJob(page, jobF.id))?.assigned_agent_id ?? null, "adding a crew member moved the lead").toBe(crew.user_id);
    await expect(crewBox(), "the card does not show the lead set behind the page").toBeChecked({ timeout: 15_000 });
    await expect(memberBox(second.full_name)).toBeChecked();
    await expect(toast(page, "Couldn't add them to the team"), "a live job with a lead refused a crew member").toHaveCount(0);
    await page.keyboard.press("Escape");

    // ── A failed team read must block writes.
    const writes: string[] = [];
    const teamRoute = /\/rest\/v1\/job_team_members(\?|$)/;
    await page.route(teamRoute, async (route) => {
      const req = route.request();
      if (req.method() !== "GET") {
        writes.push(req.method());
        await route.fallback();
        return;
      }
      const response = await route.fetch().catch(() => null);
      if (!response) return;
      await route.fulfill({
        response,
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ code: "XX000", message: "e2e: the team read is stubbed to fail" }),
      });
    });
    try {
      await page.goto(`/jobs/${jobA.id}`);
      await jobPageReady(page);
      await expect(vis(page.getByText("Couldn't load the team for this job.")).first()).toBeVisible({ timeout: 60_000 });
      await vis(page.getByRole("button", { name: "Edit team" })).first().click();
      await crewBox().click();
      await expect(toast(page, "Team list unavailable")).toBeVisible();
      await pollUntil(async () => writes.length, (n) => n > 0, 2_000);
      expect(writes, "the toggle wrote to job_team_members against a team list it never loaded").toEqual([]);
      expect(await teamRows(jobA.id)).toEqual([]);
    } finally {
      await page.unroute(teamRoute);
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 6. The job page's money panels and extras
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("job page panels", () => {
  test("pencil routes, Add Expense, counted expenses, the margin maths, show_costs, time entries and the rail", async ({
    signedIn,
  }, testInfo) => {
    const page = signedIn;
    test.skip(isPhone(page), "the collapsible rail and the desktop tables are lg-only; the phone renders the same data inline");
    test.setTimeout(240_000);
    await guardOutbound(page.context());
    const owner = await profileFor(page, "owner");
    const crew = await crewMember(page);
    const tag = makeTag(testInfo, "MONEY");
    const cust = await seedCustomer(page, tag);
    const quote = await insertRow<{ id: string }>(page, "quotes", { customer_id: cust.id, status: "draft", subject: `${tag} quote`, subtotal_cents: 0, amount_total: 0 });
    const quoted = await seedJob(page, cust.id, `${tag} quoted`, { scheduled_date: localDate(45), quote_id: quote.id });
    const job = await seedJob(page, cust.id, `${tag} margin`, { scheduled_date: localDate(40), estimated_cost: 200, actual_cost: 50 });
    const counted = await insertRow<{ id: string; title: string }>(
      page,
      "expenses",
      { title: `${tag} counted`, status: "pending", amount_cents: 3_000, amount: 30, category: "Reimbursable", expense_date: localDate(0), job_id: job.id, entered_by: owner?.user_id ?? null },
      "id,title",
    );
    const rejected = await insertRow<{ id: string; title: string }>(
      page,
      "expenses",
      { title: `${tag} rejected`, status: "rejected", amount_cents: 1_500, amount: 15, category: "Reimbursable", expense_date: localDate(0), job_id: job.id, entered_by: owner?.user_id ?? null },
      "id,title",
    );
    await insertRow(page, "job_time_entries", { job_id: job.id, agent_id: crew.id, note: `${tag} shift`, ...closedShift(60) });

    // ── Product / Service pencil: the quote when there is one, the edit form otherwise.
    await page.goto(`/jobs/${quoted.id}`);
    await jobPageReady(page);
    await vis(page.getByRole("button", { name: "Edit line items on the linked quote" })).first().click();
    await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}`));

    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);
    await expect(fieldValue(page, "Subtotal")).toHaveText(money(job.estimated_cost_cents));
    await expect(fieldValue(page, "Total price")).toHaveText(money(job.estimated_cost_cents));
    await expect(fieldValue(page, "Total cost")).toHaveText(money(job.actual_cost_cents));
    await vis(page.getByRole("button", { name: "Edit job line items" })).first().click();
    await expect(page).toHaveURL(new RegExp(`/jobs/new\\?edit=${job.id}`));
    await expect(vis(page.getByPlaceholder("Title", { exact: true })).first()).toHaveValue(job.title, { timeout: 30_000 });

    // ── Add Expense opens /expenses?new=1&jobId= with the job chosen.
    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);
    const navigations: string[] = [];
    const onNav = (frame: Frame) => {
      if (frame === page.mainFrame()) navigations.push(frame.url());
    };
    page.on("framenavigated", onNav);
    await vis(page.getByRole("button", { name: "Add Expense" })).first().click();
    await expect(vis(page.getByPlaceholder("Item name")).first()).toBeVisible({ timeout: 20_000 });
    page.off("framenavigated", onNav);
    expect(
      navigations.some((u) => {
        const url = new URL(u);
        return url.pathname === "/expenses" && url.searchParams.get("new") === "1" && url.searchParams.get("jobId") === job.id;
      }),
      `Add Expense did not open /expenses?new=1&jobId=${job.id} (went to ${navigations.join(", ")})`,
    ).toBe(true);
    await expect(vis(page.getByRole("combobox").filter({ hasText: job.title })).first()).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press("Escape");

    // ── The job's Expenses card: both listed, only the counted one totalled.
    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);
    const expensesCard = cardWithHeading(page, "Expenses");
    await expect(vis(expensesCard.getByText(counted.title, { exact: true })).first()).toBeVisible();
    await expect(vis(expensesCard.getByText(rejected.title)).first()).toBeVisible();
    await expect(vis(expensesCard.getByText("Total: $30.00", { exact: true })).first()).toBeVisible();
    await expect(vis(expensesCard.getByText(/1 expense is listed but excluded from the total/)).first()).toBeVisible();

    // ── Margin = (estimated − actual − counted expenses) / estimated, in cents.
    const revenue = job.estimated_cost_cents;
    const cost = job.actual_cost_cents + 3_000;
    const pct = Math.round(((revenue - cost) / revenue) * 100);
    const marginCard = cardWithHeading(page, "Profit margin");
    await expect(marginCard.getByText(`${pct}%`, { exact: true })).toBeVisible();
    await expect(marginCard.getByText(money(revenue - cost), { exact: true })).toBeVisible();
    await expect(marginCard.getByText(money(cost), { exact: true })).toBeVisible();

    // ── A closed technician entry: its duration, and no controls beyond the clock.
    const labor = cardWithHeading(page, "Labor");
    // Not exact: the owner's own entry carries a "You" suffix in the same cell.
    await expect(vis(labor.getByText(crew.full_name)).first()).toBeVisible();
    await expect(vis(labor.getByRole("cell", { name: "1h 0m", exact: true })).first()).toBeVisible();
    await expect(vis(labor.getByText("Total: 1h 0m", { exact: true })).first()).toBeVisible();
    await expect(labor.getByRole("button", { name: /Add Time Entry|edit|delete|remove/i })).toHaveCount(0);
    const laborButtons = (await vis(labor.getByRole("button")).allInnerTexts()).map((t) => t.trim());
    expect(laborButtons.every((t) => /^Clock (In|Out)/.test(t)), `unexpected controls on the Labor card: ${laborButtons.join(", ")}`).toBe(true);

    // ── show_costs false hides the margin card. Stubbed on the GET, never written.
    const settingsRoute = /\/rest\/v1\/company_settings\?/;
    await page.route(settingsRoute, async (route) => {
      const req = route.request();
      if (req.method() !== "GET" || new URL(req.url()).searchParams.get("select") !== "show_costs") {
        await route.fallback();
        return;
      }
      const response = await route.fetch().catch(() => null);
      if (!response) return;
      const row = { show_costs: false };
      const wantsObject = (req.headers()["accept"] ?? "").includes("vnd.pgrst.object");
      await route.fulfill({ response, status: 200, contentType: "application/json", body: JSON.stringify(wantsObject ? row : [row]) });
    });
    try {
      await page.reload();
      await jobPageReady(page);
      await expect(vis(page.getByRole("heading", { name: "Product / Service" })).first()).toBeVisible();
      await expect(vis(page.getByRole("heading", { name: "Profit margin" })), "show_costs=false still shows the margin card").toHaveCount(0);
    } finally {
      await page.unroute(settingsRoute);
    }

    // ── Collapsing the rail survives a reload.
    await page.reload();
    await jobPageReady(page);
    await expect(vis(page.getByRole("heading", { name: "Profit margin" })).first()).toBeVisible();
    await vis(page.getByRole("button", { name: "Hide insights rail" })).first().click();
    await expect(vis(page.getByRole("heading", { name: "Profit margin" }))).toHaveCount(0);
    await page.reload();
    await jobPageReady(page);
    const show = vis(page.getByRole("button", { name: "Show insights rail" })).first();
    await expect(show, "the collapsed rail did not persist across a reload").toBeVisible();
    await expect(vis(page.getByRole("heading", { name: "Profit margin" }))).toHaveCount(0);
    await show.click();
    await expect(vis(page.getByRole("heading", { name: "Profit margin" })).first()).toBeVisible();
  });

  test("extras: costs CSV, print, View as Client, the client card, controls shipped disabled, and Job history", async ({
    signedIn,
  }, testInfo) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-jobs-office-11, S-jobs-history: 'Job history' opens the whole company's activity feed, and the Reminders tab says reminders are sent automatically when nothing sends one",
    );
    const page = signedIn;
    test.skip(isPhone(page), "history, the rail and the desktop More menu are md+; the phone menu is covered in jobs.spec.ts");
    test.setTimeout(300_000);
    await guardOutbound(page.context());
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const owner = await profileFor(page, "owner");
    const crew = await crewMember(page);
    const tag = makeTag(testInfo, "EXTRAS");
    const cust = await seedCustomer(page, tag);
    const prop = await seedProperty(page, cust.id, tag);
    const quote = await insertRow<{ id: string }>(page, "quotes", { customer_id: cust.id, status: "draft", subject: `${tag} quote`, subtotal_cents: 12_000, amount_total: 12_000 });
    await insertRow(page, "quote_line_items", { quote_id: quote.id, description: `${tag} Filter: cartridge swap`, quantity: 1, unit_price_cents: 12_000, sort_order: 0 });
    const job = await seedJob(page, cust.id, `${tag} extras`, { scheduled_date: localDate(40), property_id: prop.id, quote_id: quote.id, estimated_cost: 120, actual_cost: 30 });
    const other = await seedJob(page, cust.id, `${tag} other`, { scheduled_date: localDate(41) });
    const expense = await insertRow<{ id: string; title: string }>(
      page,
      "expenses",
      { title: `${tag} chlorine`, status: "approved", amount_cents: 3_000, amount: 30, category: "Reimbursable", expense_date: localDate(0), job_id: job.id, entered_by: owner?.user_id ?? null },
      "id,title",
    );
    await insertRow(page, "job_time_entries", { job_id: job.id, agent_id: crew.id, note: `${tag} shift`, ...closedShift(60) });
    await insertRow(page, "visits", { property_id: prop.id, job_id: job.id, scheduled_date: localDate(40), visit_type: "one_off", status: "scheduled", title: `${tag} visit` });

    // Activity about a DIFFERENT tagged job, to see whether "Job history" is this job's.
    const otherLabel = `${tag} other job activity`;
    const act = await restWrite(page, "POST", "activity_log?select=id", {
      user_id: owner?.user_id ?? null,
      action: "updated",
      entity_type: "job",
      entity_id: other.id,
      entity_label: otherLabel,
    });
    const otherActivityWritten = act.status < 300 && Array.isArray(act.json) && act.json.length > 0;

    // Print is stubbed before the page loads; document_settings is stubbed on the GET.
    await page.addInitScript(() => {
      const w = window as unknown as { __e2ePrinted?: number; print: () => void };
      w.print = () => {
        w.__e2ePrinted = (w.__e2ePrinted ?? 0) + 1;
      };
    });
    const docRoute = /\/rest\/v1\/document_settings\?/;
    await page.route(docRoute, async (route) => {
      const req = route.request();
      if (req.method() !== "GET" || !decodeURIComponent(req.url()).includes("job_contract_disclaimer")) {
        await route.fallback();
        return;
      }
      const response = await route.fetch().catch(() => null);
      if (!response) return;
      const row = { job_contract_disclaimer: `${tag} disclaimer text`, job_show_signature_line: true };
      const wantsObject = (req.headers()["accept"] ?? "").includes("vnd.pgrst.object");
      await route.fulfill({ response, status: 200, contentType: "application/json", body: JSON.stringify(wantsObject ? row : [row]) });
    });

    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);

    // ── Print or Save PDF.
    await openMore(page);
    await page.getByRole("menuitem", { name: "Print or Save PDF" }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __e2ePrinted?: number }).__e2ePrinted ?? 0), { message: "Print or Save PDF did not call window.print" })
      .toBe(1);
    await expect(page.locator("div.hidden.print\\:block"), "the print-only letterhead block is missing").toHaveCount(1);
    await expect(vis(page.getByRole("heading", { name: "Contract / Disclaimer" })).first()).toBeVisible();
    await expect(vis(page.getByText(`${tag} disclaimer text`)).first()).toBeVisible();
    await expect(vis(page.getByRole("heading", { name: "Client Acceptance" })).first()).toBeVisible();
    await expect(vis(page.getByText("Client signature", { exact: true })).first()).toBeVisible();

    // ── Download Job Costs CSV: quote lines, expenses and time.
    await openMore(page);
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 20_000 }),
      page.getByRole("menuitem", { name: "Download Job Costs CSV" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(`job-${job.job_number ?? job.id}-costs.csv`);
    const csv = (await readFile(await download.path(), "utf8")).replace(/\r\n/g, "\n");
    expect(csv.split("\n")[0]).toBe("Section,Item,Detail,Date,Quantity,Unit price,Amount");
    expect(csv, "the quote line is missing from the CSV").toContain(`Line item,${csvCell(`${tag} Filter`)},cartridge swap,,1,120.00,120.00`);
    expect(csv, "the expense is missing from the CSV").toContain(`Expense,${csvCell(expense.title)},Reimbursable,${localDate(0)},,,30.00`);
    expect(csv, "the time entry is missing from the CSV").toMatch(
      new RegExp(`^Time,${escapeRe(csvCell(crew.full_name))},${escapeRe(csvCell(`${tag} shift`))},[^,\\n]*,60 min,,$`, "m"),
    );

    // ── View as Client.
    await openMore(page);
    await page.getByRole("menuitem", { name: "View as Client" }).click();
    const preview = vis(page.getByText("Client Preview — This is how the client will see this document")).first();
    await expect(preview).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(vis(page.getByText("Client Preview — This is how the client will see this document"))).toHaveCount(0);

    // ── The client card.
    await openMenuFrom(page, vis(page.getByRole("button", { name: "Client actions" })).first());
    await page.getByRole("menuitem", { name: "Copy Phone" }).click();
    await expect(toast(page, "Phone number copied")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(cust.phone);
    await openMenuFrom(page, vis(page.getByRole("button", { name: "Client actions" })).first());
    await page.getByRole("menuitem", { name: "Copy Email" }).click();
    await expect(toast(page, "Email address copied")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(cust.email);
    await expect(vis(page.getByRole("link", { name: cust.email!, exact: true })).first()).toHaveAttribute("href", `mailto:${cust.email}`);
    // Desktop renders the number as selectable text; phones get a dial link.
    await expect(vis(page.getByText(cust.phone!, { exact: true })).first()).toBeVisible();
    for (const link of await vis(page.getByRole("link", { name: cust.phone!, exact: true })).all()) {
      const href = (await link.getAttribute("href")) ?? "";
      expect(href, "the client phone link is not a dial link").toMatch(/^(tel:|openphone:\/\/dial\?number=)/);
      expect(decodeURIComponent(href), "the client phone link dials a different number").toContain(cust.phone!);
    }
    await expect(vis(page.getByRole("link", { name: cust.name, exact: true })).first()).toHaveAttribute("href", `/customer/${cust.id}`);
    const propertyLink = vis(page.getByRole("link").filter({ hasText: prop.nickname! })).first();
    await expect(propertyLink).toHaveAttribute("href", `/location/${prop.id}`);
    await propertyLink.click();
    await expect(page).toHaveURL(new RegExp(`/location/${prop.id}`));
    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);
    const quoteLink = fieldValue(page, "From Quote").getByRole("link");
    await expect(quoteLink).toHaveAttribute("href", `/quotes/${quote.id}`);
    await quoteLink.click();
    await expect(page).toHaveURL(new RegExp(`/quotes/${quote.id}`));
    await page.goto(`/jobs/${job.id}`);
    await jobPageReady(page);

    // ── Controls shipped disabled, each with its reason.
    // Radix opens a tooltip on a pointermove over its trigger, and ignores the
    // first one after the pointer left another open tooltip (it is still "in
    // transit" to that one's content). Playwright's hover is a single move, so
    // keep nudging the pointer over the trigger until the tooltip shows.
    const hoverUntilShown = async (target: Locator, tip: Locator) => {
      await target.scrollIntoViewIfNeeded();
      await expect(async () => {
        const box = await target.boundingBox();
        expect(box, "the tooltip trigger has no box").not.toBeNull();
        const x = box!.x + box!.width / 2;
        const y = box!.y + box!.height / 2;
        await page.mouse.move(x - 1, y, { steps: 3 });
        await page.mouse.move(x + 1, y, { steps: 3 });
        await expect(tip).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 15_000 });
    };
    const disabledWithReason = async (control: Locator, reason: string | RegExp) => {
      await expect(control).toBeDisabled();
      await hoverUntilShown(control.locator("xpath=.."), vis(page.getByText(reason)).first());
      await page.mouse.move(0, 0, { steps: 5 });
    };
    await disabledWithReason(
      vis(page.locator("main").getByText("Checklists", { exact: true })).first().locator("xpath=..").getByRole("button", { name: "Edit" }),
      "Checklists are set per visit, not per job.",
    );
    await disabledWithReason(
      vis(page.locator("main").getByText("Arrival window", { exact: true })).first().locator("xpath=..").getByRole("button", { name: "Edit" }),
      "Arrival windows aren't stored yet.",
    );
    await disabledWithReason(vis(page.getByRole("button", { name: "Manage alert" })).first(), "Margin alerts aren't configurable yet.");
    await openMenuFrom(page, vis(page.getByRole("button", { name: "Visit actions" })).first());
    const openInRoute = page.getByRole("menuitem", { name: "Open in route" });
    await expect(openInRoute).toBeDisabled();
    await hoverUntilShown(openInRoute.locator("xpath=ancestor::span[1]"), vis(page.getByText(/A job doesn.t know which route day/)).first());
    await page.keyboard.press("Escape");

    // ── The Reminders tab must not promise reminders nothing sends.
    await vis(page.getByRole("tab", { name: "Reminders" })).first().click();
    await expect(vis(page.getByRole("tabpanel")).filter({ hasText: "When the job is marked closed" }).first()).toBeVisible();
    await expect
      .soft(
        vis(page.getByText(/Reminders are sent automatically/)),
        "the Reminders tab says reminders are sent automatically, but no automation row carries a job_id and nothing sends a job reminder",
      )
      .toHaveCount(0);

    // ── Job history: this job's activity, and only this job's.
    const renamed = `${job.title} history`;
    await vis(page.getByRole("button", { name: "Edit job title" })).first().click();
    const titleInput = vis(page.getByRole("textbox", { name: "Job title" })).first();
    await titleInput.fill(renamed);
    await titleInput.press("Enter");
    await pollUntil(() => readJob(page, job.id), (r) => r?.title === renamed, 20_000);
    await expectActivity(page, job.id, "updated", renamed);
    await vis(page.getByRole("button", { name: "Job history" })).first().click();
    const sheet = vis(page.getByRole("dialog")).last();
    await expect(sheet.getByText(renamed, { exact: true }).first(), "Job history does not list this job's own rename").toBeVisible({ timeout: 30_000 });
    if (otherActivityWritten) {
      await expect
        .soft(
          sheet.getByText(otherLabel, { exact: true }),
          "Job history lists activity for a different job — ActivityFeedSheet takes no entity filter and shows the whole company's feed",
        )
        .toHaveCount(0);
    } else {
      testInfo.annotations.push({ type: "note", description: `could not seed another job's activity row (${act.status}); the history filter was not checked` });
    }
  });
});
