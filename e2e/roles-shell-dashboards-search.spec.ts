import { readFileSync } from "node:fs";
import type { Locator, Page, Route } from "@playwright/test";
import { test, expect } from "./fixtures/auth";
import { projectUrl, restSelect, restWrite } from "./fixtures/api";
import { settle } from "./fixtures/network";

/**
 * Roles, the app shell, the tenant-wide dashboards, global search and exports.
 *
 * Cluster "roles-shell-dashboards-search". Everything here is cross-cutting:
 * who the browser THINKS you are (role resolution, permission keys), what the
 * shell offers you because of it (sidebar, top-bar "+", phone tab bar and FAB,
 * the plan gate), and the screens that read the whole tenant at once (Home's
 * workflow pipeline, revenue and open items, global Search, Reports CSVs, the
 * print and download paths inside the iOS shell).
 *
 * ── HOW ROLES ARE FAKED, AND WHY THE DATABASE IS NEVER ASKED TO BELIEVE IT ──
 *
 * There is no office or read_only e2e account. Those seats are produced by
 * routing the browser's GET of the `user_roles` view (and `user_permissions`,
 * and `companies`) on the technician's page. That changes only what the UI
 * shows. RLS reads app_metadata.role out of the JWT, which still says `tech`,
 * so every database assertion below is made against the REAL signed-in role,
 * never against the stubbed one. A stubbed role also writes
 * localStorage["fbp_role_<uid>"]; the tech fixture opens a fresh context per
 * test and closes it afterwards, and each stubbing test clears the key before
 * it ends, so no later test inherits a raised role.
 *
 * ── WHAT IS SHARED, AND WHAT IS NOT ASSERTED ──────────────────────────────
 *
 * The tenant ("My Pool Company") is written to by other specs at the same
 * time. Nothing here compares a before/after tenant-wide count. The pipeline is
 * proven with invariants over rows this file created (an overdue work order, a
 * 900,000,000-cent sentinel job), and the UI is compared with the RPC response
 * captured on the SAME page load. Every row carries a tag
 * `E2E-RS-<project>-<run><n>` on its customer, every seed hangs off that
 * customer, and afterEach deletes everything by customer id even when the test
 * failed. A stale sweep removes anything an aborted run left behind.
 *
 * ── NO REAL OUTBOUND SIDE EFFECTS ─────────────────────────────────────────
 *
 * create-subscription-checkout is routed and its body asserted; the Stripe
 * checkout host it returns is routed too. Every page that opens a detail
 * screen goes through `guardSideEffects`, which fulfils the messaging
 * functions and every Stripe-creating manage-invoices / client-portal action,
 * and each such test asserts that viewing a record called none of them.
 *
 * ── KNOWN BUGS ────────────────────────────────────────────────────────────
 *
 * Every test asserts the CORRECT behaviour. A test marked `test.fail(...)`
 * fails today because of a known bug listed in
 * docs/e2e-known-bugs-2026-09-16.md, named by claim id in the marker. When the
 * bug is fixed, Playwright reports "expected to fail, but passed": take the
 * marker off then.
 *
 * ── DELIBERATELY NOT TESTED ───────────────────────────────────────────────
 *
 *   - The JWT-staleness half of rp-role-resolution (a demoted user keeps
 *     database rights until the token refreshes). Proving it means changing a
 *     shared account's company_role mid-run.
 *   - Whether a granted jobs.create should offer New Job to a technician or an
 *     office seat. Job creation is admin/manager-only everywhere in the app,
 *     and what the Manage Team create toggles should mean is an owner's call.
 *   - Whether Home refetches the pipeline right after the user's own
 *     conversion. Home's queries are deliberately cached for two minutes.
 *   - A Print entry on the phone work-order sheet (printing is desktop-first,
 *     and in the iOS app it would be one more window.print() that does nothing).
 *   - The wording of statuses in the Reports CSVs (they export stored values)
 *     and whether the Invoices CSV carries an invoice number column.
 */

/* ── Plumbing ─────────────────────────────────────────────────────────────── */

// Most tests sign in two roles and load Home, which reads a 1,500-customer
// tenant. The config's 45s covers neither; the heaviest tests raise it further.
test.describe.configure({ timeout: 120_000 });

/** Only what is on screen: desktop and phone trees are often both mounted. */
const vis = (locator: Locator): Locator => locator.filter({ visible: true });

/** Pixel 7 is 412px wide; Tailwind's `md` is 768. */
function isPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 768;
}

const isoDay = (offsetDays: number): string =>
  new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

/** Headers for responses this file synthesises (the API is cross-origin). */
const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
  "access-control-expose-headers": "content-range",
};

const USER_ROLES = /\/rest\/v1\/user_roles(\?|$)/;
const USER_PERMISSIONS = /\/rest\/v1\/user_permissions(\?|$)/;
const COMPANIES = /\/rest\/v1\/companies(\?|$)/;
const PIPELINE_RPC = /\/rest\/v1\/rpc\/workflow_pipeline_summary(\?|$)/;
const MANAGE_INVOICES = /\/functions\/v1\/manage-invoices(\?|$)/;
const CHECKOUT_FN = /\/functions\/v1\/create-subscription-checkout(\?|$)/;
const STUB_CHECKOUT_URL = "https://checkout.stripe.com/c/pay/cs_test_e2e_rs_stub";

/** Radix toasts and sonner toasts, whichever the screen uses. */
const toasts = (page: Page): Locator => page.locator("li[data-sonner-toast], li[role='status']");

function actionOf(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const action = (body as { action?: unknown }).action;
  return typeof action === "string" ? action : null;
}

function parseJson(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The signed-in user's id, read from the session the app itself stored. */
async function sessionUserId(page: Page): Promise<string> {
  const id = await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !/^sb-.+-auth-token$/.test(k)) continue;
      try {
        const v = JSON.parse(localStorage.getItem(k) ?? "");
        const user = v?.user ?? v?.currentSession?.user;
        if (user && typeof user.id === "string") return user.id as string;
      } catch {
        // Not the session blob; keep looking.
      }
    }
    return null;
  });
  if (!id) throw new Error("No Supabase session in localStorage: is the fixture signed in?");
  return id;
}

/* ── Seeding and cleanup ──────────────────────────────────────────────────── */

const TAG_PREFIX = "E2E-RS-";
const RUN = Date.now().toString(36);
let seq = 0;

/**
 * E2E-RS-<project>-<run>-<nnn>: unique per test, per project, per run. The
 * counter is zero-padded so no tag is a prefix of another (Search matches on
 * substrings, and "-1" would otherwise find "-12").
 */
function newTag(): string {
  seq += 1;
  return `${TAG_PREFIX}${test.info().project.name}-${RUN}-${String(seq).padStart(3, "0")}`;
}

/**
 * Paths to DELETE after the current test, drained newest-first.
 *
 * Kept with the page that registered them rather than re-requesting a fixture
 * in afterEach: asking for `signedIn` there would log the owner in again for
 * every test that never seeded anything, and Supabase rate-limits logins.
 */
let cleanupPage: Page | null = null;
let cleanupPaths: string[] = [];
function disposeAfter(page: Page, path: string): void {
  cleanupPage = page;
  cleanupPaths.push(path);
}

/**
 * Children before the customer: every inbound FK to customers is RESTRICT.
 * Deleted in reverse, so properties go after the records that point at them.
 */
const CUSTOMER_CHILDREN = ["properties", "work_orders", "quotes", "jobs", "invoices"] as const;

async function deleteAll(page: Page, paths: string[]): Promise<string[]> {
  const stuck: string[] = [];
  for (const path of paths) {
    const res = await restWrite(page, "DELETE", path).catch((e: unknown) => ({
      status: 599,
      json: null,
      text: String(e),
    }));
    if (res.status >= 300) stuck.push(`${path} -> ${res.status} ${res.text.slice(0, 160)}`);
  }
  return stuck;
}

test.afterEach(async () => {
  const page = cleanupPage;
  const paths = [...cleanupPaths].reverse();
  cleanupPage = null;
  cleanupPaths = [];
  if (!page || paths.length === 0) return;
  // The page may have wandered off the app origin (a routed checkout host);
  // the session lives in the app origin's localStorage.
  const onApp = await page
    .evaluate(() => Object.keys(localStorage).some((k) => /^sb-.+-auth-token$/.test(k)))
    .catch(() => false);
  if (!onApp) await page.goto("/home").catch(() => undefined);
  const stuck = await deleteAll(page, paths);
  if (stuck.length > 0) {
    console.error(`E2E-RS rows left behind (the next run's stale sweep retries):\n${stuck.join("\n")}`);
  }
  expect(stuck, `cleanup failed:\n${stuck.join("\n")}`).toEqual([]);
});

let swept = false;
/** Remove customers (and their children) an aborted run of this file left behind. */
async function sweepStale(owner: Page): Promise<void> {
  if (swept) return;
  swept = true;
  const cutoff = new Date(Date.now() - 3 * 3_600_000).toISOString();
  const stale = (await restSelect(
    owner,
    `customers?select=id&first_name=like.${TAG_PREFIX}*&created_at=lt.${cutoff}`,
  )) as Array<{ id: string }>;
  for (const s of stale) {
    const stuck = await deleteAll(owner, [
      ...[...CUSTOMER_CHILDREN].reverse().map((t) => `${t}?customer_id=eq.${s.id}`),
      `customers?id=eq.${s.id}`,
    ]);
    if (stuck.length > 0) console.error(`stale sweep of ${s.id}:\n${stuck.join("\n")}`);
  }
}

interface CustomerRow {
  id: string;
  name: string;
}
interface WorkOrderRow {
  id: string;
  title: string;
  status: string;
  scheduled_date: string | null;
  assigned_to: string | null;
}
interface JobRow {
  id: string;
  title: string;
  status: string;
  deleted_at: string | null;
}
interface QuoteRow {
  id: string;
  subject: string;
  status: string;
  amount_total: number;
}
interface InvoiceRow {
  id: string;
  invoice_number: number | null;
  status: string;
  amount_due: number;
}

/**
 * The root of every seed. Registered for deletion FIRST so it goes LAST, and
 * its children are purged by customer id, which also catches rows the APP
 * created during the test (a job made by Convert to Job) that no seed knows.
 */
