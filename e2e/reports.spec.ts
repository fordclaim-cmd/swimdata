import { test, expect } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";
import { restSelect } from "./fixtures/api";
import type { Page } from "@playwright/test";

/**
 * Reports: who can open them, whether the headline money is right, and whether
 * every tab still asks the database for columns that exist.
 *
 * Until this file the only coverage was smoke.spec's mount walk, which proves a
 * page did not 400. It does not prove that "Total Revenue" is revenue — and
 * this page has already shipped a revenue tile that silently dropped every
 * partially-refunded invoice (see the REVENUE, DEFINED ONCE block in
 * Reports.tsx). A number that renders is not a number that is right, so the
 * two headline figures below are recomputed from the same tables over REST,
 * on the page's own definition, and compared as rendered.
 *
 * ─── FINDINGS, asserted as they are ────────────────────────────────────────
 *
 * 1. AdminOnlyRoute bounces a signed-in non-admin to "/" — the public
 *    MARKETING landing page — not to /home like every other guard in
 *    src/App.tsx. A dispatcher who follows a /reports link they were sent gets
 *    the sales pitch for the product they are already logged into, with no
 *    nav back. The access tests below pin that URL and that h1 deliberately:
 *    when the redirect is fixed to /home they will fail and should be updated,
 *    not weakened. It is a defect, and this spec is where it is written down.
 *
 * 2. The in-page guards never see a staff member. Reports.tsx has
 *    `isAdmin && hasPermission(REPORTS_VIEW)`, CommsReports and
 *    CallIntelligenceReports each have `if (!isAdmin) return <Navigate to="/home">`
 *    — but AdminOnlyRoute has already redirected everyone who is not admin,
 *    and for admins hasPermission() bypasses. So the "View reports" checkbox
 *    under Manage Team → Permissions cannot change what anyone can reach. Not
 *    a security hole (the wrapper is the stricter of the two), but a dead
 *    control. Nothing here can assert it without a fourth account.
 *
 * 3. Export Report is reachable ONLY from MobileHeader, which is `md:hidden`.
 *    DesktopTopBar renders no page actions, so on a desktop viewport there is
 *    no way to export a CSV at all. The export test resizes to a viewport that
 *    shows the control rather than skipping on desktop — a skip would leave the
 *    dialog untested on the project the verifier runs first.
 *
 * READ-ONLY. Nothing here writes a row, sends a visit report, an email or an
 * SMS. Send Now and Approve & Send live behind Preview / Review dialogs that
 * call send-visit-report the moment they open, so those dialogs are never
 * opened; instead the walk asserts send-visit-report was never called at all.
 */

/* ── the page's own formatting and definitions ─────────────────────────── */

