import type { Browser, Locator, Page } from "@playwright/test";
import { test, expect, getCreds, login } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";
import { openFirstRow, detailUrl } from "./fixtures/nav";
import { restSelect, restWrite } from "./fixtures/api";

/**
 * Jobs: the list, the detail page, creating one, the payroll clock, notes,
 * the More menu, and what a technician actually sees.
 *
 * The Jobs area was rebuilt in db1f61c — JobDetail.tsx now composes five
 * components (JobOverviewHeader, JobInsightsRail, JobProductService,
 * JobCostTracking, JobScheduleBilling) and two brand-new tables arrived with
 * it: public.job_time_entries and public.job_notes. Nothing in the suite
 * covered any of it; jobs were only ever touched incidentally by
 * workflow.spec.ts on its way to an invoice.
 *
 * Three things shape every locator below, and all three have already cost
 * other specs a silent green run:
 *
 * 1. THE DESKTOP AND MOBILE TREES ARE BOTH MOUNTED AT EVERY VIEWPORT. Four of
 *    the five components render a `hidden md:block` table AND a `md:hidden`
 *    card stack, and JobDetail mounts JobInsightsRail twice (`lg:hidden`
 *    inline, `hidden lg:block` as the rail). So "Notes", "Add note", every
 *    note body, both "More" buttons and both status controls resolve to TWO
 *    nodes. `.first()` is the wrong fix — on a phone it picks the CSS-hidden
 *    desktop copy and the assertion then passes against markup no one can see.
 *    Everything here goes through `vis()`, which filters to what is actually
 *    on screen, and only then takes `.first()`.
 *
 * 2. THERE IS NOT ONE data-testid IN THE JOBS AREA. Every selector below is a
 *    role, an accessible name, or copy a person can read. No source file was
 *    modified to make these tests possible.
 *
 * 3. LISTS HAVE NO ANCHORS. `/jobs` navigates from an onClick on a `<tr>` and
 *    from a mobile `<button class="w-full text-left">`, so rows are opened
 *    with `openFirstRow()` rather than an href selector.
 *
 * Two tests here are expected to FAIL against the current build, and they are
 * the most valuable thing in the file — see "the list and the detail page
 * disagree…" and "the Requires Invoicing counter…". src/pages/Jobs.tsx was NOT
 * part of the rebuild and is still written against status literals that are not
 * in the `job_status` enum (`pending`, `completed`, `on_hold`; the enum is
 * unscheduled | scheduled | in_progress | complete | invoiced | cancelled).
 * The consequence is silent on the network — the bad literals are only ever
 * compared client-side, so `schemaFailures()` stays empty while 183 of this
 * tenant's 298 jobs render the label "Pending". Only a DOM assertion catches
 * it. They are written as assertions on what a user sees, not as tests of the
 * bug, so they will go green the moment Jobs.tsx uses the real enum.
 *
 * Nothing seeded is mutated. The tests read the 298 fixture jobs, and create
 * only their own job, their own note and their own time entry — each registered
 * for deletion the instant it exists.
 */

/* ── Locator plumbing ─────────────────────────────────────────────────────── */

/**
 * The one rule that makes a jobs locator honest: only what is on screen.
 *
 * Not `.first()` on its own. The desktop copy is always first in the DOM, so
 * `.first()` on a phone silently asserts against a `hidden md:block` subtree.
 */
const vis = (locator: Locator): Locator => locator.filter({ visible: true });

/** Pixel 7 is 412px wide; Tailwind's `md` is 768 and `lg` is 1024. */
function isPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 768;
}

/**
 * The value half of a label/value pair.
 *
 * Both `DetailRow` (JobOverviewHeader) and `TotalsRow` (JobProductService)
 * render `<span>{label}</span><span>{value}</span>`, so one helper reads
 * "Job Stage", "Marked closed", "Subtotal" and "Total price" alike.
 */
function fieldValue(page: Page, label: string): Locator {
  return vis(page.getByText(label, { exact: true }))
    .first()
    .locator("xpath=following-sibling::span[1]");
}

/** Integer cents rendered the way src/lib/money.ts renders them. */
const money = (cents: number): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

/**
 * What the "First visit" stat must read for a job with no visit rows.
 *
 * Mirrors src/lib/date-only.ts: a "YYYY-MM-DD" is anchored at LOCAL noon so it
 * cannot slide a day west of UTC, then formatted "MMM d, yyyy". Reproduced here
 * rather than imported so the test still fails if date-only.ts starts shifting
 * dates again — importing the implementation would make the assertion agree
 * with the bug.
 */
function expectedFirstVisit(scheduledDate: string | null): string {
  if (!scheduledDate) return "Not scheduled";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(scheduledDate.trim());
  if (!m) return "Not scheduled";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
  const month = new Intl.DateTimeFormat("en-US", { month: "short" }).format(d);
  return `${month} ${d.getDate()}, ${d.getFullYear()}`;
}

/** Waits for the job page to be past its bare, textless loading spinner. */
async function jobPageReady(page: Page): Promise<void> {
  // "Job Stage" is in the details grid, which renders for every role and both
  // layouts, and is absent from the loading, not-found and read-failed screens.
  await expect(vis(page.getByText("Job Stage", { exact: true })).first()).toBeVisible({
    timeout: 20_000,
  });
}

/**
 * Type into whichever search field this viewport actually has.
 *
 * Desktop's placeholder is "Search jobs..." with three dots; the phone's is
 * "Search jobs…" with U+2026, and it does not exist until the header's Search
 * toggle is pressed. Two strings for one field.
 */
async function searchJobs(page: Page, text: string): Promise<void> {
  const desktop = vis(page.getByPlaceholder("Search jobs...", { exact: true }));
  if ((await desktop.count()) > 0) {
    await desktop.first().fill(text);
    return;
  }
  await vis(page.getByRole("button", { name: "Search" })).first().click();
  await vis(page.getByPlaceholder("Search jobs…", { exact: true })).first().fill(text);
}

/**
 * Apply a status filter the way each viewport offers it.
 *
 * Phone: a chip row whose buttons read "Scheduled73". Desktop: a popover
 * behind the "Status" pill whose options read "Scheduled (73)". The desktop
 * pill is a `<div>` with no role, so it is reached by its own visible copy —
 * the only other exact "Status" on the page is the table's sort header, which
 * comes later in the DOM.
 */
async function filterByStatus(page: Page, label: string): Promise<void> {
  const chip = vis(page.locator("button").filter({ hasText: new RegExp(`^${label}\\s*\\d+$`) }));
  if ((await chip.count()) > 0) {
    await chip.first().click();
    return;
  }
  await vis(page.getByText("Status", { exact: true })).first().click();
  await vis(page.getByRole("button").filter({ hasText: new RegExp(`^${label} \\(\\d+\\)$`) }))
    .first()
    .click();
}