async function seedCustomer(owner: Page, tag: string): Promise<CustomerRow> {
  await sweepStale(owner);
  // sync_customer_display_name rewrites `name` from first/last, so the tag
  // leads first_name or the sweep above could never find the row again.
  const res = await restWrite(owner, "POST", "customers?select=id,name", {
    first_name: tag,
    last_name: "Shell",
    name: `${tag} Shell`,
    email: `${tag.toLowerCase()}@example.test`,
    status: "active",
  });
  expect(res.status, `could not seed a customer: ${res.status} ${res.text.slice(0, 300)}`).toBe(201);
  const row = (res.json as CustomerRow[])[0];
  disposeAfter(owner, `customers?id=eq.${row.id}`);
  for (const table of CUSTOMER_CHILDREN) disposeAfter(owner, `${table}?customer_id=eq.${row.id}`);
  return row;
}

async function seedRow<T extends { id: string }>(
  owner: Page,
  table: string,
  select: string,
  row: Record<string, unknown>,
): Promise<T> {
  const res = await restWrite(owner, "POST", `${table}?select=${select}`, row);
  expect(res.status, `could not seed ${table}: ${res.status} ${res.text.slice(0, 300)}`).toBe(201);
  const created = (res.json as T[])[0];
  expect(created?.id, `${table} seed returned no row`).toBeTruthy();
  return created;
}

const WO_COLS = "id,title,status,scheduled_date,assigned_to";
const JOB_COLS = "id,title,status,deleted_at";
const QUOTE_COLS = "id,subject,status,amount_total";
const INVOICE_COLS = "id,invoice_number,status,amount_due";

/* ── Side-effect guard ────────────────────────────────────────────────────── */

/** Functions that send a message or open a Stripe object whatever the body. */
const OUTBOUND_FUNCTIONS = [
  "send-quote-email",
  "send-document-sms",
  "send-transactional-email",
  "send-payment-receipt",
  "collect-deposit",
  "create-subscription-checkout",
  "billing-portal",
] as const;

/** Actions on shared functions that reach Stripe; everything else passes through. */
const STRIPE_ACTIONS: Record<string, ReadonlySet<string>> = {
  "manage-invoices": new Set(["collect_payment", "auto_charge", "refund_charge", "get_charge_detail"]),
  "client-portal": new Set([
    "create_payment_intent",
    "confirm_payment",
    "wallet",
    "create_setup_intent",
    "delete_payment_method",
  ]),
};

interface FunctionCall {
  fn: string;
  action: string | null;
  body: unknown;
}

function stubBodyFor(action: string | null): Record<string, unknown> {
  switch (action) {
    case "get_charge_detail":
      return {
        charge: { id: "ch_e2e_rs_stub", amount: 0, amount_refunded: 0, refunded: false, status: "succeeded" },
      };
    case "create_payment_intent":
    case "create_setup_intent":
      return { client_secret: "seti_e2e_rs_stub_secret_stub", id: "pi_e2e_rs_stub" };
    default:
      return { success: true, url: STUB_CHECKOUT_URL };
  }
}

/**
 * Fulfil every outbound call this page could make while a record is merely
 * VIEWED, and record it. Tests assert the list is empty: opening a work order,
 * job, quote or invoice must not send or charge anything.
 */
async function guardSideEffects(page: Page): Promise<FunctionCall[]> {
  const calls: FunctionCall[] = [];
  const bodyOf = (route: Route): unknown => parseJson(route.request().postData());
  for (const fn of OUTBOUND_FUNCTIONS) {
    await page.route(new RegExp(`/functions/v1/${fn}(\\?|$)`), async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      const body = bodyOf(route);
      calls.push({ fn, action: actionOf(body), body });
      await route.fulfill({ status: 200, headers: CORS, json: stubBodyFor(actionOf(body)) });
    });
  }
  for (const [fn, actions] of Object.entries(STRIPE_ACTIONS)) {
    await page.route(new RegExp(`/functions/v1/${fn}(\\?|$)`), async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = bodyOf(route);
      const action = actionOf(body);
      if (!action || !actions.has(action)) return route.fallback();
      calls.push({ fn, action, body });
      await route.fulfill({ status: 200, headers: CORS, json: stubBodyFor(action) });
    });
  }
  return calls;
}

/* ── Role and permission stubs (browser only) ─────────────────────────────── */

const roleKey = (uid: string) => `fbp_role_${uid}`;

/** What the browser is told the user_roles view says. 500 = the read fails. */
async function stubRole(page: Page, role: "office" | "reporter" | 500): Promise<void> {
  await page.unroute(USER_ROLES).catch(() => undefined);
  await page.route(USER_ROLES, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    if (route.request().method() !== "GET") return route.fallback();
    if (role === 500) {
      await route.fulfill({
        status: 500,
        headers: CORS,
        json: { code: "XX000", message: "e2e: user_roles is unavailable", details: null, hint: null },
      });
      return;
    }
    await route.fulfill({ status: 200, headers: CORS, json: [{ role }] });
  });
}

/**
 * Load a path with the stubbed role already in the role cache, so the first
 * render is not the real role flickering into the stubbed one, and wait until
 * the (stubbed) verification read has answered.
 */
async function loadWithRole(page: Page, uid: string, role: string, path: string): Promise<void> {
  await page.evaluate(
    ([k, v]) => {
      try {
        localStorage.setItem(k, v);
      } catch {
        // Storage blocked: the stubbed read still decides the role.
      }
    },
    [roleKey(uid), role],
  );
  const verified = page.waitForResponse((r) => USER_ROLES.test(r.url()), { timeout: 20_000 }).catch(() => null);
  await page.goto(path);
  await verified;
}

async function clearRoleCache(page: Page, uid: string): Promise<void> {
  await page.evaluate((k) => localStorage.removeItem(k), roleKey(uid)).catch(() => undefined);
}

async function roleCache(page: Page, uid: string): Promise<string | null> {
  return page.evaluate((k) => localStorage.getItem(k), roleKey(uid));
}

async function stubPermissions(page: Page, grantedKeys: string[]): Promise<void> {
  await page.route(USER_PERMISSIONS, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({
      status: 200,
      headers: CORS,
      json: grantedKeys.map((permission_key) => ({ permission_key, granted: true })),
    });
  });
}

/** Jobs.tsx's own list read answers empty, so the phone empty state renders. */
async function stubEmptyJobsList(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/jobs\?/, async (route) => {
    const req = route.request();
    const url = decodeURIComponent(req.url());
    if (req.method() !== "GET" || !url.includes("select=*,customers(name),locations(name,address)")) {
      return route.fallback();
    }
    await route.fulfill({ status: 200, headers: { ...CORS, "content-range": "*/0" }, json: [] });
  });
}

/** The desktop top bar's "+" menu labels, or [] when no "+" is rendered. */
async function createMenuOffers(page: Page): Promise<string[]> {
  await expect(page.getByPlaceholder("Find a client or pool…")).toBeVisible({ timeout: 20_000 });
  const plus = page.getByRole("button", { name: "Create", exact: true });
  if ((await plus.count()) === 0) return [];
  await plus.click();
  const items = page.getByRole("menuitem");
  await expect(items.first()).toBeVisible();
  const labels = (await items.allInnerTexts()).map((t) => t.trim()).filter(Boolean);
  await page.keyboard.press("Escape");
  return labels;
}

/** Waits for the job page to be past its textless loading spinner. */
async function jobPageReady(page: Page): Promise<void> {
  await expect(vis(page.getByText("Job Stage", { exact: true })).first()).toBeVisible({ timeout: 25_000 });
}

/**
 * Waits for a work order page to have loaded ITS record. The work order's title
 * only renders in MobileHeader's subtitle (md:hidden), so on desktop the
 * record-specific text on screen is the customer card.
 */
async function workOrderPageReady(page: Page, customerName: string): Promise<void> {
  await expect(vis(page.locator("main").getByText(customerName, { exact: true })).first()).toBeVisible({
    timeout: 25_000,
  });
  await expect(vis(page.getByRole("heading", { name: "Work Order Notes" })).first()).toBeVisible();
}

/* ── Workflow pipeline contract ───────────────────────────────────────────── */

interface PipelineSummary {
  work_orders: { new: number; triaged: number; overdue: number };
  quotes: {
    approved_count: number;
    approved_cents: number;
    draft_count: number;
    draft_cents: number;
    awaiting_count: number;
    awaiting_cents: number;
  };
  jobs: {
    requires_invoicing_count: number;
    requires_invoicing_cents: number;
    active_count: number;
    active_cents: number;
    unscheduled_count: number;
    unscheduled_cents: number;
  };
  invoices: {
    awaiting_count: number;
    awaiting_cents: number;
    draft_count: number;
    draft_cents: number;
    past_due_count: number;
    past_due_cents: number;
  };
}

/** One job worth $9,000,000.00: no real tenant total gets near it. */
const SENTINEL_CENTS = 900_000_000;

/**
 * WorkflowPipeline.tsx's formatCents, restated rather than imported so a
 * formatting regression in the component cannot make this agree with it.
 */
function pipelineCents(cents: number): string {
  const abbreviate = (abs: number, unit: number, suffix: string): string => {
    const tenths = Math.round(abs / (unit / 10));
    if (tenths >= 1000) return `${Math.round(abs / unit)}${suffix}`;
    const whole = Math.floor(tenths / 10);
    const frac = tenths % 10;
    return frac === 0 ? `${whole}${suffix}` : `${whole}.${frac}${suffix}`;
  };
  const rounded = Math.trunc(cents);
  const abs = Math.abs(rounded);
  const sign = rounded < 0 ? "-" : "";
  if (abs >= 100_000_000_000) return `${sign}$${abbreviate(abs, 100_000_000_000, "B")}`;
  if (abs >= 100_000_000) return `${sign}$${abbreviate(abs, 100_000_000, "M")}`;
  if (abs >= 1_000_000) return `${sign}$${abbreviate(abs, 100_000, "k")}`;
  const dollars = Math.floor(abs / 100);
  const remainder = abs % 100;
  const whole = dollars.toLocaleString("en-US");
  return `${sign}$${remainder === 0 ? whole : `${whole}.${String(remainder).padStart(2, "0")}`}`;
}