/** Reports.tsx `fmt$`: thousands to one decimal with a k, otherwise rounded. */
function fmtMoney(v: number): string {
  return v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`;
}

interface InvoiceRow {
  id: string;
  status: string;
  amount_due: number | null;
  amount_paid: number | null;
  created_at: string | null;
}

/**
 * Reports.tsx revenueStats.totalRevenue: every non-void invoice that took
 * money, summed on amount_paid (already net of refunds), clamped at zero.
 * Status-independent on purpose — `status === "paid"` is the definition that
 * lost $5,286.89 of partially-refunded money.
 */
function totalRevenue(rows: InvoiceRow[]): number {
  return rows
    .filter((i) => i.status !== "void" && (i.amount_paid || 0) > 0)
    .reduce((s, i) => s + Math.max(0, i.amount_paid || 0), 0) / 100;
}

/**
 * Reports.tsx cashflowStats.totalOutstanding: balance on every invoice whose
 * status is neither paid nor void.
 *
 * Note the difference from what accounting would call receivables: on the
 * page's definition `bad_debt`, `refunded` and `partially_refunded` invoices
 * still count as outstanding if amount_due exceeds amount_paid. That is the
 * page's own definition and it is what is asserted here; whether written-off
 * debt belongs in "Outstanding" is a product question, not a test one.
 */
function totalOutstanding(rows: InvoiceRow[]): number {
  return rows
    .filter((i) => !["paid", "void"].includes(i.status))
    .reduce((s, i) => s + Math.max(0, (i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;
}

/** Inclusive, like the page's date-fns isWithinInterval. */
function inWindow(rows: InvoiceRow[], start: Date, end: Date): InvoiceRow[] {
  return rows.filter((i) => {
    if (!i.created_at) return false;
    const t = new Date(i.created_at).getTime();
    return t >= start.getTime() && t <= end.getTime();
  });
}

/* ── driving the page ──────────────────────────────────────────────────── */

const INVOICE_COLS = "id,status,amount_due,amount_paid,created_at";

/** The KPIs render only after every fetch resolves; wait on the first of them. */
async function waitForReports(page: Page): Promise<void> {
  await expect(page.getByText("Loading reports...")).toHaveCount(0, { timeout: 30_000 });
  // The error branch replaces the KPIs with this line. Naming it here turns a
  // silent "Total Revenue not found" timeout into the actual Postgres message.
  await expect(page.getByText(/reports couldn't load/i)).toHaveCount(0);
  await expect(page.getByText("Total Revenue", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
}

/**
 * The rendered value of a KPI card, found from its label. Both KpiCard and
 * HeroKpi render `<div><Icon/><span>{label}</span></div><p>{value}</p>`, so
 * the value is the first <p> after the row whose whole text is the label.
 * Minimal markup, and the assertion is on the number, not the shape.
 *
 * Not getByText(label): that matches the span AND its wrapping div (the icon
 * contributes no text), and `.first()` in DOM order is the div — whose parent
 * is the card, which has no sibling <p>. Anchoring on the div's own text
 * excludes both the span and the card.
 */
function kpiValue(page: Page, label: string) {
  return page.locator(`xpath=//div[normalize-space(.)='${label}']/following-sibling::p[1]`).first();
}

/**
 * Every row, not the first 1000. PostgREST caps one response at 1000 rows
 * regardless of the query, and Reports.tsx pages past that for the same
 * reason; a recount that silently stopped at 1000 would agree with the page
 * only while the tenant stays small.
 */
async function restSelectAll<T>(page: Page, path: string): Promise<T[]> {
  const PAGE = 1000;
  const out: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = (await restSelect(page, `${path}&order=id&limit=${PAGE}&offset=${offset}`)) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** Where AdminOnlyRoute sends a non-admin, and what they see there. See finding 1. */
async function expectBouncedToMarketing(page: Page, from: string): Promise<void> {
  await page.goto(from);
  await settle(page);
  expect(page.url().includes(from), `${from} rendered for a non-admin — AdminOnlyRoute is gone`).toBe(false);
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });
  // The marketing hero. If this ever fails while the URL assertion above
  // passes, "/" has become something else — re-read App.tsx before changing it.
  await expect(page.getByRole("heading", { name: /run your entire pool business/i })).toBeVisible({ timeout: 15_000 });
}

/**
 * The same person, back in the app, is not offered Reports anywhere. Paired
 * with the shell's nav being visible so a dropped session cannot pass it.
 */
async function expectNotOfferedReports(page: Page): Promise<void> {
  await page.goto("/home");
  await settle(page);
  await expect(page).toHaveURL(/\/home/);
  await expect(page.locator("nav:visible").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("link", { name: /^reports$/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^reports$/i })).toHaveCount(0);
}