/* ── Row shapes ───────────────────────────────────────────────────────────── */

interface JobRow {
  id: string;
  job_number: number | null;
  title: string;
  status: string;
  scheduled_date: string | null;
  description: string | null;
  quote_id: string | null;
  estimated_cost: number | null;
}

interface QuoteRow {
  id: string;
  quote_number: number | null;
  subtotal_cents: number;
  amount_total: number;
}

interface TimeEntryRow {
  id: string;
  agent_id: string;
  job_id: string;
  started_at: string;
  ended_at: string | null;
  duration_minutes: number | null;
}

const JOB_COLUMNS =
  "id,job_number,title,status,scheduled_date,description,quote_id,estimated_cost";

/** Jobs the fixture tenant holds, newest job_number last. Never mutated. */
async function fetchJobs(page: Page, filter = ""): Promise<JobRow[]> {
  return (await restSelect(
    page,
    `jobs?select=${JOB_COLUMNS}&deleted_at=is.null${filter}&order=job_number.asc`,
  )) as JobRow[];
}

/** Job ids that already carry an invoice — the "Requires Invoicing" divisor. */
async function invoicedJobIds(page: Page): Promise<Set<string>> {
  const rows = (await restSelect(page, "invoices?select=job_id&job_id=not.is.null")) as Array<{
    job_id: string;
  }>;
  return new Set(rows.map((r) => r.job_id));
}

/**
 * Run something as the owner in a context of its own.
 *
 * The technician tests need this: `job_time_entries` DELETE is restricted to
 * owner/dispatcher/office, so a tech genuinely cannot remove the row their own
 * clock-in created. `signedIn` cannot be borrowed for the teardown either —
 * every auth fixture extends the SAME `page`, so asking for both in one test
 * would log the second account in over the first.
 *
 * `browser.newContext()` does not inherit the project's `use` options, so
 * baseURL is passed through explicitly or `page.goto("/auth")` has nothing to
 * resolve against.
 */
async function asOwner<T>(
  browser: Browser,
  baseURL: string | undefined,
  fn: (page: Page) => Promise<T>,
): Promise<T> {
  const context = await browser.newContext({ baseURL });
  try {
    const page = await context.newPage();
    await login(page, getCreds("owner"));
    return await fn(page);
  } finally {
    await context.close();
  }
}

/* ── Cleanup ──────────────────────────────────────────────────────────────── */

/**
 * Rows to remove after the current test, newest first.
 *
 * Registered the instant a row exists rather than at the end of a block: a
 * throw halfway through setup otherwise strands a job in the tenant forever, a
 * fresh one on every failing run. Draining reversed gives children-before-
 * parents for free.
 */
let trash: string[] = [];
const disposeAfter = (path: string) => trash.push(path);

async function drain(page: Page): Promise<void> {
  const paths = [...trash].reverse();
  trash = [];
  const stuck: string[] = [];
  for (const path of paths) {
    const res = await restWrite(page, "DELETE", path).catch((e) => ({
      status: 599,
      json: null,
      text: String(e),
    }));
    if (res.status >= 300) stuck.push(`${path} → ${res.status} ${res.text.slice(0, 160)}`);
  }
  expect(stuck, `cleanup failed:\n${stuck.join("\n")}`).toEqual([]);
}

const tag = (prefix: string) => `${prefix}-${Date.now().toString(36)}`;

/**
 * Create a job in a state the fixture tenant does not happen to hold.
 *
 * Two list tests need a job with a UNIQUE title in a specific status, and the
 * 298 seeded jobs cannot supply one: every future-dated `complete` job shares
 * its title with another, and not one `cancelled` job is uniquely titled. Both
 * tests used to skip on that, which is the worst possible outcome — the status
 * assertions they exist for never ran, and the file reported green while the
 * mislabelling went unmentioned.
 *
 * Seeding through the user's own session keeps the row inside the tenant fence
 * (`company_id` defaults to `auth_company_id()`), and the caller registers it
 * with `disposeAfter` immediately so a mid-test throw cannot strand it.
 */
async function seedJob(
  page: Page,
  status: string,
  extra: Record<string, unknown> = {},
): Promise<JobRow> {
  const [customer] = (await restSelect(
    page,
    "customers?select=id&status=eq.active&limit=1",
  )) as Array<{ id: string }>;
  expect(customer, "no active customer to hang a seeded job on").toBeTruthy();

  const res = await restWrite(page, "POST", `jobs?select=${JOB_COLUMNS}`, {
    title: tag(`E2E-${status.toUpperCase()}`),
    customer_id: customer.id,
    status,
    ...extra,
  });
  expect(
    res.status,
    `could not seed a "${status}" job: ${res.status} ${res.text.slice(0, 200)}`,
  ).toBeLessThan(300);
  const row = (res.json as JobRow[])[0];
  disposeAfter(`jobs?id=eq.${row.id}`);
  return row;
}

/**
 * Wait for the app's own write while `submit` runs.
 *
 * Registered BEFORE the click on purpose: NetworkWatcher drains failure bodies
 * asynchronously, so a POST that 400s can still be in flight when networkidle
 * reports settled — which reads as "the form never submitted" and hides the
 * real error.
 */
async function capturePost(
  page: Page,
  table: string,
  submit: () => Promise<void>,
): Promise<{ status: number; body: string } | null> {
  const pending = page
    .waitForResponse(
      (r) =>
        r.request().method() === "POST" && new RegExp(`/rest/v1/${table}(\\?|$)`).test(r.url()),
      { timeout: 20_000 },
    )
    .catch(() => null);
  await submit();
  const res = await pending;
  return res ? { status: res.status(), body: await res.text().catch(() => "") } : null;
}