/** Every figure the pipeline renders, as the accessible name its link carries. */
function pipelineLinks(s: PipelineSummary): Array<{ name: string; to: string }> {
  const n = (v: number) => v.toLocaleString("en-US");
  const money = (c: number) => `, ${pipelineCents(c)}`;
  const { work_orders: w, quotes: q, jobs: j, invoices: i } = s;
  return [
    { name: `New: ${n(w.new)} Work Orders`, to: "/requests" },
    { name: `Triaged: ${n(w.triaged)} Work Orders`, to: "/requests" },
    { name: `Overdue: ${n(w.overdue)} Work Orders`, to: "/requests" },
    { name: `Approved: ${n(q.approved_count)} Quotes${money(q.approved_cents)}`, to: "/quotes" },
    { name: `Draft: ${n(q.draft_count)} Quotes${money(q.draft_cents)}`, to: "/quotes" },
    { name: `Awaiting response: ${n(q.awaiting_count)} Quotes${money(q.awaiting_cents)}`, to: "/quotes" },
    {
      name: `Requires invoicing: ${n(j.requires_invoicing_count)} Jobs${money(j.requires_invoicing_cents)}`,
      to: "/jobs",
    },
    { name: `Active: ${n(j.active_count)} Jobs${money(j.active_cents)}`, to: "/jobs" },
    { name: `Unscheduled: ${n(j.unscheduled_count)} Jobs${money(j.unscheduled_cents)}`, to: "/jobs" },
    { name: `Awaiting payment: ${n(i.awaiting_count)} Invoices${money(i.awaiting_cents)}`, to: "/invoices" },
    { name: `Draft: ${n(i.draft_count)} Invoices${money(i.draft_cents)}`, to: "/invoices" },
    { name: `Past due: ${n(i.past_due_count)} Invoices${money(i.past_due_cents)}`, to: "/invoices" },
  ];
}

const workflowRegion = (page: Page): Locator => page.getByRole("region", { name: "Workflow" });
const revenueRegion = (page: Page): Locator => page.getByRole("region", { name: "Revenue" });

/* ── CSV ──────────────────────────────────────────────────────────────────── */

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Reports > Export > <report> > Export CSV, parsed from the real download. */
async function exportReport(page: Page, label: string): Promise<{ filename: string; rows: string[][] }> {
  await vis(page.getByRole("button", { name: "Export", exact: true })).first().click();
  const dialog = page.getByRole("dialog", { name: /Export Report/ });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: label, exact: true }).click();
  const pending = page.waitForEvent("download", { timeout: 30_000 });
  await dialog.getByRole("button", { name: /Export CSV/ }).click();
  const download = await pending;
  const text = readFileSync(await download.path(), "utf8");
  await expect(dialog).toBeHidden();
  return { filename: download.suggestedFilename(), rows: parseCsv(text) };
}

/** A spreadsheet treats a cell starting with one of these as a formula. */
const FORMULA_LEAD = /^[=+\-@]/;

/* ── iOS shell emulation ──────────────────────────────────────────────────── */

interface SpyState {
  anchorClicks: Array<{ href: string; download: string }>;
  shares: number;
  shareData: string[];
  prints: number;
  opens: string[];
}

/**
 * Capacitor reads window.CapacitorCustomPlatform before anything else, so
 * `{ name: "ios" }` makes every isNative() branch take its iOS side while
 * plugins use their web implementations (whose Share calls navigator.share).
 * The spies record which save/print path the app actually takes. This proves
 * the CODE PATH, not that WKWebView refuses a download; see ios-shell.spec.ts.
 */
async function emulateIosShell(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.CapacitorCustomPlatform = { name: "ios", plugins: {} };
    const spy = { anchorClicks: [], shares: 0, shareData: [], prints: 0, opens: [] } as {
      anchorClicks: Array<{ href: string; download: string }>;
      shares: number;
      shareData: string[];
      prints: number;
      opens: string[];
    };
    w.__e2eSpy = spy;
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
      spy.anchorClicks.push({ href: this.href, download: this.download });
      return originalClick.call(this);
    };
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data?: ShareData) => {
        spy.shares += 1;
        spy.shareData.push(JSON.stringify({ title: data?.title, url: data?.url, files: data?.files?.length ?? 0 }));
      },
    });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    window.print = () => {
      spy.prints += 1;
    };
    // A native shell hands a _blank window.open to the system browser, so the
    // page gets no window back. Returning null is that, as the page sees it.
    window.open = ((url?: string | URL) => {
      spy.opens.push(String(url ?? ""));
      return null;
    }) as typeof window.open;
  });
}

async function readSpy(page: Page): Promise<SpyState> {
  return page.evaluate(() => (window as unknown as { __e2eSpy: SpyState }).__e2eSpy);
}

async function expectIosPlatform(page: Page): Promise<void> {
  const platform = await page.evaluate(() => {
    const cap = (window as unknown as { Capacitor?: { getPlatform(): string; isNativePlatform(): boolean } })
      .Capacitor;
    return { platform: cap?.getPlatform(), native: cap?.isNativePlatform() };
  });
  expect(platform, "Capacitor did not take the iOS platform, so nothing here exercises the iOS path").toEqual({
    platform: "ios",
    native: true,
  });
}