test.describe("access", () => {
  test("the owner reaches Reports and its dashboard", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/reports");
    await waitForReports(signedIn);

    await expect(signedIn).toHaveURL(/\/reports$/);
    // The tab bar is the page's own chrome; "Dashboard" is the default tab.
    await expect(signedIn.getByRole("button", { name: /^dashboard$/i })).toBeVisible();
    await expect(signedIn.getByText("Outstanding", { exact: true }).first()).toBeVisible();
    // The page asks for twelve tables at once; a single renamed column takes
    // the whole dashboard down with "Reports couldn't load".
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
  });

  test("a technician is bounced from /reports to the marketing site, and never offered it", async ({ signedInAsTech }) => {
    await expectBouncedToMarketing(signedInAsTech, "/reports");
    await expectBouncedToMarketing(signedInAsTech, "/reports/comms");
    await expectNotOfferedReports(signedInAsTech);
  });

  test("the manager seat is bounced from /reports to the marketing site, and never offered it", async ({ signedInAsManager }) => {
    // Managers can open Leads, Invoices and the crew route board; Reports is
    // the one screen that stays owner-only. The bounce is the same defective
    // one a technician gets — see finding 1.
    await expectBouncedToMarketing(signedInAsManager, "/reports");
    await expectBouncedToMarketing(signedInAsManager, "/reports/customer-reports");
    await expectNotOfferedReports(signedInAsManager);
  });
});

test.describe("headline figures vs a REST recount", () => {
  // Each figure is checked twice: on the default 30-day window the page opens
  // with, and again on All Time. The default is what an owner actually sees;
  // All Time removes the window boundary so the second comparison has no
  // clock in it at all.
  //
  // Window: Reports.tsx filters client-side on created_at with
  // isWithinInterval(subDays(now, 30), now), `now` taken when the page first
  // renders. The recount takes its own `now` just before goto, so the two
  // differ by the page load — only a row created in that gap could separate
  // them, and nothing in this spec creates one.

  test("Total Revenue is the net amount collected on every non-void invoice", async ({ signedIn }) => {
    const now = new Date();
    const start = new Date(now.getTime() - 30 * 86_400_000);

    // REST first, then the page. restSelect's first call in a worker navigates
    // to /customers to observe the project URL, which would throw away the
    // report if it ran after goto — and reading first also means the recount
    // cannot see a row the page did not.
    const all = await restSelectAll<InvoiceRow>(signedIn, `invoices?select=${INVOICE_COLS}`);
    const windowed = inWindow(all, start, now);

    await signedIn.goto("/reports");
    await waitForReports(signedIn);

    await expect(kpiValue(signedIn, "Total Revenue")).toHaveText(fmtMoney(totalRevenue(windowed)));

    await signedIn.getByRole("button", { name: /^all time$/i }).click();
    await waitForReports(signedIn);
    await expect(kpiValue(signedIn, "Total Revenue")).toHaveText(fmtMoney(totalRevenue(all)));

    // Anti-vacuity: $0 == $0 proves nothing about the definition. Reported,
    // not failed — an empty tenant is a legitimate state, and the assertion
    // above is still the page's real number against a real recount.
    if (!all.some((i) => (i.amount_paid || 0) > 0)) {
      test.info().annotations.push({ type: "note", description: "no invoice in the tenant has collected money — the revenue recount is trivially $0" });
    }
  });

  test("Outstanding is the unpaid balance on every invoice that is neither paid nor void", async ({ signedIn }) => {
    const now = new Date();
    const start = new Date(now.getTime() - 30 * 86_400_000);

    // REST before goto, for the reason given in the revenue test.
    const all = await restSelectAll<InvoiceRow>(signedIn, `invoices?select=${INVOICE_COLS}`);
    const windowed = inWindow(all, start, now);

    await signedIn.goto("/reports");
    await waitForReports(signedIn);

    await expect(kpiValue(signedIn, "Outstanding")).toHaveText(fmtMoney(totalOutstanding(windowed)));

    await signedIn.getByRole("button", { name: /^all time$/i }).click();
    await waitForReports(signedIn);
    await expect(kpiValue(signedIn, "Outstanding")).toHaveText(fmtMoney(totalOutstanding(all)));

    if (!all.some((i) => !["paid", "void"].includes(i.status))) {
      test.info().annotations.push({ type: "note", description: "no open invoice in the tenant — the outstanding recount is trivially $0" });
    }
  });
});