/* ══════════════════════════════════════════════════════════════════════════
 * 1. The list
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("jobs list", () => {
  // Only the status-agreement test seeds anything here, and `drain` is a no-op
  // on an empty trash — but it is registered for the whole block so a row can
  // never outlive the test that made it.
  test.afterEach(async ({ signedIn }) => {
    await drain(signedIn);
  });

  test("loads, shows the tenant's jobs, and a row opens the job", async ({ signedIn }) => {
    // REST first, then the screen: api.ts navigates to /customers the first
    // time it resolves the project URL, which would yank the page out from
    // under a mid-flow assertion.
    const jobs = await fetchJobs(signedIn);
    if (jobs.length === 0) test.skip(true, "No jobs on this account");

    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/jobs");
    await settle(signedIn);

    await expect(vis(signedIn.getByRole("heading", { name: "Jobs", level: 1 })).first()).toBeVisible();

    // The page must actually ask for jobs. A list that renders its empty state
    // because the query never fired looks identical to a tenant with no work.
    expect(net.calls.map((c) => c.resource), "no jobs query was made").toContain("jobs");
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    expect(net.serverErrors().map((c) => `${c.status} ${c.resource}`)).toEqual([]);

    // Rows carry an onClick and no href, on both layouts.
    const opened = await openFirstRow(signedIn, "/jobs", detailUrl("jobs"));
    expect(opened, "clicking a job row did not open a job").not.toBeNull();
    expect(jobs.map((j) => j.id)).toContain(opened);

    await jobPageReady(signedIn);
  });

  test("search narrows the list to the job you typed", async ({ signedIn }) => {
    const jobs = await fetchJobs(signedIn);
    // A title that appears exactly once, so "one row is left" is unambiguous.
    const counts = new Map<string, number>();
    for (const j of jobs) counts.set(j.title, (counts.get(j.title) ?? 0) + 1);
    const unique = jobs.find((j) => counts.get(j.title) === 1);
    const other = jobs.find(
      (j) => j.title !== unique?.title && !j.title.includes(unique?.title ?? " "),
    );
    if (!unique || !other) test.skip(true, "No two distinctly-titled jobs on this account");

    await signedIn.goto("/jobs");
    await settle(signedIn);

    await searchJobs(signedIn, unique!.title);

    await expect(vis(signedIn.getByText(unique!.title, { exact: true })).first()).toBeVisible();
    await expect(vis(signedIn.getByText(other!.title, { exact: true }))).toHaveCount(0);
  });

  test("the status filter keeps scheduled work and drops the rest", async ({ signedIn }) => {
    const jobs = await fetchJobs(signedIn);
    const counts = new Map<string, number>();
    for (const j of jobs) counts.set(j.title, (counts.get(j.title) ?? 0) + 1);
    // Not one of this tenant's 16 cancelled jobs has a title of its own, so the
    // one it needs is created here rather than skipping the whole test.
    const scheduled =
      jobs.find((j) => j.status === "scheduled" && counts.get(j.title) === 1) ??
      (await seedJob(signedIn, "scheduled", {
        scheduled_date: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
      }));
    const cancelled =
      jobs.find((j) => j.status === "cancelled" && counts.get(j.title) === 1) ??
      (await seedJob(signedIn, "cancelled"));

    await signedIn.goto("/jobs");
    await settle(signedIn);
    await filterByStatus(signedIn, "Scheduled");

    // Search is combined with the filter deliberately: 73 jobs are scheduled
    // and the list paginates as you scroll, so "is my job on screen" is only a
    // fair question once the search has reduced it to one.
    await searchJobs(signedIn, scheduled!.title);
    await expect(vis(signedIn.getByText(scheduled!.title, { exact: true })).first()).toBeVisible();

    const box = vis(signedIn.getByPlaceholder(/^Search jobs(\.\.\.|…)$/)).first();
    await box.fill(cancelled!.title);

    // A cancelled job must not survive the Scheduled filter, whatever its name.
    await expect(vis(signedIn.getByText(cancelled!.title, { exact: true }))).toHaveCount(0);
    await expect(vis(signedIn.getByText(/No jobs (found|yet)/)).first()).toBeVisible();
  });

  test("the list and the detail page agree on what a job's status is called", async ({
    signedIn,
  }) => {
    // The cheapest catch for the Jobs.tsx status-vocabulary drift. `statusConfig`
    // is keyed pending | scheduled | in_progress | completed | cancelled |
    // on_hold and the row renderer falls back to `statusConfig.pending`, so a
    // job whose real status is `complete`, `invoiced` or `unscheduled` is
    // labelled "Pending" here and "Completed" / "Invoiced" / "Unscheduled" on
    // its own page. One job, two names, two screens.
    //
    // A complete job with a FUTURE date is used so the list's "Late" override
    // (`late ? "Late" : sc.label`) cannot fire and mask the label under test.
    //
    // This tenant holds no such job: 14 of its 76 complete jobs are
    // future-dated, and every one of them shares its title with another job, so
    // "one row is left after the search" is not true for any of them. The test
    // used to skip on that — which is the worst outcome, because it is the only
    // test that puts a name to the mislabelling. So it seeds its OWN, removed
    // in afterEach like every other row this file creates.
    const jobs = await fetchJobs(signedIn);
    const counts = new Map<string, number>();
    for (const j of jobs) counts.set(j.title, (counts.get(j.title) ?? 0) + 1);
    const today = new Date().toISOString().slice(0, 10);
    let job = jobs.find(
      (j) =>
        j.status === "complete" &&
        !!j.scheduled_date &&
        j.scheduled_date > today &&
        counts.get(j.title) === 1,
    ) as JobRow | undefined;

    if (!job) {
      job = await seedJob(signedIn, "complete", {
        scheduled_date: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
      });
    }

    await signedIn.goto("/jobs");
    await settle(signedIn);
    await searchJobs(signedIn, job!.title);
    await expect(vis(signedIn.getByText(job!.title, { exact: true })).first()).toBeVisible();

    // "Pending" is not a member of the job_status enum. Nothing in this app can
    // legitimately be in that state, so seeing the word on a filtered list of
    // one complete job means the row is being mislabelled.
    await expect(
      vis(signedIn.getByText("Pending", { exact: true })),
      `the list calls job #${job!.job_number} "Pending", but its status is "${job!.status}" ` +
        `and its own page calls it "Completed" — src/pages/Jobs.tsx statusConfig is keyed on ` +
        `literals that are not in the job_status enum`,
    ).toHaveCount(0);
    await expect(vis(signedIn.getByText("Completed", { exact: true })).first()).toBeVisible();

    await signedIn.goto(`/jobs/${job!.id}`);
    await jobPageReady(signedIn);
    await expect(fieldValue(signedIn, "Job Stage")).toHaveText("Completed");
  });

  test("the Requires Invoicing counter counts the jobs that need invoicing", async ({
    signedIn,
  }) => {
    test.skip(
      isPhone(signedIn),
      "The Overview card is `hidden md:block`; the same counter is asserted in the chromium project",
    );

    const jobs = await fetchJobs(signedIn);
    const invoiced = await invoicedJobIds(signedIn);
    // What the card claims to show: finished work that has not been billed.
    const needInvoicing = jobs.filter((j) => j.status === "complete" && !invoiced.has(j.id)).length;

    await signedIn.goto("/jobs");
    await settle(signedIn);

    // The card renders "Requires Invoicing (—)" while the invoices query is in
    // flight, so wait for a number before reading it.
    const counter = vis(signedIn.getByText(/^Requires Invoicing \((\d+|—)\)$/)).first();
    await expect(counter).toBeVisible();
    await expect(counter).toHaveText(/^Requires Invoicing \(\d+\)$/);

    await expect(
      counter,
      `${needInvoicing} complete jobs have no invoice. Jobs.tsx tests ` +
        `\`j.status === "completed"\`, which no row can ever equal — the enum member ` +
        `is "complete" — so this counter and the "Requires Invoicing" filter are ` +
        `permanently zero while JobDetail shows the "Requires Invoicing" pill on the ` +
        `very same jobs.`,
    ).toHaveText(`Requires Invoicing (${needInvoicing})`);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 2. Detail — a job that has a linked quote
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("job detail, populated", () => {
  test("renders the header, the client, the job facts and the priced line items", async ({
    signedIn,
  }) => {
    const quoted = await fetchJobs(signedIn, "&quote_id=not.is.null");
    if (quoted.length === 0) test.skip(true, "No job on this account is linked to a quote");

    // Take the first quoted job that actually has line items — a quote with no
    // lines renders the same empty sentence as a job with no quote, which is a
    // different case and has its own test below.
    let job: JobRow | null = null;
    let quote: QuoteRow | null = null;
    let lineCount = 0;
    for (const candidate of quoted.slice(0, 5)) {
      const items = (await restSelect(
        signedIn,
        `quote_line_items?select=id&quote_id=eq.${candidate.quote_id}`,
      )) as unknown[];
      if (items.length === 0) continue;
      const [q] = (await restSelect(
        signedIn,
        `quotes?select=id,quote_number,subtotal_cents,amount_total&id=eq.${candidate.quote_id}`,
      )) as QuoteRow[];
      if (!q) continue;
      job = candidate;
      quote = q;
      lineCount = items.length;
      break;
    }
    if (!job || !quote) test.skip(true, "No quoted job on this account has line items");

    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto(`/jobs/${job!.id}`);
    await jobPageReady(signedIn);

    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);

    // A failed read must never be mistaken for this screen.
    await expect(signedIn.getByText("Couldn't load this job")).toHaveCount(0);
    await expect(signedIn.getByText("Job not found")).toHaveCount(0);

    // Header: the title is in the desktop sticky bar and in the MobileHeader
    // subtitle, so only one of the two is ever on screen.
    await expect(vis(signedIn.getByText(job!.title, { exact: true })).first()).toBeVisible();

    // Job facts. These labels are the stable contract of the details grid.
    await expect(fieldValue(signedIn, "Job #")).toHaveText(
      job!.job_number === null ? "—" : `#${job!.job_number}`,
    );
    await expect(fieldValue(signedIn, "Job Stage")).not.toBeEmpty();
    // Static product copy — single bill only, no column and no control.
    await expect(fieldValue(signedIn, "Billing frequency")).toHaveText("Single bill");

    // The quote link is a real anchor (react-router `<Link>`), unlike list rows.
    await expect(
      vis(signedIn.getByRole("link", { name: /Quote #\d+|View quote/ })).first(),
    ).toHaveAttribute("href", `/quotes/${job!.quote_id}`);

    // The client card. "No Client" is the fallback and must not be what shows
    // on a job that has one.
    await expect(vis(signedIn.getByText("Property Address", { exact: true })).first()).toBeVisible();

    // Product / Service. A job with quote lines never shows the empty sentence.
    await expect(vis(signedIn.getByRole("heading", { name: "Product / Service" })).first()).toBeVisible();
    await expect(signedIn.getByText("No line items on this job.")).toHaveCount(0);

    if (!isPhone(signedIn)) {
      // company_settings.show_costs is unset on this tenant and the app
      // defaults it to true, so the cost column is part of the desktop table.
      await expect(vis(signedIn.getByText("UNIT COST", { exact: true })).first()).toBeVisible();
      await expect(vis(signedIn.getByText("UNIT PRICE", { exact: true })).first()).toBeVisible();
      const rows = vis(signedIn.locator("table tbody tr"));
      expect(await rows.count(), "the quote's line items did not reach the table").toBeGreaterThanOrEqual(
        lineCount,
      );
    }

    // The totals block is read off the quote header rows, not summed from the
    // column above — optional lines are shown but excluded from the subtotal,
    // so the visible column deliberately does not add up to this.
    await expect(fieldValue(signedIn, "Subtotal")).toHaveText(money(quote!.subtotal_cents));
    await expect(fieldValue(signedIn, "Total price")).toHaveText(money(quote!.amount_total));
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 3. Detail — the common case: no quote, no visits, no invoices
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("job detail, empty", () => {
  test("renders every empty state and nothing crashes", async ({ signedIn }) => {
    // 277 of this tenant's 298 jobs have no quote. This is the common path and
    // the likeliest regression, and each section's empty copy is deliberately
    // its own sentence — "nothing here", "the read broke" and "this table is
    // not migrated yet" are three different screens in this codebase.
    const invoiced = await invoicedJobIds(signedIn);
    const candidates = await fetchJobs(
      signedIn,
      "&quote_id=is.null&estimated_cost=gt.0&status=not.in.(complete,cancelled)",
    );
    let job: JobRow | null = null;
    for (const candidate of candidates.slice(0, 10)) {
      if (invoiced.has(candidate.id)) continue;
      const visits = (await restSelect(
        signedIn,
        `visits?select=id&job_id=eq.${candidate.id}`,
      )) as unknown[];
      if (visits.length > 0) continue;
      const expenses = (await restSelect(
        signedIn,
        `expenses?select=id&job_id=eq.${candidate.id}`,
      )) as unknown[];
      if (expenses.length > 0) continue;
      job = candidate;
      break;
    }
    if (!job) test.skip(true, "No job on this account is free of quote, visits, invoices and expenses");

    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto(`/jobs/${job!.id}`);
    await jobPageReady(signedIn);

    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    expect(net.serverErrors().map((c) => `${c.status} ${c.resource}`)).toEqual([]);

    // None of the seven inline read-failure states may be showing. An empty
    // list and a failed read looking alike is the defining bug class here.
    for (const failure of [
      "Couldn't load this job",
      "Couldn't load line items",
      "Couldn't load time entries",
      "Couldn't load expenses",
      "Couldn't load visits",
      "Couldn't load invoices",
      "Couldn't load notes",
      "Couldn't load the team for this job.",
    ]) {
      await expect(signedIn.getByText(failure), `${failure} is on screen`).toHaveCount(0);
    }

    // Line items: priced but never itemised. The empty sentence and ONE
    // synthetic row appear TOGETHER — "empty ⇒ no rows" is not the rule here.
    await expect(vis(signedIn.getByText("No line items on this job.")).first()).toBeVisible();
    await expect(
      vis(signedIn.getByText("From this job's estimate — no itemised lines exist.")).first(),
    ).toBeVisible();

    // Labour, expenses, visits, invoices, notes — each its own sentence.
    await expect(
      vis(signedIn.getByText("Time tracked to this job will show here.")).first(),
    ).toBeVisible();
    await expect(
      vis(signedIn.getByText("Track all expenses for this job in one place.")).first(),
    ).toBeVisible();
    await expect(vis(signedIn.getByText("No visits scheduled for this job.")).first()).toBeVisible();
    await expect(vis(signedIn.getByText("No invoices for this job yet.")).first()).toBeVisible();
    await expect(
      vis(signedIn.getByText("Leave an internal note for yourself or a team member")).first(),
    ).toBeVisible();

    // The Labor footer total lives INSIDE the non-empty branch, so an empty job
    // must not show it at all.
    await expect(signedIn.getByText(/^Total: \d+h \d+m$/)).toHaveCount(0);

    // Header stats still render real answers rather than blanks.
    //
    // "First visit" is NOT "the job has no visits ⇒ Not scheduled". JobDetail's
    // firstVisitDate is `visits[0].scheduled_date ?? job.scheduled_date`, so a
    // job with no visit rows but a date of its own still shows that date — and
    // most of the jobs this test can pick have one. Asserting the fallback
    // itself is the honest check; "Not scheduled" is only correct for a job
    // that carries no date anywhere.
    await expect(vis(signedIn.getByText("First visit", { exact: true })).first()).toBeVisible();
    await expect(
      vis(signedIn.getByText(expectedFirstVisit(job!.scheduled_date), { exact: true })).first(),
      `First visit should read the job's own scheduled_date (${job!.scheduled_date}) ` +
        `when the job has no visit rows`,
    ).toBeVisible();
    await expect(vis(signedIn.getByText("Set per visit", { exact: true })).first()).toBeVisible();

    // Details grid: the em dash is the honest answer for a job with no quote,
    // and every demo job has a null created_by.
    await expect(fieldValue(signedIn, "From Quote")).toHaveText("—");
    await expect(fieldValue(signedIn, "Salesperson")).toHaveText("Unassigned");
    await expect(fieldValue(signedIn, "Marked closed")).toHaveText("No");

    // Money that is unknown renders an em dash, never $0.00 — a rendered zero
    // cost is indistinguishable from a genuinely free job.
    await expect(fieldValue(signedIn, "Total cost")).toHaveText("—");
    await expect(vis(signedIn.getByText("No cost is tracked on this job.")).first()).toBeVisible();

    // The margin card says so too, and shows a dash rather than a flattering 0%.
    await expect(vis(signedIn.getByRole("heading", { name: "Profit margin" })).first()).toBeVisible();
    await expect(vis(signedIn.getByText("Cost not tracked on this job")).first()).toBeVisible();
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 4. Creating a job
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("creating a job", () => {
  test.afterEach(async ({ signedIn }) => {
    await drain(signedIn);
  });

  test("the form saves a one-off job, and offers no recurring option", async ({ signedIn }) => {
    test.setTimeout(90_000);

    const customers = (await restSelect(
      signedIn,
      "customers?select=id,name&status=eq.active&order=name.asc&limit=1",
    )) as Array<{ id: string; name: string }>;
    if (customers.length === 0) test.skip(true, "No active customer to book a job for");
    const customer = customers[0];

    const title = tag("E2E-JOB");

    await signedIn.goto("/jobs/new");
    await settle(signedIn);

    // React Router ranks static segments above dynamic ones, so /jobs/new wins
    // over /jobs/:id even though it is declared second. Worth pinning: the
    // route order looks wrong at a glance.
    await expect(signedIn).toHaveURL(/\/jobs\/new$/);
    await expect(vis(signedIn.getByRole("heading", { name: "New Job" })).first()).toBeVisible();

    // Jobs are one-off only. There is no one-off/recurring switch, no
    // frequency picker, and no repeat control anywhere on this form — dropping
    // the sub-type would silently rewrite a legacy weekly_maintenance job to
    // "service_call" the first time anyone saved it, which is why the field
    // survives in state while the CONTROL is gone.
    await expect(signedIn.getByText(/recurring/i)).toHaveCount(0);
    await expect(signedIn.getByText(/\brepeats?\b/i)).toHaveCount(0);
    await expect(signedIn.getByRole("combobox", { name: /frequency|recurring|repeat/i })).toHaveCount(0);
    await expect(signedIn.getByRole("checkbox", { name: /frequency|recurring|repeat/i })).toHaveCount(0);
    await expect(signedIn.getByLabel(/frequency/i)).toHaveCount(0);

    await vis(signedIn.getByPlaceholder("Title", { exact: true })).first().fill(title);

    // The client picker is a CustomerCombobox: a `<Button role="combobox">`
    // whose placeholder lives in a child `<span>`.
    //
    // NOT `getByRole("combobox", { name: "Select a client" })`. `combobox` is
    // not a name-from-content role, and CustomerCombobox sets no aria-label, so
    // that trigger has NO accessible name at all and the role+name query matches
    // nothing. Filtering on the visible text is what a sighted user actually
    // goes by. (The missing label is a real accessibility gap in
    // src/components/CustomerCombobox.tsx — reported separately, not papered
    // over by adding an aria-label to make this line work.)
    await vis(signedIn.getByRole("combobox").filter({ hasText: "Select a client" }))
      .first()
      .click();
    await signedIn.getByPlaceholder("Type to search...").fill(customer.name);
    await vis(signedIn.getByRole("button").filter({ hasText: customer.name })).first().click();

    const post = await capturePost(signedIn, "jobs", async () => {
      await vis(signedIn.getByRole("button", { name: "Save Job" })).first().click();
    });
    await settle(signedIn);

    expect(post, "the form never POSTed to jobs — a validation guard blocked it").not.toBeNull();
    expect(
      post!.status,
      `POST /jobs was rejected — see JobCreate.tsx handleSave:\n  ${post!.body.slice(0, 300)}`,
    ).toBeLessThan(300);

    // Create navigates back to the LIST, not to the new job. Edit is the one
    // that lands on /jobs/:id.
    await expect(signedIn).toHaveURL(/\/jobs$/);

    const rows = (await restSelect(
      signedIn,
      `jobs?select=${JOB_COLUMNS},customer_id,job_type&title=eq.${encodeURIComponent(title)}`,
    )) as Array<JobRow & { customer_id: string | null; job_type: string }>;
    expect(rows.length, "the job did not land in the database").toBe(1);
    disposeAfter(`jobs?id=eq.${rows[0].id}`);

    expect(rows[0].customer_id).toBe(customer.id);

    // Status is DERIVED, not chosen: JobCreate handleSave writes
    // `finalDate ? "scheduled" : "unscheduled"`, and the Schedule block's Start
    // date is pre-filled with today. So an untouched form books the job for
    // today and saves it "scheduled" — asserting "unscheduled" here would be
    // asserting the form's Schedule section does not exist. The pairing is the
    // real contract, and it is asserted as a pairing so a future change that
    // stops pre-filling the date fails loudly instead of drifting.
    const localToday = new Date();
    const todayStr = `${localToday.getFullYear()}-${String(localToday.getMonth() + 1).padStart(2, "0")}-${String(localToday.getDate()).padStart(2, "0")}`;
    expect(
      rows[0].scheduled_date,
      "the Schedule block's pre-filled Start date did not reach the job",
    ).toBe(todayStr);
    // Both are enum members written as bare literals by the client. Anything
    // else is a 22P02 and the job vanishes from every filtered list.
    expect(rows[0].status).toBe("scheduled");
    expect(rows[0].job_type).toBe("service_call");

    // It appears in the list the form just returned to.
    await searchJobs(signedIn, title);
    await expect(vis(signedIn.getByText(title, { exact: true })).first()).toBeVisible();

    // And it opens.
    await signedIn.goto(`/jobs/${rows[0].id}`);
    await jobPageReady(signedIn);
    await expect(fieldValue(signedIn, "Job Stage")).toHaveText("Scheduled");
    await expect(vis(signedIn.getByText(title, { exact: true })).first()).toBeVisible();

    // jobs.description is assembled from the line-item descriptions, and there
    // were none — so the whole Description card is omitted rather than
    // rendered empty.
    await expect(signedIn.getByText("Description", { exact: true })).toHaveCount(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 5. The payroll clock, as a technician
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("technician time clock", () => {
  /** Time entries this spec created. A tech cannot delete one; the owner can. */
  let entryIds: string[] = [];

  test.afterEach(async ({ browser, baseURL }) => {
    const ids = [...entryIds];
    entryIds = [];
    if (ids.length === 0) return;
    // MANDATORY, not best-effort. The partial unique index is
    // UNIQUE (agent_id) WHERE ended_at IS NULL with no company_id in the key,
    // so an entry left open by a crashed run blocks every later clock-in for
    // that account, in every spec, until someone closes it — and the tech
    // account is not allowed to.
    await asOwner(browser, baseURL, async (owner) => {
      const stuck: string[] = [];
      for (const id of ids) {
        const res = await restWrite(owner, "DELETE", `job_time_entries?id=eq.${id}`);
        if (res.status >= 300) stuck.push(`${id} → ${res.status} ${res.text.slice(0, 160)}`);
      }
      expect(stuck, `time entries left behind:\n${stuck.join("\n")}`).toEqual([]);
    });
  });

  test("a tech clocks in, the clock runs, and clocking out records the hours", async ({
    signedInAsTech,
  }) => {
    test.setTimeout(90_000);

    const [me] = (await restSelect(
      signedInAsTech,
      `profiles?select=id,user_id&email=eq.${encodeURIComponent(getCreds("tech").email)}`,
    )) as Array<{ id: string; user_id: string | null }>;
    if (!me) test.skip(true, "The technician account has no profile in this tenant");

    // `invoiced` counts as open on purpose — only complete and cancelled close
    // the clock — but a plainly scheduled job is the honest field case.
    const open = await fetchJobs(signedInAsTech, "&status=eq.scheduled");
    if (open.length === 0) test.skip(true, "No open job to clock in on");
    const job = open[0];

    // Recover an entry a previous crashed run left running. This tenant holds
    // no real payroll, and leaving it would disable Clock In for good.
    const orphans = (await restSelect(
      signedInAsTech,
      `job_time_entries?select=id&agent_id=eq.${me.id}&ended_at=is.null`,
    )) as Array<{ id: string }>;
    for (const o of orphans) {
      await restWrite(signedInAsTech, "PATCH", `job_time_entries?id=eq.${o.id}`, {
        ended_at: new Date().toISOString(),
      });
      entryIds.push(o.id);
    }

    await signedInAsTech.goto(`/jobs/${job.id}`);
    await jobPageReady(signedInAsTech);

    // The Labor card must offer the clock at all. When the profiles page has
    // not resolved, `canClock` is false and the control simply is not rendered
    // — no button, no message, nothing telling the tech why.
    await expect(vis(signedInAsTech.getByRole("heading", { name: "Labor" })).first()).toBeVisible();
    // The "not migrated yet" state is a different screen and must not be this one.
    await expect(signedInAsTech.getByText("Time tracking isn't available yet.")).toHaveCount(0);

    const clockIn = vis(signedInAsTech.getByRole("button", { name: "Clock In", exact: true })).first();
    await expect(clockIn).toBeEnabled();
    await clockIn.click();

    // Clocked in: the button flips to a destructive Clock Out carrying the
    // live elapsed time, and the row shows a Running badge.
    const clockOut = vis(signedInAsTech.getByRole("button", { name: /^Clock Out ·/ })).first();
    await expect(clockOut).toBeVisible({ timeout: 20_000 });
    await expect(vis(signedInAsTech.getByText(/^Running$|^now$/)).first()).toBeVisible();

    // The row is real, and it is the tech's own.
    const running = (await restSelect(
      signedInAsTech,
      `job_time_entries?select=id,agent_id,job_id,started_at,ended_at,duration_minutes&job_id=eq.${job.id}&ended_at=is.null`,
    )) as TimeEntryRow[];
    expect(running.length, "clock-in did not write a row").toBe(1);
    entryIds.push(running[0].id);
    expect(running[0].agent_id, "the entry was booked to somebody else").toBe(me.id);
    expect(running[0].duration_minutes, "an open entry has no duration").toBeNull();

    await clockOut.click();

    // Clocked out: back to Clock In, and the footer total appears because the
    // table is no longer empty.
    await expect(
      vis(signedInAsTech.getByRole("button", { name: "Clock In", exact: true })).first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(vis(signedInAsTech.getByText(/^Total: \d+h \d+m$/)).first()).toBeVisible();

    const closed = (await restSelect(
      signedInAsTech,
      `job_time_entries?select=id,agent_id,job_id,started_at,ended_at,duration_minutes&id=eq.${running[0].id}`,
    )) as TimeEntryRow[];
    expect(closed.length).toBe(1);
    // The branch this test exists for: handleClockOut treats `data === []` with
    // `error === null` — an RLS refusal — as a failure and says the clock is
    // still running. Reporting success there would clear the timer on screen
    // while the row stayed open, losing the tech's hours silently.
    expect(closed[0].ended_at, "clock-out did not close the entry").not.toBeNull();
    // duration_minutes is GENERATED — floor(epoch/60) — so a test-length shift
    // is a legitimate 0 and never null once ended_at is set.
    expect(closed[0].duration_minutes, "the generated duration did not materialise").not.toBeNull();
    expect(closed[0].duration_minutes).toBeGreaterThanOrEqual(0);
  });

  test("a tech is offered no way to delete a time entry, and the database refuses one anyway", async ({
    signedInAsTech,
  }) => {
    test.setTimeout(90_000);

    const [me] = (await restSelect(
      signedInAsTech,
      `profiles?select=id,user_id&email=eq.${encodeURIComponent(getCreds("tech").email)}`,
    )) as Array<{ id: string; user_id: string | null }>;
    if (!me) test.skip(true, "The technician account has no profile in this tenant");

    const open = await fetchJobs(signedInAsTech, "&status=eq.scheduled");
    if (open.length === 0) test.skip(true, "No open job to book an entry against");
    const job = open[0];

    // Seed a CLOSED entry directly: an open one would trip the partial unique
    // index for the rest of the run, and the fence under test is about DELETE.
    const started = new Date(Date.now() - 45 * 60_000).toISOString();
    const seed = await restWrite(signedInAsTech, "POST", "job_time_entries", {
      job_id: job.id,
      agent_id: me.id,
      started_at: started,
      ended_at: new Date().toISOString(),
    });
    expect(
      seed.status,
      `a tech could not record their own hours: ${seed.status} ${seed.text.slice(0, 200)}`,
    ).toBeLessThan(300);
    const seeded = (seed.json as TimeEntryRow[])[0];
    entryIds.push(seeded.id);

    await signedInAsTech.goto(`/jobs/${job.id}`);
    await jobPageReady(signedInAsTech);
    await expect(vis(signedInAsTech.getByRole("heading", { name: "Labor" })).first()).toBeVisible();
    await expect(vis(signedInAsTech.getByText(/^Total: \d+h \d+m$/)).first()).toBeVisible();

    // THE UI HALF. JobDetail passes canManageEntries={false}, so JobCostTracking
    // renders neither an add form nor any per-row action. There is no delete
    // affordance to drive, and asserting its ABSENCE is the honest test — a
    // click on a control that does not exist would prove nothing about the
    // policy. The policy itself is asserted below, at the REST layer, which is
    // the only place it is reachable.
    await expect(signedInAsTech.getByRole("button", { name: "Add Time Entry" })).toHaveCount(0);
    await expect(
      signedInAsTech.getByRole("button", { name: /(delete|remove).*(time|entry|hours)/i }),
    ).toHaveCount(0);

    // THE POLICY HALF. RESTRICTIVE role_fence_delete allows owner, dispatcher
    // and office only. A tech's DELETE matches no row, so PostgREST answers
    // with an empty representation rather than an error — the row surviving is
    // the assertion, not the status code.
    const refused = await restWrite(
      signedInAsTech,
      "DELETE",
      `job_time_entries?id=eq.${seeded.id}`,
    );
    expect(Array.isArray(refused.json) ? (refused.json as unknown[]).length : 0).toBe(0);

    const survivors = (await restSelect(
      signedInAsTech,
      `job_time_entries?select=id&id=eq.${seeded.id}`,
    )) as unknown[];
    expect(
      survivors.length,
      "a technician deleted a payroll record — job_time_entries role_fence_delete has regressed",
    ).toBe(1);

    // And the insert fence: a tech may only book their OWN hours. No screen in
    // the app sends someone else's id, so this refusal is only reachable here.
    const others = (await restSelect(
      signedInAsTech,
      `profiles?select=id&id=neq.${me.id}&limit=1`,
    )) as Array<{ id: string }>;
    if (others.length > 0) {
      const impersonated = await restWrite(signedInAsTech, "POST", "job_time_entries", {
        job_id: job.id,
        agent_id: others[0].id,
        started_at: started,
        ended_at: new Date().toISOString(),
      });
      if (impersonated.status < 300) {
        const row = (impersonated.json as TimeEntryRow[])[0];
        if (row?.id) entryIds.push(row.id);
      }
      expect(
        impersonated.status,
        "a technician booked hours under another person's name — role_fence_insert has regressed",
      ).toBeGreaterThanOrEqual(400);
    }
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 6. Notes
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("job notes", () => {
  test.afterEach(async ({ signedIn }) => {
    await drain(signedIn);
  });

  test("an internal note is saved, shown, and can be removed again", async ({ signedIn }) => {
    test.setTimeout(90_000);

    const jobs = await fetchJobs(signedIn, "&status=not.in.(complete,cancelled)");
    if (jobs.length === 0) test.skip(true, "No open job to leave a note on");
    const job = jobs[0];

    const body = `${tag("E2E-NOTE")} — left by the jobs e2e suite`;

    await signedIn.goto(`/jobs/${job.id}`);
    await jobPageReady(signedIn);

    // The rail is mounted twice at lg+ (inline below lg, as a rail at lg+), so
    // both the heading and the button exist twice. Only one is on screen.
    await expect(vis(signedIn.getByRole("heading", { name: "Notes" })).first()).toBeVisible();
    const addNote = vis(signedIn.getByRole("button", { name: "Add note" })).first();
    // A disabled Add note means job_notes is not migrated in this project —
    // a different screen with its own tooltip, and not what this test covers.
    await expect(addNote).toBeEnabled();
    await addNote.click();

    const composer = vis(signedIn.getByPlaceholder("Leave an internal note...")).first();
    await expect(composer).toBeVisible();

    // Whitespace alone cannot be saved: Save is disabled until the draft trims
    // to something.
    await composer.fill("   ");
    await expect(vis(signedIn.getByRole("button", { name: "Save", exact: true })).first()).toBeDisabled();

    await composer.fill(body);
    const save = vis(signedIn.getByRole("button", { name: "Save", exact: true })).first();
    await expect(save).toBeEnabled();

    const post = await capturePost(signedIn, "job_notes", async () => {
      await save.click();
    });
    expect(post, "the composer never POSTed to job_notes").not.toBeNull();
    expect(
      post!.status,
      `POST /job_notes was rejected:\n  ${post!.body.slice(0, 300)}`,
    ).toBeLessThan(300);

    const saved = (await restSelect(
      signedIn,
      `job_notes?select=id,body,job_id&job_id=eq.${job.id}&body=eq.${encodeURIComponent(body)}`,
    )) as Array<{ id: string; body: string }>;
    expect(saved.length, "the note did not land in the database").toBe(1);
    disposeAfter(`job_notes?id=eq.${saved[0].id}`);

    // Optimistic UI is everywhere in this app, so the row was read back first.
    // Now assert the note is actually on screen.
    await expect(vis(signedIn.getByText(body)).first()).toBeVisible();
    await expect(
      signedIn.getByText("Leave an internal note for yourself or a team member"),
    ).toHaveCount(0);

    // Removing it. handleDeleteNote treats `data === []` with no error as a
    // refusal and says "Note not deleted" rather than clearing the note on
    // screen, so a successful delete has to leave the database empty too.
    await vis(signedIn.getByRole("button", { name: "Delete note" })).first().click();
    await expect(vis(signedIn.getByText(body))).toHaveCount(0);

    await expect
      .poll(
        async () =>
          (
            (await restSelect(signedIn, `job_notes?select=id&id=eq.${saved[0].id}`)) as unknown[]
          ).length,
        { message: "the note is gone from the screen but still in the database" },
      )
      .toBe(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 7. The More menu
 * ══════════════════════════════════════════════════════════════════════════ */

/** MORE_SECTIONS in JobOverviewHeader.tsx, flattened, in menu order. */
const MORE_ITEMS_AFTER_REOPEN = [
  "Create Similar Job",
  "Send Job Follow-up Email",
  "Text Booking Confirmation",
  "Email Booking Confirmation",
  "Collect Signature",
  "Download Job Costs CSV",
  "Print or Save PDF",
  "View as Client",
];

/** The four that ship disabled, with the reason each one gives. */
const UNBACKED: Array<[string, string]> = [
  ["Send Job Follow-up Email", "There's no job follow-up email template yet."],
  ["Text Booking Confirmation", "This app doesn't send SMS."],
  ["Email Booking Confirmation", "There's no booking-confirmation template for jobs yet."],
  [
    "Collect Signature",
    "Signatures are printed and signed on paper — nothing captures one here.",
  ],
];

test.describe("job More menu", () => {
  test("lists every action in order, with the unbacked ones disabled", async ({ signedIn }) => {
    // A COMPLETE job on purpose: "Reopen Job" is the ninth entry and is only
    // visible when the viewer can edit AND the job is complete or invoiced, so
    // an open job would show eight and this test would be asserting less than
    // it claims.
    const closed = await fetchJobs(signedIn, "&status=eq.complete");
    if (closed.length === 0) test.skip(true, "No complete job on this account");
    const job = closed[0];

    await signedIn.goto(`/jobs/${job.id}`);
    await jobPageReady(signedIn);

    await vis(signedIn.getByRole("button", { name: "More" })).first().click();

    const items = signedIn.getByRole("menuitem");
    await expect(items.first()).toBeVisible();

    // The phone gets two entries the desktop bar already has room for. Without
    // them ScheduleVisitDialog is mounted but unreachable on a phone and there
    // is no edit route at all.
    const expected = isPhone(signedIn)
      ? ["Edit Job", "Schedule Visit", "Reopen Job", ...MORE_ITEMS_AFTER_REOPEN]
      : ["Reopen Job", ...MORE_ITEMS_AFTER_REOPEN];

    const labels = (await items.allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    expect(labels, `the More menu is not the menu JobOverviewHeader declares`).toEqual(expected);

    // The degenerate "No actions available" item must never be what showed up.
    expect(labels).not.toContain("No actions available");

    // Unbacked actions ship DISABLED with a reason, rather than as live
    // controls that silently do nothing.
    for (const [label] of UNBACKED) {
      await expect(
        signedIn.getByRole("menuitem", { name: label }),
        `${label} has no backing and must be disabled`,
      ).toBeDisabled();
    }

    // Everything else is a live control.
    for (const label of ["Reopen Job", "Create Similar Job", "Download Job Costs CSV", "Print or Save PDF", "View as Client"]) {
      await expect(signedIn.getByRole("menuitem", { name: label })).toBeEnabled();
    }

    if (!isPhone(signedIn)) {
      // The reason is not decoration: it is the only thing that distinguishes
      // "not built yet" from "broken". A disabled DropdownMenuItem carries
      // `data-[disabled]:pointer-events-none`, so JobOverviewHeader hangs the
      // TooltipTrigger off a wrapping `<span className="block">` — and that
      // span, not the item, is what a real pointer lands on. Hovering the
      // menuitem itself never resolves: Playwright reports the span
      // "intercepts pointer events" and retries until the timeout.
      const [label, reason] = UNBACKED[1];
      await signedIn
        .getByRole("menuitem", { name: label })
        .locator("xpath=ancestor::span[1]")
        .hover();
      await expect(vis(signedIn.getByText(reason)).first()).toBeVisible({ timeout: 15_000 });
    }

    // Nothing was invoked: the menu is a read in this test.
    await signedIn.keyboard.press("Escape");
    await expect(signedIn).toHaveURL(new RegExp(`/jobs/${job.id}$`));
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 8. Roles — what a technician sees
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("technician on a job", () => {
  test("reaches the job, and gets the read-only surface an agent should", async ({
    signedInAsTech,
  }) => {
    const jobs = await fetchJobs(signedInAsTech, "&status=not.in.(complete,cancelled)");
    if (jobs.length === 0) test.skip(true, "No open job on this account");
    const job = jobs[0];

    // /jobs and /jobs/:id are plain ProtectedRoute — MyRoutes navigates job
    // stops straight to /jobs/:id, so the job page IS the tech's field surface.
    // Asserting "a tech is bounced from /jobs" would be asserting something
    // false.
    await signedInAsTech.goto("/jobs");
    await settle(signedInAsTech);
    await expect(signedInAsTech).toHaveURL(/\/jobs$/);

    await signedInAsTech.goto(`/jobs/${job.id}`);
    await jobPageReady(signedInAsTech);

    // canEdit is isAdmin || isManager, so an agent gets the read-only pill
    // instead of the status select. The visits filter is aria-labelled and is
    // therefore not caught by this name.
    await expect(
      signedInAsTech.getByRole("combobox", {
        name: /Unscheduled|Scheduled|In Progress|Completed|Invoiced|Cancelled/,
      }),
      "a technician can change a job's status",
    ).toHaveCount(0);
    // The status is still SHOWN — read-only is not the same as hidden.
    await expect(fieldValue(signedInAsTech, "Job Stage")).not.toBeEmpty();

    // No edit affordances anywhere on the page.
    await expect(signedInAsTech.getByRole("button", { name: "Edit job title" })).toHaveCount(0);
    await expect(signedInAsTech.getByRole("button", { name: "Edit job line items" })).toHaveCount(0);
    await expect(
      signedInAsTech.getByRole("button", { name: "Edit line items on the linked quote" }),
    ).toHaveCount(0);
    await expect(signedInAsTech.getByRole("button", { name: "Edit team" })).toHaveCount(0);

    // The More menu drops "Edit Job" for an agent — on the phone too, where it
    // is otherwise prepended.
    await vis(signedInAsTech.getByRole("button", { name: "More" })).first().click();
    const labels = (await signedInAsTech.getByRole("menuitem").allInnerTexts())
      .map((t) => t.trim())
      .filter(Boolean);
    const expected = isPhone(signedInAsTech)
      ? ["Schedule Visit", ...MORE_ITEMS_AFTER_REOPEN]
      : [...MORE_ITEMS_AFTER_REOPEN];
    expect(labels, "the technician's More menu is not the agent menu").toEqual(expected);
    expect(labels, "a technician was offered Edit Job").not.toContain("Edit Job");
    expect(labels, "a technician was offered Reopen Job").not.toContain("Reopen Job");
    await signedInAsTech.keyboard.press("Escape");

    // What an agent DOES get: the clock. This is the whole reason the job page
    // is reachable by a tech at all.
    await expect(vis(signedInAsTech.getByRole("heading", { name: "Labor" })).first()).toBeVisible();
  });
});