/* ══════════════════════════════════════════════════════════════════════════
 * 1. Role resolution in the browser (rp-role-resolution, rp-sidebar-nav-by-role,
 *    rp-desktop-create-menu)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("role resolution in the browser", () => {
  test.skip(({ isMobile }) => isMobile, "The sidebar and the top-bar '+' are desktop-only (hidden md:flex)");

  test("an office seat gets the shared lists but no back-office or technician-only links, reaches Profile from the account menu, and '+' offers Client and Work order", async ({
    signedInAsTech: tech,
  }) => {
    const uid = await sessionUserId(tech);
    const rail = tech.locator("aside");
    try {
      // Control: the REAL agent role renders the agent-only links, so their
      // absence below is the role gate and not a sidebar that never rendered.
      await tech.goto("/home");
      await expect(rail.getByRole("link", { name: "My Routes", exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(rail.getByRole("link", { name: "Profile", exact: true })).toBeVisible();

      await stubRole(tech, "office");
      await loadWithRole(tech, uid, "office", "/home");
      await expect(rail.getByRole("link", { name: "Work Orders", exact: true })).toBeVisible({ timeout: 20_000 });
      expect(await roleCache(tech, uid), "the stubbed office role did not reach the app").toBe("office");

      // Consistent with Quotes.tsx / Invoices.tsx / Payments.tsx, which send office to /home.
      for (const item of ["Quotes", "Invoices", "Payments"]) {
        await expect(rail.getByRole("link", { name: item, exact: true }), `office is offered ${item}`).toHaveCount(0);
      }
      // Office staff are not field techs: like the owner and the dispatcher,
      // they get no My Routes or Profile in the rail...
      for (const item of ["My Routes", "Profile"]) {
        await expect(rail.getByRole("link", { name: item, exact: true }), `office is offered ${item} in the rail`).toHaveCount(0);
      }
      // ...and reach Profile from the top bar's account menu, as every desktop role does.
      await tech.getByRole("button", { name: "Account menu" }).click();
      await expect(tech.getByRole("menuitem", { name: "Profile" }), "office cannot reach Profile").toBeVisible();
      await tech.keyboard.press("Escape");
      await expect(tech.getByRole("menu")).toHaveCount(0);

      expect(await createMenuOffers(tech), "the office '+' menu").toEqual(["Client", "Work order"]);
    } finally {
      await clearRoleCache(tech, uid);
    }
  });

  test("a read-only seat is not offered creates the database refuses", async ({ signedInAsTech: tech }) => {
    const uid = await sessionUserId(tech);
    try {
      await stubRole(tech, "reporter");
      await loadWithRole(tech, uid, "reporter", "/home");
      await expect(tech.locator("aside").getByRole("link", { name: "Work Orders", exact: true })).toBeVisible({
        timeout: 20_000,
      });
      expect(await roleCache(tech, uid)).toBe("reporter");
      // The default read_only fence refuses every insert
      // (20260827120000_role_fence_in_the_database.sql), so offering a create
      // form is offering a guaranteed error.
      expect(
        await createMenuOffers(tech),
        "read_only is offered Client and Work order: create-actions.ts casts reporter to agent",
      ).toEqual([]);
    } finally {
      await clearRoleCache(tech, uid);
    }
  });

  test("with user_roles failing, a cached 'admin' opens the back office in the UI, and the database still refuses the technician", async ({
    signedIn: owner,
    signedInAsTech: tech,
  }) => {
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    const uid = await sessionUserId(tech);
    // Resolve the REST connection before any route is in place.
    await projectUrl(tech);
    try {
      await stubRole(tech, 500);
      await tech.addInitScript((k: string) => {
        try {
          localStorage.setItem(k, "admin");
        } catch {
          // Storage blocked: the test below then fails on the missing nav.
        }
      }, roleKey(uid));
      const failed = tech.waitForResponse((r) => USER_ROLES.test(r.url()), { timeout: 20_000 });
      await tech.goto("/home");
      expect((await failed).status(), "the user_roles read was not failed").toBe(500);

      // useAuth.fetchRole falls back to the cached role on a read error, and
      // useServerVerifiedPrivilege documents the same fail-open: "every data
      // read stays under RLS regardless". So the UI elevating is the designed
      // behaviour; the assertion that matters is the database refusal below.
      const rail = tech.locator("aside");
      await expect(rail.getByRole("link", { name: "Quotes", exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(rail.getByRole("link", { name: "Invoices", exact: true })).toBeVisible();

      await tech.goto("/quotes");
      await settle(tech);
      await expect(tech).toHaveURL(/\/quotes$/);
      await expect(vis(tech.getByRole("heading", { name: "Quotes", exact: true })).first()).toBeVisible({
        timeout: 20_000,
      });

      // The JWT still says tech. quotes INSERT is owner+dispatcher+office only.
      const insert = await restWrite(tech, "POST", "quotes?select=id", {
        customer_id: customer.id,
        subject: `${tag} tech insert must be refused`,
        status: "draft",
        amount_total: 100,
      });
      expect(
        insert.status,
        `a technician holding a cached 'admin' role inserted a quote: ${insert.text.slice(0, 200)}`,
      ).toBeGreaterThanOrEqual(400);
      expect(insert.text).toMatch(/row-level security|42501|permission denied/i);
      const leaked = (await restSelect(owner, `quotes?select=id&customer_id=eq.${customer.id}`)) as unknown[];
      expect(leaked, "the refused quote exists anyway").toEqual([]);
    } finally {
      await clearRoleCache(tech, uid);
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 2. Read-only (reporter) write controls (rp-reporter-role-write-controls,
 *    roles-office-reporter-permission)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("read-only seat", () => {
  test.skip(
    ({ isMobile }) => isMobile,
    "Drives the desktop New Work Order header and the desktop job header; the phone renders the same flags",
  );

  test("is not offered writes the database refuses, and a refused status change is not reported as saved", async ({
    signedIn: owner,
    signedInAsTech: tech,
  }) => {
    test.setTimeout(150_000);
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    const wo = await seedRow<WorkOrderRow>(owner, "work_orders", WO_COLS, {
      customer_id: customer.id,
      title: `${tag} reporter work order`,
      work_order_type: "quote",
      status: "new",
    });
    const job = await seedRow<JobRow>(owner, "jobs", JOB_COLS, {
      customer_id: customer.id,
      title: `${tag} reporter job`,
      status: "scheduled",
      scheduled_date: isoDay(7),
    });
    const uid = await sessionUserId(tech);
    const outbound = await guardSideEffects(tech);

    // Only PATCHes are intercepted; the page's reads go to the real database.
    // 200 [] is exactly what RLS gives read_only: a zero-row success.
    const patches: Array<{ url: string; body: unknown }> = [];
    await tech.route(/\/rest\/v1\/work_orders\?/, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      patches.push({ url: decodeURIComponent(route.request().url()), body: parseJson(route.request().postData()) });
      await route.fulfill({ status: 200, headers: CORS, json: [] });
    });

    try {
      await stubRole(tech, "reporter");
      await loadWithRole(tech, uid, "reporter", "/requests");
      await expect(vis(tech.getByRole("heading", { name: "Work Orders", exact: true })).first()).toBeVisible({
        timeout: 20_000,
      });
      expect(await roleCache(tech, uid)).toBe("reporter");
      await expect
        .soft(tech.getByRole("button", { name: "New Work Order" }), "a read-only seat is offered New Work Order (Requests.tsx:294)")
        .toHaveCount(0);

      // ── The job: every write control a reporter is shown fails at RLS.
      await tech.goto(`/jobs/${job.id}`);
      await jobPageReady(tech);
      await expect(vis(tech.getByRole("heading", { name: "Labor" })).first()).toBeVisible({ timeout: 20_000 });
      await settle(tech);
      await expect
        .soft(vis(tech.getByRole("button", { name: /Clock In/ })), "a read-only seat is offered Clock In (JobDetail canClock has no role term)")
        .toHaveCount(0);
      await expect
        .soft(vis(tech.getByRole("button", { name: "Upload", exact: true })), "a read-only seat is offered photo Upload")
        .toHaveCount(0);
      await expect
        .soft(vis(tech.getByRole("button", { name: "Add note" })), "a read-only seat is offered Add note")
        .toHaveCount(0);
      await expect
        .soft(vis(tech.getByRole("button", { name: "Schedule Visit" })), "a read-only seat is offered Schedule Visit")
        .toHaveCount(0);

      // ── JobCreate: jobs INSERT refuses read_only, so no form should open.
      await tech.goto("/jobs/new");
      const titleBox = vis(tech.getByPlaceholder("Title", { exact: true }));
      await expect
        .poll(async () => !tech.url().includes("/jobs/new") || (await titleBox.count()) > 0, { timeout: 20_000 })
        .toBe(true);
      await expect.soft(titleBox, "a read-only seat gets the whole JobCreate form").toHaveCount(0);

      // ── New Work Order by URL: work_orders INSERT refuses read_only too.
      await tech.goto("/requests/new");
      await expect
        .soft(tech, "a read-only seat was left on the New Work Order form")
        .toHaveURL(/\/requests$/, { timeout: 20_000 });
      await expect
        .soft(vis(tech.getByText("Service Date")), "a read-only seat gets the New Work Order form")
        .toHaveCount(0);

      // ── The work order's status select, driven to a refused write.
      await tech.goto(`/requests/${wo.id}`);
      await workOrderPageReady(tech, customer.name);
      await settle(tech);
      await expect
        .soft(vis(tech.getByRole("button", { name: "Upload", exact: true })), "a read-only seat is offered work order photo Upload")
        .toHaveCount(0);
      await expect
        .soft(tech.getByPlaceholder("Add notes about this work order..."), "a read-only seat is offered the work order note box")
        .toHaveCount(0);
      const statusSelect = vis(tech.getByRole("combobox").filter({ hasText: /^New$/ }));
      await expect.soft(statusSelect, "a read-only seat is offered the work order status select").toHaveCount(0);
      // With the select gone this branch no longer runs for a read-only seat.
      // That a zero-row status update is reported as refused is asserted in
      // work-orders.spec.ts ('a status change the database refuses is reported
      // as refused, not as saved') and in RequestDetail.writes.test.tsx.
      if ((await statusSelect.count()) > 0) {
        await statusSelect.first().click();
        await tech.getByRole("option", { name: "Closed", exact: true }).click();
        await expect.poll(() => patches.length, { timeout: 10_000 }).toBe(1);
        expect(patches[0].url, "the status write targeted another row").toContain(`id=eq.${wo.id}`);
        expect(patches[0].body).toEqual({ status: "closed" });

        const toast = toasts(tech).first();
        await expect(toast).toBeVisible({ timeout: 10_000 });
        // Read the text once: a retrying not.toContainText outlives the toast's
        // auto-dismiss and reports "element not found" instead of the words.
        // Soft, so the database check below still runs.
        const toastText = await toast.innerText().catch(() => "");
        expect
          .soft(
            toastText,
            "a zero-row status update was reported as saved: RequestDetail.updateStatus checks only `error`",
          )
          .not.toContain("Status updated");
      }

      const [row] = (await restSelect(owner, `work_orders?id=eq.${wo.id}&select=status`)) as Array<{ status: string }>;
      expect(row.status, "the intercepted status write reached the database").toBe("new");
      expect(outbound, "viewing a work order and a job called an outbound function").toEqual([]);
    } finally {
      await clearRoleCache(tech, uid);
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 3. Permission keys (rp-permission-keys-not-enforced,
 *    roles-office-reporter-permission)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("permission keys", () => {
  test("an office seat sees a job's status as a read-only pill, where an editor gets the select", async ({
    signedIn: owner,
    signedInAsTech: tech,
  }) => {
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    const job = await seedRow<JobRow>(owner, "jobs", JOB_COLS, {
      customer_id: customer.id,
      title: `${tag} office pill job`,
      status: "scheduled",
      scheduled_date: isoDay(7),
    });
    const ownerOutbound = await guardSideEffects(owner);
    const techOutbound = await guardSideEffects(tech);

    // Control: an editor gets the "Job status" select on this very job, so the
    // pill below is the role gate and not a control that never renders.
    await owner.goto(`/jobs/${job.id}`);
    await jobPageReady(owner);
    await expect(vis(owner.getByRole("combobox", { name: "Job status" })).first()).toBeVisible();

    const uid = await sessionUserId(tech);
    try {
      await stubRole(tech, "office");
      await loadWithRole(tech, uid, "office", `/jobs/${job.id}`);
      await jobPageReady(tech);
      expect(await roleCache(tech, uid), "the stubbed office role did not reach the app").toBe("office");
      await expect(vis(tech.getByRole("combobox", { name: "Job status" }))).toHaveCount(0);
      await expect(vis(tech.getByText("Scheduled", { exact: true })).first()).toBeVisible();
    } finally {
      await clearRoleCache(tech, uid);
    }
    expect([...ownerOutbound, ...techOutbound], "opening a job called an outbound function").toEqual([]);
  });

  test("a manager with no grants still gets every create button (admin and manager bypass the keys)", async ({
    signedInAsManager: manager,
  }) => {
    await stubPermissions(manager, []);
    if (isPhone(manager)) {
      await stubEmptyJobsList(manager);
      await manager.goto("/jobs");
      await expect(vis(manager.getByText("No jobs yet", { exact: true })).first()).toBeVisible({ timeout: 20_000 });
      await expect(vis(manager.getByRole("button", { name: "New Job" }))).toBeVisible();
      await vis(manager.getByRole("button", { name: "New Job" })).first().click();
      await expect(manager).toHaveURL(/\/jobs\/new$/);
      return;
    }
    for (const [path, label, target] of [
      ["/quotes", "New Quote", /\/quotes\/new$/],
      ["/jobs", "New Job", /\/jobs\/new$/],
      ["/invoices", "New Invoice", /\/invoices\/new$/],
    ] as const) {
      const grants = manager.waitForResponse((r) => USER_PERMISSIONS.test(r.url()), { timeout: 20_000 }).catch(() => null);
      await manager.goto(path);
      await grants;
      const button = vis(manager.getByRole("button", { name: label }));
      await expect(button, `${label} is missing for a manager with no grants`).toBeVisible({ timeout: 20_000 });
      await button.first().click();
      await expect(manager).toHaveURL(target);
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 4. Phone navigation shell (rp-mobile-tabbar)
 * ══════════════════════════════════════════════════════════════════════════ */

const tabBar = (page: Page): Locator => page.locator("nav.fixed.bottom-0");

async function moreMenuLabels(page: Page): Promise<string[]> {
  const bar = tabBar(page);
  await bar.getByRole("button", { name: "More", exact: true }).click();
  const items = bar.locator("div.absolute").getByRole("button");
  await expect(items.first()).toBeVisible();
  // A badge count renders inside the row ("Pipeline3"); strip it.
  return (await items.allInnerTexts()).map((t) => t.replace(/\s*\d+\+?\s*$/, "").trim());
}