test.describe("every tab and sub-route mounts clean", () => {
  // The labels in Reports.tsx's `tabs` array, in order. Each one that fetches
  // its own data (Comms, Route GPS, Route Health, Monthly Forecast) is where a
  // renamed column can hide behind a tab nobody clicks in the smoke walk.
  const TABS = [
    "Pipeline", "Forecast", "Subscriptions", "Revenue", "Cash Flow", "Sales Team",
    "Lead Sources", "Technicians", "Customers", "Comms", "Route GPS", "Route Health",
    "Gained vs Lost", "Monthly Forecast", "Chemicals", "Insights", "Comm. vs Res.", "Dashboard",
  ];

  // The tabs that fetch on mount, and the table or function each one asks for.
  // Waiting on that request — not on network idle — is what proves the click
  // mounted the tab, and it is what keeps a cold-starting comms-report inside
  // the walk instead of answering after the assertions have already run.
  const FETCHES: Record<string, string> = {
    "Comms": "comms-report",
    "Route GPS": "visits",
    "Route Health": "route_assignments",
    "Monthly Forecast": "locations",
  };

  test("all eighteen report tabs open with no schema failure and no 5xx", async ({ signedIn }) => {
    test.setTimeout(180_000);
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/reports");
    await waitForReports(signedIn);

    for (const label of TABS) {
      const tab = signedIn.getByRole("button", { name: label, exact: true }).first();
      await expect(tab, `tab "${label}" is missing from the tab bar`).toBeVisible();
      const resource = FETCHES[label];
      const before = resource ? net.forResource(resource).length : 0;
      await tab.click({ timeout: 15_000 });
      if (resource) {
        await expect
          .poll(() => net.forResource(resource).length, {
            timeout: 45_000,
            message: `the ${label} tab never asked for ${resource} — did the click mount it?`,
          })
          .toBeGreaterThan(before);
      }
      await settle(signedIn, 10_000);
    }

    // Route Health mounts the drop-alert and change-log panels; both RPCs on
    // that tab (check_route_stop_drops, run_route_trigger_regression_tests)
    // are behind buttons and must stay there — one of them writes alert rows.
    expect(net.calls.filter((c) => /^rpc\/(check_route_stop_drops|run_route_trigger_regression_tests)/.test(c.resource))).toEqual([]);

    // The Comms tab is the one edge function on this page.
    const comms = net.forResource("comms-report");
    expect(comms.length, "the Comms tab never called comms-report").toBeGreaterThan(0);
    expect(comms.map((c) => c.status).filter((s) => s >= 500), "comms-report answered 5xx").toEqual([]);

    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    expect(net.serverErrors().map((c) => `${c.status} ${c.resource}`)).toEqual([]);
    // Anti-vacuity: a walk that observed nothing passes as loudly as one that
    // observed everything.
    expect(net.calls.length).toBeGreaterThan(20);
  });

  test("/reports/comms calls comms-report and reads messages without a schema error", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/reports/comms");
    await settle(signedIn);

    await expect(signedIn).toHaveURL(/\/reports\/comms/);
    await expect(signedIn.getByRole("heading", { name: /^comms$/i })).toBeVisible({ timeout: 15_000 });

    // Wait for the function itself, not just network idle — it cold-starts.
    await expect
      .poll(() => net.forResource("comms-report").length, { timeout: 30_000, message: "comms-report was never called" })
      .toBeGreaterThan(0);
    const status = net.forResource("comms-report")[0].status;
    expect(status, `comms-report answered ${status}`).toBeLessThan(500);
    if (status < 400) {
      // A working report shows the five KPIs; assert one so a 200 with an
      // empty body cannot pass as a report.
      await expect(signedIn.getByText("Total Calls", { exact: true })).toBeVisible({ timeout: 15_000 });
    } else {
      // A 4xx is acceptable only if the page says so — CommsReportTab renders
      // the error text in place of the report. (403 here would mean the
      // function's own admin/manager check disagrees with the route guard.)
      await expect(signedIn.getByText(/forbidden|unauthorized|not configured|failed/i).first()).toBeVisible();
    }

    await signedIn.getByRole("tab", { name: /^messages$/i }).click();
    await settle(signedIn);
    await expect.poll(() => net.forResource("comm_messages").length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(net.forResource("comm_messages").every((c) => c.status < 400), "comm_messages read failed").toBe(true);
    // Either rows or the empty state — a table with neither is an error path.
    await expect(
      signedIn.getByText(/no messages yet/i).or(signedIn.getByRole("columnheader", { name: /^message$/i })).first(),
    ).toBeVisible();

    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    expect(net.serverErrors().map((c) => `${c.status} ${c.resource}`)).toEqual([]);
  });

  test("/reports/call-intelligence lists reports without a schema error and offers New report", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/reports/call-intelligence");
    await settle(signedIn);

    await expect(signedIn).toHaveURL(/\/reports\/call-intelligence/);
    await expect(signedIn.getByRole("heading", { name: /^call intelligence$/i })).toBeVisible({ timeout: 15_000 });

    const reads = net.forResource("call_intelligence_reports");
    expect(reads.length, "the page never read call_intelligence_reports").toBeGreaterThan(0);
    expect(reads.every((c) => c.status < 400), reads.map((c) => `${c.status} ${(c.body ?? "").slice(0, 120)}`).join("\n")).toBe(true);

    // Empty state or a list; never neither. The "New report" button opens an
    // editor that inserts a row on Save, so it is asserted and left alone.
    await expect(signedIn.getByRole("button", { name: /new report/i })).toBeVisible();
    await expect(
      signedIn.getByText(/no reports yet/i).or(signedIn.locator("[class*='cursor-pointer']").filter({ hasText: /\d{4}/ })).first(),
    ).toBeVisible();

    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    expect(net.serverErrors().map((c) => `${c.status} ${c.resource}`)).toEqual([]);
  });
});

test.describe("customer reports", () => {
  // Send Now (settings tab) and Approve & Send (drafts tab) each live inside a
  // dialog that calls send-visit-report the moment it opens — Preview and
  // Review respectively. Both tests below count those gates and never open
  // them, then assert the function was not called at all. That zero is THE
  // fence on a page whose entire purpose is that call.

  test("the drafts tab lists what is waiting and nothing is sent", async ({ signedIn }) => {
    // The badge on the tab is the page's own count of is_draft rows; the list
    // must agree with the database, not with the badge. Read before goto —
    // see the note in the revenue test.
    const drafts = await restSelectAll<{ id: string }>(signedIn, "customer_report_sends?select=id&is_draft=eq.true");

    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/reports/customer-reports");
    await settle(signedIn);

    await expect(signedIn).toHaveURL(/\/reports\/customer-reports/);
    await expect(signedIn.getByRole("heading", { name: /^customer reports$/i })).toBeVisible({ timeout: 15_000 });

    await signedIn.getByRole("tab", { name: /^drafts/i }).click();
    await settle(signedIn);
    await expect(signedIn.getByRole("heading", { name: /^drafts awaiting approval$/i })).toBeVisible({ timeout: 15_000 });

    const reviews = signedIn.getByRole("button", { name: /^review$/i });
    if (drafts.length === 0) {
      await expect(signedIn.getByText(/no drafts pending/i)).toBeVisible();
      await expect(reviews).toHaveCount(0);
    } else {
      await expect(reviews).toHaveCount(drafts.length);
      await expect(signedIn.getByText(/no drafts pending/i)).toHaveCount(0);
    }

    const sends = net.forResource("customer_report_sends");
    expect(sends.length, "the drafts tab never read customer_report_sends").toBeGreaterThan(0);
    expect(sends.every((c) => c.status < 400), sends.map((c) => `${c.status} ${(c.body ?? "").slice(0, 120)}`).join("\n")).toBe(true);

    expect(net.forResource("send-visit-report"), "send-visit-report was invoked by a read-only walk").toEqual([]);
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    expect(net.serverErrors().map((c) => `${c.status} ${c.resource}`)).toEqual([]);
  });

  test("the settings tab lists eligible pools and nothing is sent", async ({ signedIn }) => {
    // Both reads before goto — see the note in the revenue test.
    const settings = await restSelect(signedIn, "customer_report_settings?select=id&limit=1");
    // Same join the tab uses (customers!inner): a pool with no customer row
    // is not listed, so it must not be expected either.
    const active = await restSelectAll<{ id: string }>(signedIn, "locations?select=id,customers!inner(id)&active=eq.true");

    // CustomerReportsTab renders behind `loading || !settings`, and `settings`
    // is only set when customer_report_settings HAS a row. A tenant that has
    // never saved a template therefore gets a spinner forever — no Eligible
    // Pools list, so no way to opt a pool in, so no way to ever need the
    // template. That is a defect in the tab, not a selector problem here, and
    // it is what the fixture tenant currently shows. Skipping names it; the
    // assertions below are the contract once a row exists.
    test.skip(
      settings.length === 0,
      "customer_report_settings has no row for this tenant, and CustomerReportsTab spins forever without one (render gate `loading || !settings`). Save a template once, or fix the gate, to enable this test.",
    );

    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/reports/customer-reports");
    await settle(signedIn);
    await expect(signedIn.getByRole("heading", { name: /^customer reports$/i })).toBeVisible({ timeout: 15_000 });

    await expect(signedIn.getByRole("heading", { name: /^eligible pools$/i })).toBeVisible({ timeout: 20_000 });
    await expect(signedIn.getByRole("heading", { name: /^recent reports sent$/i })).toBeVisible();
    for (const table of ["customer_report_settings", "locations", "customer_report_sends"]) {
      const calls = net.forResource(table);
      expect(calls.length, `the tab never read ${table}`).toBeGreaterThan(0);
      expect(calls.every((c) => c.status < 400), `${table} read failed`).toBe(true);
    }

    // Every listed pool carries the Preview that gates Send Now. Counted, not
    // clicked — Preview itself calls send-visit-report (preview: true).
    const previews = signedIn.getByRole("button", { name: /^preview$/i });
    if (active.length === 0) {
      await expect(signedIn.getByText(/no pools match/i)).toBeVisible();
    } else {
      await expect(previews).toHaveCount(active.length);
    }

    expect(net.forResource("send-visit-report"), "send-visit-report was invoked by a read-only walk").toEqual([]);
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    expect(net.serverErrors().map((c) => `${c.status} ${c.resource}`)).toEqual([]);
  });
});