test.describe("phone navigation shell", () => {
  test.skip(({ isMobile }) => !isMobile, "The bottom tab bar, its More menu and the '+' FAB are phone-only (md:hidden)");

  test("a technician's More menu holds the field lists only, and there is no '+'", async ({
    signedInAsTech: tech,
  }) => {
    await tech.goto("/home");
    await expect(tabBar(tech)).toBeVisible({ timeout: 20_000 });
    const labels = await moreMenuLabels(tech);
    for (const label of ["Work Orders", "Jobs", "Tasks", "Expenses", "Profile"]) {
      expect(labels, `the technician's More menu is missing ${label}`).toContain(label);
    }
    for (const label of ["Quotes", "Invoices", "Payments", "Reports", "Settings"]) {
      expect(labels, `the technician's More menu offers ${label}`).not.toContain(label);
    }
    await tabBar(tech).getByRole("button", { name: "Jobs", exact: true }).click();
    await expect(tech).toHaveURL(/\/jobs$/);
    await expect(tech.getByRole("button", { name: "Create new" })).toHaveCount(0);
  });

  test("the owner's More menu holds the back office, the '+' offers every create, and create screens hide the tab bar", async ({
    signedIn: owner,
  }) => {
    test.setTimeout(180_000);
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    const wo = await seedRow<WorkOrderRow>(owner, "work_orders", WO_COLS, {
      customer_id: customer.id,
      title: `${tag} tab bar work order`,
      work_order_type: "quote",
      status: "new",
    });
    const outbound = await guardSideEffects(owner);

    await owner.goto("/tasks");
    await expect(tabBar(owner)).toBeVisible({ timeout: 20_000 });
    const labels = await moreMenuLabels(owner);
    for (const label of ["Quotes", "Invoices", "Payments", "Reports", "Work Orders", "Jobs", "Clients"]) {
      expect(labels, `the owner's More menu is missing ${label}`).toContain(label);
    }
    await tabBar(owner).getByRole("button", { name: "Quotes", exact: true }).click();
    await expect(owner).toHaveURL(/\/quotes$/);

    // The FAB: labels in order, and each one lands where it says.
    const expected: Array<[string, (url: URL) => boolean]> = [
      ["Work Order", (u) => u.pathname === "/requests/new"],
      ["Task", (u) => u.pathname === "/tasks"],
      ["Expense", (u) => u.pathname === "/expenses"],
      ["Invoice", (u) => u.pathname === "/invoices/new"],
      ["Quote", (u) => u.pathname === "/quotes/new"],
      ["Job", (u) => u.pathname === "/jobs/new"],
      ["Client", (u) => u.pathname === "/add"],
    ];
    await owner.goto("/tasks");
    const fab = owner.getByRole("button", { name: "Create new" });
    await expect(fab).toBeVisible({ timeout: 20_000 });
    await fab.click();
    const fabItems = fab.locator("xpath=..").getByRole("button");
    await expect(fabItems.first()).toBeVisible();
    const offered = (await fabItems.allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    expect(offered, "the owner's '+' FAB").toEqual(expected.map(([label]) => label));

    for (const [label, lands] of expected) {
      await owner.goto("/tasks");
      const again = owner.getByRole("button", { name: "Create new" });
      await expect(again).toBeVisible({ timeout: 20_000 });
      await again.click();
      await again.locator("xpath=..").getByRole("button", { name: label, exact: true }).click();
      await expect(owner, `FAB "${label}" went to the wrong screen`).toHaveURL(lands);
    }

    // Routes whose screen owns the bottom of the viewport.
    for (const path of ["/requests/new", "/quotes/new", "/jobs/new", "/invoices/new", `/requests/${wo.id}`]) {
      await owner.goto(path);
      await expect(owner.locator("main.app-main")).toBeVisible({ timeout: 20_000 });
      await settle(owner, 8_000);
      await expect(tabBar(owner), `${path} still shows the tab bar`).toHaveCount(0);
      await expect(owner.getByRole("button", { name: "Create new" }), `${path} still shows the '+'`).toHaveCount(0);
    }
    // Control: an ordinary list keeps it.
    await owner.goto("/requests");
    await expect(tabBar(owner)).toBeVisible({ timeout: 20_000 });
    expect(outbound, "opening create screens called an outbound function").toEqual([]);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 5. The workflow pipeline (chain-pipeline-home, chain-pipeline-drilldown,
 *    quotes-pipeline-card, rp-home-pipeline-money-to-all)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("workflow pipeline", () => {
  test.skip(({ isMobile }) => isMobile, "Same component and RPC on the phone; asserted once, on desktop");

  // The aggregate is tenant-wide and other files seed work orders into the same
  // tenant, so this does not count one seeded row moving it. It compares the
  // pill with the query the Work Orders page and Home's Open items use, on the
  // company's own date, polling until one read of each agrees.
  test("counts Overdue work orders the way Home and the Work Orders page do", async ({ signedIn: owner }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug S-chain-pipeline-home: workflow_pipeline_summary counts Overdue work orders by due_date, which nothing writes, instead of by scheduled_date as Home and the Work Orders page do",
    );
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);

    const uid = await sessionUserId(owner);
    const [profile] = (await restSelect(owner, `profiles?id=eq.${uid}&select=company_id`)) as Array<{ company_id: string }>;
    const [company] = (await restSelect(owner, `companies?id=eq.${profile.company_id}&select=timezone`)) as Array<{
      timezone: string;
    }>;
    expect(company?.timezone, "the company has no time zone").toBeTruthy();
    // YYYY-MM-DD in the company's zone, read again on every poll so a run that
    // crosses the company's midnight compares both sides on the same day.
    const companyToday = () =>
      new Intl.DateTimeFormat("en-CA", { timeZone: company.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
        new Date(),
      );
    const threeDaysBefore = new Date(Date.parse(`${companyToday()}T12:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);

    const wo = await seedRow<WorkOrderRow>(owner, "work_orders", WO_COLS, {
      customer_id: customer.id,
      title: `${tag} overdue work order`,
      work_order_type: "quote",
      status: "new",
      scheduled_date: threeDaysBefore,
    });
    expect(wo).toMatchObject({ status: "new", scheduled_date: threeDaysBefore });

    let pageIds: string[] = [];
    await expect
      .poll(
        async () => {
          const today = companyToday();
          const [res, rows] = await Promise.all([
            restWrite(owner, "POST", "rpc/workflow_pipeline_summary", {}),
            restSelect(owner, `work_orders?select=id&status=eq.new&scheduled_date=lt.${today}&limit=1000`),
          ]);
          expect(res.status, `workflow_pipeline_summary failed: ${res.text.slice(0, 200)}`).toBe(200);
          // A capped read would make the page's count a floor, not a count.
          expect(rows.length, "more overdue work orders than one read returns").toBeLessThan(1000);
          pageIds = (rows as Array<{ id: string }>).map((r) => r.id);
          const pill = (res.json as PipelineSummary).work_orders.overdue;
          return pill === pageIds.length ? "same" : `Overdue pill ${pill}, Work Orders page ${pageIds.length}`;
        },
        { message: "the Overdue pill disagrees with the Work Orders page's Overdue count", timeout: 20_000, intervals: [1_000] },
      )
      .toBe("same");
    // Positive control: the seeded row is one of the work orders being counted.
    expect(pageIds, "the seeded overdue work order is not in the page's Overdue list").toContain(wo.id);
  });

  test("counts a job's own money, not only the money of a linked quote", async ({ signedIn: owner }) => {
    test.fail(
      test.info().project.name === "chromium",
      "Known bug T-roles-shell-dashboards-search-30: workflow_pipeline_summary takes job money only from a linked quote, so a job priced on its own adds $0 to the Jobs figures",
    );
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    const job = await seedRow<JobRow>(owner, "jobs", JOB_COLS, {
      customer_id: customer.id,
      title: `${tag} sentinel job`,
      status: "in_progress",
      estimated_cost_cents: SENTINEL_CENTS,
      estimated_cost: SENTINEL_CENTS / 100,
    });

    // The seed is what the invariant below assumes.
    const [jobRow] = (await restSelect(
      owner,
      `jobs?id=eq.${job.id}&select=status,estimated_cost_cents,quote_id,deleted_at`,
    )) as Array<{ status: string; estimated_cost_cents: number; quote_id: string | null; deleted_at: string | null }>;
    expect(jobRow).toEqual({ status: "in_progress", estimated_cost_cents: SENTINEL_CENTS, quote_id: null, deleted_at: null });

    const res = await restWrite(owner, "POST", "rpc/workflow_pipeline_summary", {});
    expect(res.status, `workflow_pipeline_summary failed: ${res.text.slice(0, 200)}`).toBe(200);
    const summary = res.json as PipelineSummary;

    // Positive control: the seed is inside the bucket being asserted on.
    expect(summary.jobs.active_count, "the seeded in_progress job is not counted at all").toBeGreaterThanOrEqual(1);

    expect(
      summary.jobs.active_cents,
      "an active $9,000,000.00 job contributed nothing: job money is read only from a linked quote, never jobs.estimated_cost_cents",
    ).toBeGreaterThanOrEqual(SENTINEL_CENTS);
  });

  test("Home shows exactly the RPC response it loaded, and every figure opens its unfiltered list", async ({
    signedIn: owner,
  }) => {
    test.setTimeout(180_000);
    const responses: PipelineSummary[] = [];
    owner.on("response", (r) => {
      if (!PIPELINE_RPC.test(r.url()) || r.status() !== 200) return;
      r.json()
        .then((j: unknown) => {
          if (j && typeof j === "object") responses.push(j as PipelineSummary);
        })
        .catch(() => undefined);
    });

    await owner.goto("/home");
    const workflow = workflowRegion(owner);
    await expect(workflow.getByRole("link").first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => responses.length, { timeout: 10_000 }).toBeGreaterThan(0);
    const summary = responses[responses.length - 1];

    for (const { name, to } of pipelineLinks(summary)) {
      const link = workflow.getByRole("link", { name, exact: true });
      await expect(link, `the pipeline does not show "${name}" from the RPC response it loaded`).toBeVisible();
      await expect(link, `"${name}" carries a filter or the wrong list`).toHaveAttribute("href", to);
    }
    // The attention pill appears exactly when Overdue / Past due is above zero.
    const overduePill = workflow.getByRole("link", { name: new RegExp(`^${summary.work_orders.overdue.toLocaleString("en-US")} overdue$`) });
    const pastDuePill = workflow.getByRole("link", {
      name: new RegExp(`^${summary.invoices.past_due_count.toLocaleString("en-US")} past due$`),
    });
    await expect(overduePill).toHaveCount(summary.work_orders.overdue > 0 ? 1 : 0);
    await expect(pastDuePill).toHaveCount(summary.invoices.past_due_count > 0 ? 1 : 0);
    if (summary.invoices.past_due_count > 0) await expect(pastDuePill).toHaveAttribute("href", "/invoices");

    const headlines: Array<[RegExp, string]> = [
      [/^New: [\d,]+ Work Orders$/, "/requests"],
      [/^Approved: [\d,]+ Quotes, /, "/quotes"],
      [/^Requires invoicing: [\d,]+ Jobs, /, "/jobs"],
      [/^Awaiting payment: [\d,]+ Invoices, /, "/invoices"],
    ];
    for (const [name, to] of headlines) {
      await workflowRegion(owner).getByRole("link", { name }).click();
      await expect(owner, `${name} did not open ${to} unfiltered`).toHaveURL(
        (url) => url.pathname === to && url.search === "",
      );
      await owner.goBack();
      await expect(workflowRegion(owner).getByRole("link").first()).toBeVisible({ timeout: 30_000 });
    }
  });

  test("a failed RPC shows the error state, never a row of zeros", async ({ signedIn: owner }) => {
    let served = 0;
    await owner.route(PIPELINE_RPC, async (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      served += 1;
      await route.fulfill({
        status: 500,
        headers: CORS,
        json: { code: "XX000", message: "e2e: forced pipeline failure", details: null, hint: null },
      });
    });
    await owner.goto("/home");
    const workflow = workflowRegion(owner);
    await expect(workflow.getByText("Couldn't load your workflow")).toBeVisible({ timeout: 45_000 });
    await expect(workflow.getByRole("link"), "figures rendered from a failed aggregate").toHaveCount(0);
    expect(served, "the pipeline never asked for its aggregate").toBeGreaterThan(0);
    // The failure is contained: the rest of Home still renders.
    await expect(revenueRegion(owner)).toBeVisible({ timeout: 30_000 });
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 6. Home by role (rp-home-revenue-to-all-roles, rp-home-pipeline-money-to-all,
 *    chain-home-open-items)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("Home by role", () => {
  test.skip(({ isMobile }) => isMobile, "Same sections and reads on the phone; asserted once, on desktop");

  test("a technician is shown no tenant money, and Home makes no payouts call it is refused", async ({
    signedInAsTech: tech,
  }) => {
    const payoutStatuses: number[] = [];
    tech.on("response", (res) => {
      if (!MANAGE_INVOICES.test(res.url()) || res.request().method() !== "POST") return;
      if (actionOf(parseJson(res.request().postData())) === "list_payouts") payoutStatuses.push(res.status());
    });

    await tech.goto("/home");
    const workflow = workflowRegion(tech);
    await expect(workflow.getByRole("link").first()).toBeVisible({ timeout: 45_000 });
    await settle(tech);

    const money = await workflow
      .getByRole("link", { name: /^(Approved|Draft|Awaiting response|Awaiting payment|Past due): [\d,]+ (Quotes|Invoices), / })
      .allTextContents();
    expect
      .soft(
        money.length,
        "a technician is shown tenant quote and invoice dollar totals on the pipeline, though Quotes and Invoices redirect them to /home",
      )
      .toBe(0);

    const revenue = revenueRegion(tech);
    const revenueShown = (await revenue.count()) > 0;
    let evidence = "";
    if (revenueShown) {
      // The revenue hero is the section's first button; its drill holds Net Profit.
      await revenue.getByRole("button").first().click();
      const netProfit = (await revenue.getByText("Net Profit", { exact: true }).count()) > 0;
      // The tile's name leads with its "N past due" pill when there is one.
      await revenue.getByRole("button", { name: /Receivables/ }).first().click();
      const byClient = (await revenue.getByText("Balance", { exact: true }).count()) > 0;
      evidence = ` (Net Profit shown: ${netProfit}; receivables-by-client table shown: ${byClient})`;
    }
    expect
      .soft(revenueShown, `the Revenue section renders for a technician: receivables by client and net profit${evidence}`)
      .toBe(false);

    expect(
      payoutStatuses,
      `Home fired manage-invoices list_payouts for a technician, answered ${payoutStatuses.join(", ")}: the section is not role-gated`,
    ).toEqual([]);
  });

  test("the tenant owner gets Open items, or Home stops paying for reads nobody sees", async ({ signedIn: owner }) => {
    const openItemReads: string[] = [];
    owner.on("request", (req) => {
      const url = decodeURIComponent(req.url());
      if (/\/rest\/v1\/work_orders\?select=id(,title,status,requested_date,customers\(name\))?&status=eq\.new/.test(url)) {
        openItemReads.push(`${req.method()} work_orders`);
      }
      if (/\/rest\/v1\/quotes\?select=id,status,amount_total,subject,customers\(name\),created_at/.test(url)) {
        openItemReads.push(`${req.method()} quotes`);
      }
    });

    await owner.goto("/home");
    await expect(revenueRegion(owner)).toBeVisible({ timeout: 45_000 });
    await settle(owner);

    const shown = (await owner.getByRole("heading", { name: "Open items", exact: true }).count()) > 0;
    expect
      .soft(shown, "the owner of this tenant gets no Open items: HomeDashboard gates it on two hardcoded user ids")
      .toBe(true);
    expect(
      shown || openItemReads.length === 0,
      `Open items is hidden, yet Home still ran its reads: ${openItemReads.join(", ")}`,
    ).toBe(true);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 7. Plan gate (rp-plan-gate)
 * ══════════════════════════════════════════════════════════════════════════ */

/** Rewrites the tenant's companies row IN THIS PAGE ONLY. Nothing is written. */
async function stubCompany(page: Page, patch: () => Record<string, unknown>): Promise<void> {
  await page.route(COMPANIES, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch().catch(() => null);
    if (!response) return;
    const body: unknown = await response.json().catch(() => null);
    const apply = (row: unknown) =>
      row && typeof row === "object" ? { ...(row as Record<string, unknown>), ...patch() } : row;
    await route
      .fulfill({ response, json: Array.isArray(body) ? body.map(apply) : apply(body) })
      .catch(() => undefined);
  });
}

async function expectNoModuleBehindPaywall(page: Page): Promise<void> {
  await expect(page.locator("main.app-main"), "a module rendered behind the paywall").toHaveCount(0);
  await expect(page.locator("aside"), "the sidebar rendered behind the paywall").toHaveCount(0);
  await expect(tabBar(page), "the tab bar rendered behind the paywall").toHaveCount(0);
  await expect(workflowRegion(page)).toHaveCount(0);
}

test.describe("plan gate", () => {
  test("a lapsed or cancelled owner gets the paywall, and each plan button asks checkout for that plan", async ({
    signedIn: owner,
  }) => {
    let state: Record<string, unknown> = {
      status: "trialing",
      trial_ends_at: new Date(Date.now() - 86_400_000).toISOString(),
    };
    await stubCompany(owner, () => state);

    const checkouts: Array<{ body: unknown; auth: string }> = [];
    await owner.route(CHECKOUT_FN, async (route) => {
      if (route.request().method() === "OPTIONS") {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      checkouts.push({
        body: parseJson(route.request().postData()),
        auth: route.request().headers()["authorization"] ?? "",
      });
      await route.fulfill({ status: 200, headers: CORS, json: { url: STUB_CHECKOUT_URL } });
    });
    await owner.route("https://checkout.stripe.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>e2e checkout stub</body></html>" }),
    );

    // ── A trial that ended yesterday.
    await owner.goto("/home");
    await expect(owner.getByText("Your free trial has ended")).toBeVisible({ timeout: 20_000 });
    await expectNoModuleBehindPaywall(owner);
    await owner.getByRole("button", { name: /Go unlimited on Growth/ }).click();
    await expect(owner).toHaveURL(STUB_CHECKOUT_URL, { timeout: 20_000 });
    expect(checkouts, "Growth did not ask for exactly one checkout").toHaveLength(1);
    expect(checkouts[0].body).toEqual({ plan_id: "growth", interval: "month" });
    expect(checkouts[0].auth, "checkout was called without the owner's session").toMatch(/^Bearer \S+/);

    // ── A cancelled subscription.
    state = { status: "canceled" };
    await owner.goto("/home");
    await expect(owner.getByText("Your subscription was cancelled")).toBeVisible({ timeout: 20_000 });
    await expectNoModuleBehindPaywall(owner);
    await expect(owner.getByRole("link", { name: "Compare plans" })).toBeVisible();
    await owner.getByRole("button", { name: /Continue on Starter/ }).click();
    await expect(owner).toHaveURL(STUB_CHECKOUT_URL, { timeout: 20_000 });
    expect(checkouts).toHaveLength(2);
    expect(checkouts[1].body).toEqual({ plan_id: "starter", interval: "month" });
  });

  test("a technician on a cancelled tenant is told to ask the owner, can sign out, and cannot buy", async ({
    signedInAsTech: tech,
  }) => {
    await stubCompany(tech, () => ({ status: "canceled" }));
    const checkouts: unknown[] = [];
    await tech.route(CHECKOUT_FN, async (route) => {
      checkouts.push(route.request().postData());
      await route.fulfill({ status: 200, headers: CORS, json: { url: STUB_CHECKOUT_URL } });
    });

    await tech.goto("/home");
    await expect(tech.getByText("Your subscription was cancelled")).toBeVisible({ timeout: 20_000 });
    await expect(tech.getByText(/^Ask the owner of .+ to renew the subscription\.$/)).toBeVisible();
    // Not clicked: sign-out revokes the refresh token for EVERY session of this
    // shared account, which would sign other engineers' runs out.
    await expect(tech.getByRole("button", { name: /Sign out/ })).toBeVisible();
    await expect(tech.getByRole("button", { name: /Continue on Starter|Go unlimited on Growth/ })).toHaveCount(0);
    await expect(tech.getByRole("link", { name: "Compare plans" })).toHaveCount(0);
    await expectNoModuleBehindPaywall(tech);
    await settle(tech, 5_000);
    expect(checkouts, "a technician's paywall called checkout").toEqual([]);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 8. Global search
 *    (wo-global-search, jobs-global-search, quotes-global-search,
 *    invoices-global-search)
 * ══════════════════════════════════════════════════════════════════════════ */

/** Search.tsx's formatAmount, restated. Amounts below are whole dollars under $1,000. */
const searchAmount = (cents: number): string => `$${(cents / 100).toLocaleString("en-US")}`;

test.describe("global search", () => {
  test.skip(({ isMobile }) => isMobile, "Same Search page on the phone; asserted once, on desktop");

  test("the owner finds live records by tag; a technician finds the work order assigned to them and no back-office records", async ({
    signedIn: owner,
    signedInAsTech: tech,
  }) => {
    test.setTimeout(240_000);
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    const techId = await sessionUserId(tech);
    const wo = await seedRow<WorkOrderRow>(owner, "work_orders", WO_COLS, {
      customer_id: customer.id,
      title: `${tag} search work order`,
      work_order_type: "quote",
      status: "new",
      assigned_to: techId,
      property_id: null,
    });
    const liveJob = await seedRow<JobRow>(owner, "jobs", JOB_COLS, {
      customer_id: customer.id,
      title: `${tag} live job`,
      status: "scheduled",
      scheduled_date: isoDay(7),
    });
    const trashedJob = await seedRow<JobRow>(owner, "jobs", JOB_COLS, {
      customer_id: customer.id,
      title: `${tag} trashed job`,
      status: "scheduled",
      scheduled_date: isoDay(7),
      deleted_at: new Date().toISOString(),
    });
    const quote = await seedRow<QuoteRow>(owner, "quotes", QUOTE_COLS, {
      customer_id: customer.id,
      subject: `${tag} search quote`,
      status: "sent",
      amount_total: 43_200,
    });
    const sent = await seedRow<InvoiceRow>(owner, "invoices", INVOICE_COLS, {
      customer_id: customer.id,
      status: "sent",
      amount_due: 24_600,
      due_date: isoDay(14),
      description: `${tag} sent invoice`,
    });
    const voided = await seedRow<InvoiceRow>(owner, "invoices", INVOICE_COLS, {
      customer_id: customer.id,
      status: "void",
      amount_due: 13_500,
      voided_at: new Date().toISOString(),
      description: `${tag} void invoice`,
    });
    expect(wo.assigned_to).toBe(techId);
    expect(trashedJob.deleted_at, "the trashed job seed is not trashed").toBeTruthy();
    expect(voided.status).toBe("void");
    expect(sent.invoice_number, "the sent invoice has no number to search by").not.toBeNull();
    const [woRow] = (await restSelect(owner, `work_orders?id=eq.${wo.id}&select=property_id`)) as Array<{
      property_id: string | null;
    }>;
    expect(woRow.property_id, "the work order must have no property for this case").toBeNull();

    const ownerOutbound = await guardSideEffects(owner);
    const techOutbound = await guardSideEffects(tech);

    // ── Owner
    await owner.goto("/search");
    await owner.getByPlaceholder("Search", { exact: true }).fill(tag);
    const results = owner.locator("main");
    const quoteTitle = `${customer.name} — ${searchAmount(quote.amount_total)}`;
    const sentTitle = `#${sent.invoice_number} — ${searchAmount(sent.amount_due)}`;
    await expect(results.getByText(wo.title), "the owner's search misses the work order").toBeVisible({ timeout: 60_000 });
    await expect(results.getByText(liveJob.title), "the owner's search misses the job").toBeVisible({ timeout: 30_000 });
    await expect(results.getByText(quoteTitle, { exact: true }), "the owner's search misses the quote").toBeVisible({
      timeout: 30_000,
    });
    await expect(results.getByText(sentTitle), "the owner's search misses the sent invoice").toBeVisible({ timeout: 30_000 });
    // Every dataset has now arrived, so an absence is a real exclusion.
    await expect(results.getByText(trashedJob.title), "a trashed job is searchable").toHaveCount(0);
    await expect(results.getByText(`#${voided.invoice_number} —`), "a void invoice is searchable").toHaveCount(0);

    await results.getByText(liveJob.title).click();
    await expect(owner).toHaveURL(new RegExp(`/jobs/${liveJob.id}$`));
    await owner.goBack();
    await owner.getByPlaceholder("Search", { exact: true }).fill(tag);
    await owner.locator("main").getByText(wo.title).click({ timeout: 60_000 });
    await expect(owner).toHaveURL(new RegExp(`/requests/${wo.id}$`));

    // ── Technician
    await tech.goto("/search");
    await tech.getByPlaceholder("Search", { exact: true }).fill(tag);
    const techMain = tech.locator("main");
    await expect(techMain.getByRole("button", { name: "Work Orders", exact: true })).toBeVisible({ timeout: 20_000 });
    // Quotes, Invoices and Jobs are admin/manager lists in the sidebar, and
    // Search follows it for a technician.
    await expect(techMain.getByRole("button", { name: "Quotes", exact: true })).toHaveCount(0);
    await expect(techMain.getByRole("button", { name: "Invoices", exact: true })).toHaveCount(0);
    await expect(techMain.getByRole("button", { name: "Jobs", exact: true })).toHaveCount(0);
    await settle(tech);
    await expect
      .soft(
        techMain.getByText(wo.title),
        "a technician cannot find a work order assigned to them that has no property: Search scopes by property_id only",
      )
      .toBeVisible({ timeout: 20_000 });
    await expect(techMain.getByText(quoteTitle, { exact: true })).toHaveCount(0);
    await expect(techMain.getByText(sentTitle)).toHaveCount(0);
    await expect(techMain.getByText(liveJob.title)).toHaveCount(0);
    await expect(techMain.getByText(trashedJob.title)).toHaveCount(0);

    expect([...ownerOutbound, ...techOutbound], "searching and opening records called an outbound function").toEqual([]);
  });

  test("an office seat's Clients list, Pools list and Search show the company's records", async ({
    signedIn: owner,
    signedInAsTech: tech,
  }) => {
    test.setTimeout(240_000);
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    // No route assignment: nobody holds this pool, so only a company-wide read
    // finds it. An office seat holds no route of its own.
    const line1 = `9 ${tag} Office Way`;
    await seedRow<{ id: string }>(owner, "properties", "id", {
      customer_id: customer.id,
      nickname: `${tag} pool`,
      line1,
      city: "Tampa",
      state: "FL",
      postal_code: "33601",
    });

    const uid = await sessionUserId(tech);
    try {
      await stubRole(tech, "office");
      await loadWithRole(tech, uid, "office", "/customers");
      expect(await roleCache(tech, uid), "the stubbed office role did not reach the app").toBe("office");
      const main = tech.locator("main");

      await vis(tech.getByPlaceholder("Search clients...")).first().fill(tag, { timeout: 30_000 });
      await expect(
        vis(main.getByText(customer.name)).first(),
        "an office seat's Clients list hides a client whose pool nobody is assigned to",
      ).toBeVisible({ timeout: 90_000 });

      await tech.goto("/pools");
      await vis(tech.getByPlaceholder("Search locations...")).first().fill(tag, { timeout: 30_000 });
      await expect(
        vis(main.getByText(line1)).first(),
        "an office seat's Pools list shows only pools assigned to them",
      ).toBeVisible({ timeout: 90_000 });

      await tech.goto("/search");
      await tech.getByPlaceholder("Search", { exact: true }).fill(tag);
      await expect(main.getByRole("button", { name: "Work Orders", exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(vis(main.getByText(line1)).first(), "an office seat's Search misses the company's pool").toBeVisible({
        timeout: 60_000,
      });
      await expect(
        vis(main.getByText(customer.name, { exact: true })).first(),
        "an office seat's Search misses the company's client",
      ).toBeVisible({ timeout: 60_000 });
      // Quotes, Jobs and Invoices stay owner and dispatcher lists, as in the sidebar.
      for (const name of ["Quotes", "Invoices", "Jobs"]) {
        await expect(main.getByRole("button", { name, exact: true })).toHaveCount(0);
      }
    } finally {
      await clearRoleCache(tech, uid);
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 9. Reports CSV exports (wo-reports-export, jobs-report-export,
 *    quotes-report-export, invoices-report-export)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("report exports", () => {
  test.skip(
    ({ isMobile }) => isMobile,
    "Reports is admin-only on the phone and its MobileHeader Export calls the same handler; driven on desktop",
  );

  test("Export Report writes the four CSVs with the seeded rows, and no cell runs as a spreadsheet formula", async ({
    signedIn: owner,
  }) => {
    test.setTimeout(240_000);
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    const wo = await seedRow<WorkOrderRow>(owner, "work_orders", WO_COLS, {
      customer_id: customer.id,
      title: `=${tag} report work order`,
      work_order_type: "quote",
      status: "new",
    });
    const job = await seedRow<JobRow>(owner, "jobs", JOB_COLS, {
      customer_id: customer.id,
      title: `=${tag} report job`,
      status: "unscheduled",
    });
    const quote = await seedRow<QuoteRow>(owner, "quotes", QUOTE_COLS, {
      customer_id: customer.id,
      subject: `=${tag} report quote`,
      status: "expired",
      amount_total: 43_200,
    });
    const sent = await seedRow<InvoiceRow>(owner, "invoices", INVOICE_COLS, {
      customer_id: customer.id,
      status: "sent",
      amount_due: 24_600,
      due_date: isoDay(14),
      description: `${tag} report sent invoice`,
    });
    const voided = await seedRow<InvoiceRow>(owner, "invoices", INVOICE_COLS, {
      customer_id: customer.id,
      status: "void",
      amount_due: 13_500,
      voided_at: new Date().toISOString(),
      description: `${tag} report void invoice`,
    });
    // The leading "=" reached the database, so any escaping must happen on export.
    expect(wo.title.startsWith("=")).toBe(true);
    expect(job.title.startsWith("=")).toBe(true);
    expect(quote.subject.startsWith("=")).toBe(true);
    expect(voided.status).toBe("void");

    // Reports filters to a window ending at its own mount time; a runner clock a
    // second behind the database would otherwise drop rows created just now.
    await owner.waitForTimeout(2_000);
    await owner.goto("/reports");
    await expect(owner.getByText("Loading reports...")).toHaveCount(0, { timeout: 60_000 });
    await expect(owner.getByText(/reports couldn't load/i)).toHaveCount(0);
    await expect(owner.getByText("Total Revenue", { exact: true }).first()).toBeVisible({ timeout: 30_000 });

    const safeCell = (cell: string, what: string) =>
      expect
        .soft(cell, `${what} is exported as "${cell}": a spreadsheet runs it as a formula (no neutralising of = + - @)`)
        .not.toMatch(FORMULA_LEAD);

    // ── Work orders
    const woCsv = await exportReport(owner, "Work Orders Report");
    expect(woCsv.filename).toMatch(/^requests_report_\d{4}-\d{2}-\d{2}\.csv$/);
    expect(woCsv.rows[0]).toEqual(["Title", "Status", "Customer", "Requested Date", "Scheduled Date"]);
    const woRow = woCsv.rows.find((r) => r[0]?.includes(`${tag} report work order`));
    expect(woRow, "the seeded work order is missing from the Work Orders CSV").toBeTruthy();
    expect(woRow?.[1]).toBe("new");
    expect(woRow?.[2]).toBe(customer.name);
    safeCell(woRow?.[0] ?? "", "the work order title");

    // ── Jobs
    const jobsCsv = await exportReport(owner, "Jobs Report");
    expect(jobsCsv.filename).toMatch(/^jobs_report_\d{4}-\d{2}-\d{2}\.csv$/);
    expect(jobsCsv.rows[0]).toEqual([
      "Title",
      "Type",
      "Status",
      "Priority",
      "Assigned To",
      "Scheduled Date",
      "Est. Cost",
      "Actual Cost",
    ]);
    const jobRow = jobsCsv.rows.find((r) => r[0]?.includes(`${tag} report job`));
    expect(jobRow, "the seeded job is missing from the Jobs CSV").toBeTruthy();
    expect(jobRow?.[2]).toBe("unscheduled");
    safeCell(jobRow?.[0] ?? "", "the job title");

    // ── Quotes
    const quotesCsv = await exportReport(owner, "Quotes Report");
    expect(quotesCsv.filename).toMatch(/^quotes_report_\d{4}-\d{2}-\d{2}\.csv$/);
    expect(quotesCsv.rows[0]).toEqual(["Subject", "Status", "Customer", "Total", "Sent", "Approved", "Converted"]);
    const quoteRow = quotesCsv.rows.find((r) => r[0]?.includes(`${tag} report quote`));
    expect(quoteRow, "the seeded quote is missing from the Quotes CSV").toBeTruthy();
    expect(quoteRow?.[2]).toBe(customer.name);
    expect(quoteRow?.[3]).toBe("432.00");
    safeCell(quoteRow?.[0] ?? "", "the quote subject");

    // ── Invoices
    const invCsv = await exportReport(owner, "Invoices Report");
    expect(invCsv.filename).toMatch(/^invoices_report_\d{4}-\d{2}-\d{2}\.csv$/);
    const header = invCsv.rows[0] ?? [];
    const customerCol = header.indexOf("Customer");
    const statusCol = header.indexOf("Status");
    const dueCol = header.indexOf("Amount Due");
    expect(customerCol, "the Invoices CSV lost its Customer column").toBeGreaterThanOrEqual(0);
    const ours = invCsv.rows.slice(1).filter((r) => r[customerCol] === customer.name);
    expect(
      ours.map((r) => r[statusCol]),
      "the Invoices CSV should carry the sent invoice and not the void one",
    ).toEqual(["sent"]);
    expect(ours[0]?.[dueCol]).toBe("246.00");
    expect(sent.status).toBe("sent");
  });

  test("Work Order → Quote times a conversion to the quote it became, not to the order's last edit", async ({
    signedIn: owner,
  }) => {
    // One converted order, created ten days ago and quoted 51 hours later: two
    // whole days even across a daylight-saving change. Its updated_at is now,
    // which is what the figure used to measure (10 days).
    const createdMs = Date.now() - 10 * 86_400_000;
    const created = new Date(createdMs).toISOString();
    const quoted = new Date(createdMs + 51 * 3_600_000).toISOString();
    const stub = {
      id: "00000000-0000-4000-8000-00000000e29a",
      title: "E2E stage timing",
      status: "converted",
      customer_id: null,
      requested_date: null,
      scheduled_date: null,
      created_at: created,
      updated_at: new Date().toISOString(),
      quotes: [{ created_at: quoted }],
      jobs: [],
    };

    // The REAL read runs first, so PostgREST resolves whatever embeds Reports
    // asks for under the owner's JWT and RLS; only the body the page sees is
    // replaced. Nothing is seeded and nothing is written.
    const realReads: Array<{ status: number; body: string }> = [];
    await owner.route(/\/rest\/v1\/work_orders\?/, async (route) => {
      const url = decodeURIComponent(route.request().url());
      if (
        route.request().method() !== "GET" ||
        !url.includes("select=id,title,status,customer_id,requested_date,scheduled_date,created_at")
      ) {
        return route.fallback();
      }
      const real = await route.fetch().catch(() => null);
      if (!real) return;
      realReads.push({ status: real.status(), body: real.ok() ? "" : await real.text() });
      await route.fulfill({ response: real, json: [stub] });
    });

    await owner.goto("/reports");
    await expect.poll(() => realReads.length, { timeout: 60_000 }).toBeGreaterThan(0);
    expect(
      realReads.filter((r) => r.status < 200 || r.status >= 300),
      `PostgREST refused the work_orders read with quotes(created_at),jobs(created_at): ${realReads
        .map((r) => `${r.status} ${r.body}`)
        .join(" | ")}`,
    ).toEqual([]);
    await expect(owner.getByText("Total Revenue", { exact: true }).first()).toBeVisible({ timeout: 60_000 });

    const main = owner.locator("main.app-main");
    await main.getByRole("button", { name: "Pipeline", exact: true }).click();
    // The label is unique in Reports.tsx; its row's parent is the KpiCard, so
    // the Quote → Job card beside it cannot satisfy this by coincidence.
    const card = main.getByText("Work Order → Quote", { exact: true }).locator("xpath=../..");
    await expect(card.getByText(/^Avg -?\d+d in stage$/)).toHaveText("Avg 2d in stage");
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 10. iOS shell: print and download paths (rp-print-pdf-native,
 *     rp-job-costs-csv-ios)
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("iOS shell print and download", () => {
  test.skip(
    ({ isMobile }) => !isMobile,
    "iOS is emulated with an init script on the phone project; the `ios` project runs only ios-shell.spec.ts",
  );

  test("Print or Save PDF on a quote tells the person something when no print window opens", async ({
    signedIn: owner,
  }) => {
    test.fail(
      test.info().project.name === "mobile",
      "Known bug T-roles-shell-dashboards-search-36: in the iOS app Print or Save PDF on a quote gets no window from window.open and returns without printing, sharing or saying anything",
    );
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    const quote = await seedRow<QuoteRow>(owner, "quotes", QUOTE_COLS, {
      customer_id: customer.id,
      subject: `${tag} print me`,
      status: "draft",
      amount_total: 43_200,
    });
    const outbound = await guardSideEffects(owner);
    await emulateIosShell(owner);

    await owner.goto(`/quotes/${quote.id}`);
    await expectIosPlatform(owner);
    // The phone tab bar has its own "More"; wait for the quote itself, then
    // take the one in the quote's header.
    await expect(vis(owner.getByRole("button", { name: "Send Quote" })).first()).toBeVisible({ timeout: 25_000 });
    const more = vis(owner.locator("main").getByRole("button", { name: "More", exact: true })).first();
    await expect(more).toBeVisible({ timeout: 25_000 });
    const toastsBefore = await toasts(owner).count();
    await more.click();
    await owner.getByRole("menuitem", { name: "Print or Save PDF" }).click();

    // The path under test ran: it asked for a _blank window.
    await expect.poll(async () => (await readSpy(owner)).opens.length, { timeout: 5_000 }).toBeGreaterThan(0);
    await expect
      .poll(
        async () => {
          const spy = await readSpy(owner);
          return spy.prints + spy.shares + ((await toasts(owner).count()) - toastsBefore);
        },
        {
          timeout: 8_000,
          message:
            "in the iOS shell Print or Save PDF does nothing and says nothing: QuoteDetail returns silently when window.open gives no window",
        },
      )
      .toBeGreaterThan(0);
    expect(outbound, "printing a quote called an outbound function").toEqual([]);
  });

  test("Download Job Costs CSV does not rely on a bare <a download>, which the iOS app ignores", async ({
    signedIn: owner,
  }) => {
    test.fail(
      test.info().project.name === "mobile",
      "Known bug T-roles-shell-dashboards-search-37: in the iOS app Download Job Costs CSV clicks a bare <a download> instead of saveBlob, so nothing is saved",
    );
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    const job = await seedRow<JobRow>(owner, "jobs", JOB_COLS, {
      customer_id: customer.id,
      title: `${tag} costs csv job`,
      status: "scheduled",
      scheduled_date: isoDay(7),
    });
    const outbound = await guardSideEffects(owner);
    await emulateIosShell(owner);

    await owner.goto(`/jobs/${job.id}`);
    await expectIosPlatform(owner);
    await jobPageReady(owner);
    const toastsBefore = await toasts(owner).count();
    await vis(owner.getByRole("button", { name: "More", exact: true })).first().click();
    await owner.getByRole("menuitem", { name: "Download Job Costs CSV" }).click();

    // Control: the export did something the person can see or the spy records
    // (the share sheet, an anchor, or a message), so an empty result below is
    // not a click that never landed.
    await expect
      .poll(
        async () => {
          const spy = await readSpy(owner);
          return spy.shares + spy.anchorClicks.length + ((await toasts(owner).count()) - toastsBefore);
        },
        { timeout: 10_000, message: "Download Job Costs CSV did nothing at all" },
      )
      .toBeGreaterThan(0);
    const spy = await readSpy(owner);
    expect(
      spy.anchorClicks.filter((a) => a.download.endsWith(".csv")),
      "the job costs CSV used a bare <a download>, which WKWebView ignores; src/lib/save-file.ts saveBlob exists for this",
    ).toEqual([]);
    expect(outbound, "downloading job costs called an outbound function").toEqual([]);
  });

  test("the phone job and invoice print entries do not rely on window.print, which the iOS app ignores", async ({
    signedIn: owner,
  }) => {
    test.fail(
      test.info().project.name === "mobile",
      "Known bug T-roles-shell-dashboards-search-38: in the iOS app the job's Print or Save PDF and the invoice's Print / PDF call window.print(), which does nothing there",
    );
    test.setTimeout(150_000);
    const tag = newTag();
    const customer = await seedCustomer(owner, tag);
    const job = await seedRow<JobRow>(owner, "jobs", JOB_COLS, {
      customer_id: customer.id,
      title: `${tag} print job`,
      status: "scheduled",
      scheduled_date: isoDay(7),
    });
    const invoice = await seedRow<InvoiceRow>(owner, "invoices", INVOICE_COLS, {
      customer_id: customer.id,
      status: "sent",
      amount_due: 24_600,
      due_date: isoDay(14),
      description: `${tag} print invoice`,
    });
    const outbound = await guardSideEffects(owner);
    await emulateIosShell(owner);

    /**
     * Press a print entry if the open menu offers it, and report whether it
     * called window.print(). A fix may print natively, share a PDF, or hide the
     * entry in the app; only a window.print() call is the defect.
     */
    const printCallsFrom = async (label: string): Promise<number> => {
      await expect(owner.getByRole("menuitem").first(), "the menu did not open").toBeVisible({ timeout: 10_000 });
      const entry = owner.getByRole("menuitem", { name: label, exact: true });
      if ((await entry.count()) === 0) {
        await owner.keyboard.press("Escape");
        return 0;
      }
      const before = (await readSpy(owner)).prints;
      await entry.click();
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline && (await readSpy(owner)).prints === before) await owner.waitForTimeout(250);
      return (await readSpy(owner)).prints - before;
    };

    // ── Job: Print or Save PDF, in the header's More menu.
    await owner.goto(`/jobs/${job.id}`);
    await expectIosPlatform(owner);
    await jobPageReady(owner);
    await vis(owner.getByRole("button", { name: "More", exact: true })).first().click();
    const jobPrints = await printCallsFrom("Print or Save PDF");
    expect
      .soft(
        jobPrints,
        `the job's Print or Save PDF calls window.print() (${jobPrints}x), which WKWebView ignores; there is no isNative branch`,
      )
      .toBe(0);

    // ── Invoice: Print / PDF, in the phone action bar's overflow menu.
    await owner.goto(`/invoices/${invoice.id}`);
    const overflow = vis(owner.locator("button:has(svg.lucide-ellipsis)")).last();
    await expect(overflow).toBeVisible({ timeout: 25_000 });
    await overflow.click();
    const invoicePrints = await printCallsFrom("Print / PDF");
    expect
      .soft(
        invoicePrints,
        `the invoice's Print / PDF calls window.print() (${invoicePrints}x), which WKWebView ignores; there is no isNative branch`,
      )
      .toBe(0);

    expect(outbound, "opening and printing records called an outbound function").toEqual([]);
  });
});