test.describe("export", () => {
  test("Export Report offers every report type and the confirm builds a CSV", async ({ signedIn }) => {
    // 700px: below md (768) so MobileHeader — the only home of the Export
    // button — renders, and above sm (640) so its label is not `hidden`. See
    // finding 3; on the mobile project this is a no-op in spirit.
    await signedIn.setViewportSize({ width: 700, height: 900 });
    await signedIn.goto("/reports");
    await waitForReports(signedIn);

    await signedIn.getByRole("button", { name: /^export$/i }).click();
    const dialog = signedIn.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: /export report/i })).toBeVisible();

    // Every report type the dialog can build, by name. A type that disappears
    // from this list silently disappears from what an owner can export.
    for (const label of [
      "Visits Report", "Jobs Report", "Technician Performance", "Customer List", "Locations Report",
      "Chemical Readings", "Work Orders Report", "Quotes Report", "Invoices Report",
    ]) {
      await expect(dialog.getByRole("button", { name: label, exact: true })).toBeVisible();
    }
    await expect(dialog.getByRole("combobox")).toContainText(/last 30 days/i);

    // Pick a type other than the default, so the filename proves the selection
    // reached handleExportReport rather than the dialog's initial state.
    await dialog.getByRole("button", { name: "Invoices Report", exact: true }).click();

    // exportCSV clicks a blob: anchor with a download attribute. Playwright
    // surfaces that as a download event — the file itself is never opened,
    // only its name is checked, so this stays real without touching disk.
    const download = signedIn.waitForEvent("download", { timeout: 15_000 });
    await dialog.getByRole("button", { name: /export csv/i }).click();
    await expect(dialog).toBeHidden();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^invoices_report_\d{4}-\d{2}-\d{2}\.csv$/);
  });
});
