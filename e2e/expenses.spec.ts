import type { Locator, Page } from "@playwright/test";
import { test, expect, getCreds } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";
import { restSelect, restWrite } from "./fixtures/api";

/**
 * Expenses: filing one, reviewing it, what a technician gets, the job it
 * rolls up into, and the settings tab behind it.
 *
 * Until now the suite proved only that /expenses loads and asks for `expenses`
 * (crm.spec, smoke.spec). Nothing had ever POSTed the form, clicked Approve,
 * or signed in as the person the whole screen is named after. Every write
 * below goes through the page where the page has the write, and through
 * PostgREST with the same session where the page has none.
 *
 * Three things the code does that the coverage map assumed otherwise, and
 * which these tests pin as they are:
 *
 * 1. `category` is NOT read from expense_categories. Expenses.tsx handleSave
 *    writes the literal "Non-reimbursable" or "Reimbursable" from the
 *    "Reimburse to" select. The settings tab manages expense_categories, and
 *    nothing on the form reads them.
 * 2. The Expense Details dialog offers Approve and Deny. Archive lives on the
 *    row buttons only.
 * 3. Review controls hang off canManageEverything, which is `isAdmin`. The
 *    owner reviews; a dispatcher gets the same two-tab view a technician does.
 *
 * On the fence: 20260827120000 role_fence('expenses', …) lets a tech UPDATE
 * only rows where entered_by = auth.uid(), and DELETE is owner-only. SELECT
 * is deliberately unfenced (see that migration's header), so the client's
 * `entered_by=eq.` filter is the only thing keeping one technician's
 * reimbursements off another's phone. That filter is asserted on the wire.
 *
 * One thing this file measured and does NOT assert, because it is how the
 * database is built today and a red row for a known state teaches people to
 * ignore red: a technician CAN read another person's expense by id through
 * PostgREST (SELECT is the unfenced half above). Only the page's filter hides
 * it.
 *
 * The other thing it measured is closed. A technician COULD self-approve:
 * PATCH status='approved' on their OWN pending reimbursement answered 200
 * with the row, because the fence's UPDATE predicate is row ownership with no
 * guard on `status`. 20260902130000 adds guard_expense_review, a BEFORE
 * INSERT OR UPDATE trigger: status and reimbursed_to move only for owner /
 * dispatcher / office, a non-back-office INSERT must be pending, and a
 * reviewed row is frozen for the person who filed it. The technician block
 * below asserts both halves — someone else's row, and their own.
 *
 * Every row created here is deleted by the test that created it, newest
 * first — expenses before the job they point at, because until 20260902122000
 * lands the composite FK on company_id is a bare SET NULL and deleting the
 * parent first raises 23502.
 */

/* ── Locator plumbing ─────────────────────────────────────────────────────── */

/** Only what is on screen — PageHeader is `hidden md:flex`, MobileHeader `md:hidden`. */
const vis = (locator: Locator): Locator => locator.filter({ visible: true });

const tag = (prefix: string) => `${prefix}-${Date.now().toString(36)}`;

/** Integer cents the way src/lib/money.ts renders them. */
const money = (cents: number): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

/**
 * Centre the target before clicking. The phone's MobileTabBar is fixed to the
 * bottom of the viewport and swallows a click that auto-scroll leaves under
 * it — the same trap money.spec hit on the Charge button.
 */
async function clickCentered(locator: Locator): Promise<void> {
  await locator.evaluate((el) => el.scrollIntoView({ block: "center", inline: "center" }));
  await locator.click();
}

/**
 * Wait for the app's own write to `table` while `submit` runs.
 *
 * The response is awaited directly rather than read out of NetworkWatcher
 * afterwards: the watcher drains failure bodies asynchronously, so a PATCH
 * that 400s can still be in flight when networkidle reports settled. Null
 * means the control never issued the request at all, which is a different
 * failure from a rejected one.
 */
async function captureWrite(
  page: Page,
  method: "POST" | "PATCH",
  table: string,
  submit: () => Promise<void>,
): Promise<{ status: number; body: string } | null> {
  const pending = page
    .waitForResponse(
      (r) =>
        r.request().method() === method &&
        new RegExp(`/rest/v1/${table}(\\?|$)`).test(r.url()),
      { timeout: 20_000 },
    )
    .catch(() => null);
  await submit();
  const res = await pending;
  if (!res) return null;
  return { status: res.status(), body: await res.text().catch(() => "") };
}

/* ── Rows ─────────────────────────────────────────────────────────────────── */

interface ExpenseRow {
  id: string;
  title: string | null;
  status: string | null;
  category: string | null;
  job_id: string | null;
  entered_by: string | null;
  amount_cents: number;
  amount: number | null;
}

const EXPENSE_COLUMNS = "id,title,status,category,job_id,entered_by,amount_cents,amount";

async function readExpense(page: Page, id: string): Promise<ExpenseRow | null> {
  const rows = (await restSelect(page, `expenses?select=${EXPENSE_COLUMNS}&id=eq.${id}`)) as ExpenseRow[];
  return rows[0] ?? null;
}

/**
 * The auth uid behind a test account, read from its profile.
 *
 * Expenses.tsx stamps entered_by with `user.id` (the auth uid) and filters on
 * the same, so the assertion has to use that value and not profiles.id in
 * case the two ever diverge. `ilike` because the profile email's case is not
 * something this test should depend on.
 */
async function uidFor(page: Page, role: "owner" | "tech"): Promise<string | null> {
  const email = getCreds(role).email;
  const rows = (await restSelect(
    page,
    `profiles?select=id,user_id&email=ilike.${encodeURIComponent(email)}`,
  )) as Array<{ id: string; user_id: string | null }>;
  return rows[0]?.user_id ?? rows[0]?.id ?? null;
}

/* ── Cleanup ──────────────────────────────────────────────────────────────── */

/**
 * Rows to remove after the current test, registered the instant they exist
 * and drained newest-first — which is children-before-parents for free.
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
    // A zero-row DELETE is a 200 in PostgREST; only a rejected one is stuck.
    if (res.status >= 300) stuck.push(`${path} → ${res.status} ${res.text.slice(0, 160)}`);
  }
  // One row per CI run accumulating is a defect, so say so.
  expect(stuck, `cleanup failed:\n${stuck.join("\n")}`).toEqual([]);
}

async function seedJob(page: Page): Promise<{ id: string; title: string }> {
  const [customer] = (await restSelect(
    page,
    "customers?select=id&status=eq.active&limit=1",
  )) as Array<{ id: string }>;
  expect(customer, "no active customer to hang a seeded job on").toBeTruthy();

  const title = tag("E2E-EXPENSE-JOB");
  const res = await restWrite(page, "POST", "jobs?select=id,title", {
    title,
    customer_id: customer.id,
    status: "scheduled",
  });
  const row = (res.json as Array<{ id: string }> | null)?.[0];
  if (res.status >= 300 || !row?.id) {
    throw new Error(`Could not seed a job: ${res.status} ${res.text.slice(0, 300)}`);
  }
  disposeAfter(`jobs?id=eq.${row.id}`);
  return { id: row.id, title };
}

/**
 * Seed an expense the way the form would have written it. Both money columns
 * are set because the two readers disagree: Expenses.tsx renders `amount`,
 * JobDetail sums `amount_cents`.
 */
async function seedExpense(
  page: Page,
  body: { title: string; status: string; entered_by: string; amount_cents: number; job_id?: string },
): Promise<ExpenseRow> {
  const res = await restWrite(page, "POST", `expenses?select=${EXPENSE_COLUMNS}`, {
    title: body.title,
    status: body.status,
    entered_by: body.entered_by,
    amount_cents: body.amount_cents,
    amount: body.amount_cents / 100,
    category: "Reimbursable",
    expense_date: new Date().toISOString().slice(0, 10),
    job_id: body.job_id ?? null,
  });
  const row = (res.json as ExpenseRow[] | null)?.[0];
  if (res.status >= 300 || !row?.id) {
    throw new Error(`Could not seed an expense: ${res.status} ${res.text.slice(0, 300)}`);
  }
  disposeAfter(`expenses?id=eq.${row.id}`);
  return row;
}

/** The row for one expense on /expenses — a `<tr>` with the title in its first cell. */
function expenseRow(page: Page, title: string): Locator {
  return vis(page.getByRole("row").filter({ hasText: title })).first();
}

async function openExpenses(page: Page, search: string): Promise<void> {
  await page.goto("/expenses");
  await settle(page);
  // Narrow the list to this test's rows. Newest-first ordering would put them
  // on top anyway, but useInfiniteScroll only mounts a first page, and the
  // search is what a reviewer with a long queue would use.
  await vis(page.getByPlaceholder("Search expenses...")).first().fill(search);
}

/* ══════════════════════════════════════════════════════════════════════════
 * 1. Filing an expense through the form
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("filing an expense", () => {
  test.afterEach(async ({ signedIn }) => {
    await drain(signedIn);
  });

  test("the New Expense form writes a pending row, and the job link from JobDetail survives", async ({
    signedIn,
  }) => {
    // Driven through the real form because handleSave assembles the insert
    // body itself; the two dead create paths crm-writes found were exactly
    // this shape. The `?new=1&jobId=` entry is the one JobDetail's "Add
    // Expense" navigates to, and it was silently ignored once already — the
    // expense landed with no job and the job's Expenses card stayed empty.
    const ownerUid = await uidFor(signedIn, "owner");
    expect(ownerUid, "the owner account has no profile in this tenant").toBeTruthy();
    const job = await seedJob(signedIn);
    const title = tag("E2E-EXPENSE");

    await signedIn.goto(`/expenses?new=1&jobId=${job.id}`);
    await settle(signedIn);

    const itemName = vis(signedIn.getByPlaceholder("Item name")).first();
    await expect(itemName, "?new=1 did not open the expense form").toBeVisible({ timeout: 15_000 });

    // The Job picker must already show the seeded job — that is the jobId
    // param being read, and it only renders once the jobs list has loaded.
    await expect(
      vis(signedIn.getByRole("combobox").filter({ hasText: job.title })).first(),
      "?jobId= did not pre-select the job in the picker",
    ).toBeVisible({ timeout: 15_000 });

    await itemName.fill(title);
    await vis(signedIn.getByPlaceholder("Details")).first().fill("Seeded by e2e/expenses.spec.ts");
    await vis(signedIn.locator('input[type="number"]')).first().fill("12.34");

    // Registered BEFORE the write, keyed on the unique title: a POST that
    // times out in captureWrite but lands afterwards would otherwise outlive
    // the test, because the id-based registration below never runs.
    disposeAfter(`expenses?title=eq.${encodeURIComponent(title)}`);
    const post = await captureWrite(signedIn, "POST", "expenses", async () => {
      await clickCentered(vis(signedIn.getByRole("button", { name: /^submit$/i })).first());
    });
    await settle(signedIn);

    expect(post, "Submit never POSTed to expenses — a validation guard blocked it").not.toBeNull();
    expect(
      post!.status,
      `POST /expenses was rejected — see Expenses.tsx handleSave:\n  ${post!.body.slice(0, 300)}`,
    ).toBeLessThan(300);

    const rows = (await restSelect(
      signedIn,
      `expenses?select=${EXPENSE_COLUMNS}&title=eq.${encodeURIComponent(title)}`,
    )) as ExpenseRow[];
    expect(rows.length, "the expense did not land in the database").toBe(1);
    disposeAfter(`expenses?id=eq.${rows[0].id}`);

    // status is free text with no enum behind it, so the tabs only work if
    // the form writes exactly the literal they filter on.
    expect(rows[0].status).toBe("pending");
    // The owner's default in "Reimburse to" is "Not reimbursable"; that is the
    // literal the row carries, not an expense_categories name.
    expect(rows[0].category).toBe("Non-reimbursable");
    expect(rows[0].job_id, "the job link was dropped on the way to the row").toBe(job.id);
    expect(rows[0].entered_by).toBe(ownerUid);
    expect(rows[0].amount_cents).toBe(1234);
    expect(Number(rows[0].amount)).toBeCloseTo(12.34, 2);

    // And the list refreshed: the new row is in the Pending tab without a reload.
    await expect(expenseRow(signedIn, title)).toBeVisible({ timeout: 15_000 });
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 2. Owner review
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("owner review", () => {
  test.afterEach(async ({ signedIn }) => {
    await drain(signedIn);
  });

  test("approve, deny and archive from the row buttons land the status the tabs then sort by", async ({
    signedIn,
  }) => {
    test.setTimeout(120_000);
    const ownerUid = await uidFor(signedIn, "owner");
    expect(ownerUid, "the owner account has no profile in this tenant").toBeTruthy();

    const batch = tag("E2E-REVIEW");
    const cases = [
      { button: "Approve", status: "approved", tab: /^approved$/i, badge: "Approved" },
      { button: "Deny", status: "rejected", tab: /^denied$/i, badge: "Denied" },
      { button: "Archive", status: "archived", tab: /^archived$/i, badge: "Archived" },
    ] as const;
    const seeded = [];
    for (const c of cases) {
      seeded.push(
        await seedExpense(signedIn, {
          title: `${batch}-${c.status}`,
          status: "pending",
          entered_by: ownerUid!,
          amount_cents: 1500,
        }),
      );
    }

    await openExpenses(signedIn, batch);

    for (const [i, c] of cases.entries()) {
      const row = expenseRow(signedIn, seeded[i].title!);
      await expect(row).toBeVisible({ timeout: 15_000 });

      // updateStatus is a bare `.update({ status })` with no enum behind the
      // column: a typo in the literal would land quietly and the row would
      // vanish from every tab at once. Pin the write AND the value.
      const patch = await captureWrite(signedIn, "PATCH", "expenses", async () => {
        await clickCentered(row.getByRole("button", { name: c.button }));
      });
      expect(patch, `${c.button} never PATCHed expenses`).not.toBeNull();
      expect(patch!.status, `${c.button} was rejected:\n  ${patch!.body.slice(0, 300)}`).toBeLessThan(300);

      const after = await readExpense(signedIn, seeded[i].id);
      expect(after?.status, `${c.button} left the row as "${after?.status}"`).toBe(c.status);

      // Gone from Pending — with the tab's own count as the positive half, so
      // an error page cannot satisfy the zero.
      await expect(vis(signedIn.getByText(/\d+ awaiting review/)).first()).toBeVisible();
      await expect(vis(signedIn.getByRole("row").filter({ hasText: seeded[i].title! }))).toHaveCount(0);

      // And present, with its badge, under the tab that filters on that status.
      await clickCentered(vis(signedIn.getByRole("tab", { name: c.tab })).first());
      const moved = expenseRow(signedIn, seeded[i].title!);
      await expect(moved, `the ${c.status} row is not under its tab`).toBeVisible({ timeout: 15_000 });
      await expect(moved.getByText(c.badge, { exact: true })).toBeVisible();

      await clickCentered(vis(signedIn.getByRole("tab", { name: /^pending/i })).first());
    }
  });

  test("the Expense Details dialog approves and denies, and offers neither once reviewed", async ({
    signedIn,
  }) => {
    test.setTimeout(120_000);
    const ownerUid = await uidFor(signedIn, "owner");
    expect(ownerUid, "the owner account has no profile in this tenant").toBeTruthy();

    const batch = tag("E2E-DIALOG");
    const toApprove = await seedExpense(signedIn, {
      title: `${batch}-approve`,
      status: "pending",
      entered_by: ownerUid!,
      amount_cents: 2599,
    });
    const toDeny = await seedExpense(signedIn, {
      title: `${batch}-deny`,
      status: "pending",
      entered_by: ownerUid!,
      amount_cents: 999,
    });

    await openExpenses(signedIn, batch);
    const dialog = signedIn.getByRole("dialog");

    for (const c of [
      { row: toApprove, button: /^approve$/i, status: "approved" },
      { row: toDeny, button: /^deny$/i, status: "rejected" },
    ]) {
      // The title cell, not the actions cell — that one stops propagation.
      const row = expenseRow(signedIn, c.row.title!);
      await expect(row).toBeVisible({ timeout: 15_000 });
      await clickCentered(row.getByRole("cell").first());

      await expect(dialog.getByText("Expense Details")).toBeVisible();
      await expect(dialog.getByText(c.row.title!)).toBeVisible();
      // The dialog shows the money the row carries, so a mismatch between
      // `amount` and `amount_cents` would show up here as the wrong figure.
      await expect(dialog.getByText(money(c.row.amount_cents))).toBeVisible();

      const patch = await captureWrite(signedIn, "PATCH", "expenses", async () => {
        await dialog.getByRole("button", { name: c.button }).click();
      });
      expect(patch, `the dialog's ${c.status} button never PATCHed expenses`).not.toBeNull();
      expect(patch!.status, patch!.body.slice(0, 300)).toBeLessThan(300);
      await expect(dialog, "the dialog stayed open after the decision").toBeHidden();

      const after = await readExpense(signedIn, c.row.id);
      expect(after?.status).toBe(c.status);
    }

    // A reviewed expense reopens read-only: the gate is `status === "pending"`,
    // and losing it would let one click flip an approved reimbursement to
    // denied from a screen that shows no history.
    await clickCentered(vis(signedIn.getByRole("tab", { name: /^approved$/i })).first());
    const reviewed = expenseRow(signedIn, toApprove.title!);
    await expect(reviewed).toBeVisible({ timeout: 15_000 });
    await clickCentered(reviewed.getByRole("cell").first());
    await expect(dialog.getByText(toApprove.title!)).toBeVisible();
    await expect(dialog.getByText("Approved", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /^(approve|deny)$/i })).toHaveCount(0);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 3. The technician view
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("technician", () => {
  test.afterEach(async ({ signedIn }) => {
    await drain(signedIn);
  });

  test("is only asked for their own reimbursements, sees nobody else's, and cannot approve one", async ({
    signedIn,
    signedInAsTech,
  }) => {
    const ownerUid = await uidFor(signedIn, "owner");
    expect(ownerUid, "the owner account has no profile in this tenant").toBeTruthy();
    const techUid = await uidFor(signedIn, "tech");
    if (!techUid) test.skip(true, "The technician account has no profile in this tenant — run e2e/provision-test-staff.sql");

    // Somebody else's reimbursement, in the same tenant.
    const foreign = await seedExpense(signedIn, {
      title: tag("E2E-NOT-YOURS"),
      status: "pending",
      entered_by: ownerUid!,
      amount_cents: 4200,
    });

    const net = NetworkWatcher.attach(signedInAsTech);
    await signedInAsTech.goto("/expenses");
    await settle(signedInAsTech);

    // The positive half first: the tech's own two-tab screen rendered. Without
    // it, a session bounced to /auth also "shows nobody else's expenses".
    await expect(vis(signedInAsTech.getByRole("tab", { name: /^submitted$/i })).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(vis(signedInAsTech.getByText(/reimbursements/i)).first()).toBeVisible();
    await expect(signedInAsTech.getByRole("tab", { name: /^pending/i })).toHaveCount(0);

    // SELECT on expenses is unfenced by design (20260827120000), so this
    // client filter is the entire read fence. Every expenses GET the page
    // made must carry it — one unscoped query is the whole crew's spending
    // on one technician's phone.
    const asked = net.forResource("expenses").filter((c) => c.method === "GET");
    expect(asked.length, "the page never asked for expenses").toBeGreaterThan(0);
    const unscoped = asked.filter((c) => !c.url.includes(`entered_by=eq.${techUid}`));
    expect(
      unscoped.map((c) => c.url),
      `an expenses query ran without the entered_by filter for ${techUid}`,
    ).toEqual([]);
    expect(net.failures(), net.failures().join("\n")).toEqual([]);

    await expect(signedInAsTech.getByText(foreign.title!)).toHaveCount(0);
    // No approve control anywhere on the tech's screen either.
    await expect(signedInAsTech.getByRole("button", { name: /^approve$/i })).toHaveCount(0);

    // The write half, straight at PostgREST with the tech's own JWT — the
    // UI hides the buttons, but the row count is the only proof that the
    // database refuses too. A zero-row PATCH is a 200 with `[]`.
    const attempt = await restWrite(signedInAsTech, "PATCH", `expenses?id=eq.${foreign.id}`, {
      status: "approved",
    });
    const touched = Array.isArray(attempt.json) ? (attempt.json as unknown[]) : [];
    expect(
      attempt.status >= 400 || touched.length === 0,
      `a technician approved someone else's expense: ${attempt.status} ${attempt.text.slice(0, 200)}`,
    ).toBe(true);

    const after = await readExpense(signedIn, foreign.id);
    expect(after?.status, "the refused approval still changed the row").toBe("pending");
  });

  test("can fix their own pending reimbursement, but cannot approve it, route it, or touch it once reviewed", async ({
    signedIn,
    signedInAsTech,
  }) => {
    // Measured 2026-09-02, before 20260902130000: PATCH status='approved' on
    // the technician's OWN pending row answered 200 with the row. The fence's
    // ownership term is the typo-fix path, and nothing kept it from also
    // being the approval path. guard_expense_review now refuses with 42501,
    // which PostgREST answers as a 403 — an error the client sees, not a
    // zero-row 200 it would read as success. The assertions accept either,
    // because either means the row did not move.
    const techUid = await uidFor(signedIn, "tech");
    if (!techUid) test.skip(true, "The technician account has no profile in this tenant — run e2e/provision-test-staff.sql");

    // Filed by the owner on the technician's behalf: the row is the tech's.
    const mine = await seedExpense(signedIn, {
      title: tag("E2E-MINE"),
      status: "pending",
      entered_by: techUid!,
      amount_cents: 1875,
    });

    // The half that must keep working, first: the filer fixes a typo on their
    // own pending row. Without it a fence that refused everything would pass
    // every assertion below.
    const fixed = `${mine.title} (typo fixed)`;
    const edit = await restWrite(signedInAsTech, "PATCH", `expenses?id=eq.${mine.id}&select=id,title`, {
      title: fixed,
    });
    expect(
      edit.status < 300 && Array.isArray(edit.json) && (edit.json as unknown[]).length === 1,
      `a technician could not edit their own pending reimbursement: ${edit.status} ${edit.text.slice(0, 200)}`,
    ).toBe(true);

    // Self-approval, straight at PostgREST with the technician's own JWT.
    const approve = await restWrite(signedInAsTech, "PATCH", `expenses?id=eq.${mine.id}`, {
      status: "approved",
    });
    const approved = Array.isArray(approve.json) ? (approve.json as unknown[]) : [];
    expect(
      approve.status >= 400 || approved.length === 0,
      `a technician approved their own expense: ${approve.status} ${approve.text.slice(0, 200)}`,
    ).toBe(true);

    // Nor may they decide who gets paid.
    const route = await restWrite(signedInAsTech, "PATCH", `expenses?id=eq.${mine.id}`, {
      reimbursed_to: techUid,
    });
    const routed = Array.isArray(route.json) ? (route.json as unknown[]) : [];
    expect(
      route.status >= 400 || routed.length === 0,
      `a technician set reimbursed_to on their own expense: ${route.status} ${route.text.slice(0, 200)}`,
    ).toBe(true);

    // Nor file one that is born approved — the same hole spelled as a POST.
    // A row that lands anyway is still the owner's to delete in afterEach.
    const born = await restWrite(signedInAsTech, "POST", "expenses?select=id", {
      title: tag("E2E-BORN-APPROVED"),
      status: "approved",
      entered_by: techUid,
      amount_cents: 99900,
      amount: 999,
      category: "Reimbursable",
      expense_date: new Date().toISOString().slice(0, 10),
    });
    const bornRow = (born.json as Array<{ id: string }> | null)?.[0];
    if (bornRow?.id) disposeAfter(`expenses?id=eq.${bornRow.id}`);
    expect(
      born.status >= 400,
      `a technician filed an already-approved expense: ${born.status} ${born.text.slice(0, 200)}`,
    ).toBe(true);

    // The owner's read is the proof: the permitted edit landed, nothing else did.
    const after = await readExpense(signedIn, mine.id);
    expect(after?.status, "a refused approval still changed the row").toBe("pending");
    expect(after?.title, "the permitted edit did not land").toBe(fixed);

    // Once the office has decided, the row is frozen for its filer —
    // otherwise approve $18.75, then edit amount_cents to 187500.
    const decide = await restWrite(signedIn, "PATCH", `expenses?id=eq.${mine.id}&select=id,status`, {
      status: "approved",
    });
    expect(decide.status, `the owner could not approve: ${decide.text.slice(0, 200)}`).toBeLessThan(300);

    const inflate = await restWrite(signedInAsTech, "PATCH", `expenses?id=eq.${mine.id}`, {
      amount_cents: 187500,
    });
    const inflated = Array.isArray(inflate.json) ? (inflate.json as unknown[]) : [];
    expect(
      inflate.status >= 400 || inflated.length === 0,
      `a technician edited their reimbursement after it was approved: ${inflate.status} ${inflate.text.slice(0, 200)}`,
    ).toBe(true);

    const settled = await readExpense(signedIn, mine.id);
    expect(settled?.status).toBe("approved");
    expect(settled?.amount_cents, "the refused edit still changed the amount").toBe(1875);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 4. Job cost tracking
 * ══════════════════════════════════════════════════════════════════════════ */

test.describe("job cost tracking", () => {
  test.afterEach(async ({ signedIn }) => {
    await drain(signedIn);
  });

  test("a job-linked expense is totalled on the job, and a denied one is listed but excluded", async ({
    signedIn,
  }) => {
    // jobs.spec asserts only the empty sentence. This is the other branch:
    // JobDetail sums amount_cents over rows whose status is not
    // rejected/denied/archived, and JobCostTracking prints that sum.
    const ownerUid = await uidFor(signedIn, "owner");
    expect(ownerUid, "the owner account has no profile in this tenant").toBeTruthy();
    const job = await seedJob(signedIn);

    const counted = await seedExpense(signedIn, {
      title: tag("E2E-JOB-COST"),
      status: "pending",
      entered_by: ownerUid!,
      amount_cents: 12345,
      job_id: job.id,
    });
    const excluded = await seedExpense(signedIn, {
      title: tag("E2E-JOB-DENIED"),
      status: "rejected",
      entered_by: ownerUid!,
      amount_cents: 5000,
      job_id: job.id,
    });

    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto(`/jobs/${job.id}`);
    // Past the loading spinner: "Job Stage" renders for every role and layout.
    await expect(vis(signedIn.getByText("Job Stage", { exact: true })).first()).toBeVisible({ timeout: 20_000 });

    await expect(signedIn.getByText("Couldn't load expenses")).toHaveCount(0);
    await expect(vis(signedIn.getByText(counted.title!)).first()).toBeVisible({ timeout: 15_000 });
    await expect(vis(signedIn.getByText(excluded.title!)).first()).toBeVisible();

    // The total is the counted row alone — $123.45, not $173.45.
    await expect(
      vis(signedIn.getByText(`Total: ${money(12345)}`, { exact: true })).first(),
      "the job's expense total does not equal the counted rows",
    ).toBeVisible();
    await expect(
      vis(signedIn.getByText("1 expense is listed but excluded from the total.")).first(),
    ).toBeVisible();
    await expect(vis(signedIn.getByText("Rejected", { exact: true })).first()).toBeVisible();

    expect(
      net.failures().filter((f) => /expenses/.test(f)),
      "the job's expense read failed",
    ).toEqual([]);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 5. Settings → Expense Tracking
 * ══════════════════════════════════════════════════════════════════════════ */

/** Open the Expense Tracking section the way a person does, on either layout. */
async function openExpenseTracking(page: Page): Promise<boolean> {
  await page.goto("/settings");
  await settle(page);
  // Profile is what every seat gets; asserting it first is what makes a
  // missing Expense Tracking button mean "hidden" rather than "never rendered".
  await expect(vis(page.getByRole("button", { name: /^profile$/i })).first()).toBeVisible({ timeout: 15_000 });
  const entry = vis(page.getByRole("button", { name: /^expense tracking$/i }));
  if ((await entry.count()) === 0) return false;
  await clickCentered(entry.first());
  await expect(vis(page.getByRole("heading", { name: "Expense Tracking" })).first()).toBeVisible({ timeout: 15_000 });
  return true;
}

test.describe("expense settings", () => {
  test("the mileage rate saves, and the tab reads back what it saved", async ({ signedIn }) => {
    const before = (await restSelect(
      signedIn,
      "company_settings?select=company_id,mileage_rate_cents",
    )) as Array<{ company_id: string; mileage_rate_cents: number | null }>;
    const original = before[0]?.mileage_rate_cents ?? null;
    // The tab defaults to 67 when the column is null — that is what the
    // input must show before anyone has saved one.
    const shown = original ?? 67;
    const next = shown === 70 ? 71 : 70;

    expect(
      await openExpenseTracking(signedIn),
      "Settings has no 'Expense Tracking' section. The owner always has it (Settings.tsx label), so this is a renamed control, not a permission state",
    ).toBe(true);

    // The tab's only number input. Its <Label> carries no htmlFor, so there
    // is no accessible name to ask for (a real gap, reported not papered over).
    const rate = vis(signedIn.locator('input[type="number"]')).first();
    await expect(rate, "the rate input did not load the current value").toHaveValue(String(shown), {
      timeout: 15_000,
    });

    try {
      await rate.fill(String(next));
      // Upsert on company_id: a POST with on_conflict, so a tenant with no
      // settings row yet gets one rather than a silent zero-row UPDATE.
      const write = await captureWrite(signedIn, "POST", "company_settings", async () => {
        await clickCentered(vis(signedIn.getByRole("button", { name: /^save rate$/i })).first());
      });
      expect(write, "Save rate never wrote to company_settings").not.toBeNull();
      expect(write!.status, `the mileage upsert was rejected:\n  ${write!.body.slice(0, 300)}`).toBeLessThan(300);
      await expect(signedIn.getByText("Mileage rate saved").first()).toBeVisible({ timeout: 15_000 });

      const [after] = (await restSelect(
        signedIn,
        "company_settings?select=mileage_rate_cents",
      )) as Array<{ mileage_rate_cents: number | null }>;
      expect(after?.mileage_rate_cents, "the saved rate is not what the column holds").toBe(next);

      // Reopen from scratch: the tab reads the column on mount, so this is
      // the value the office sees tomorrow, not the state the click set.
      await signedIn.goto("/settings?tab=expense-tracking");
      await settle(signedIn);
      await expect(vis(signedIn.locator('input[type="number"]')).first()).toHaveValue(String(next), {
        timeout: 15_000,
      });
    } finally {
      // Put the tenant back exactly as found — a row that existed keeps its
      // value (null included); a row this test created goes away.
      if (before[0]) {
        const restore = await restWrite(
          signedIn,
          "PATCH",
          `company_settings?company_id=eq.${before[0].company_id}`,
          { mileage_rate_cents: original },
        );
        expect(
          Array.isArray(restore.json) ? (restore.json as unknown[]).length : 0,
          `the mileage rate was not restored: ${restore.status} ${restore.text.slice(0, 200)}`,
        ).toBe(1);
      } else {
        const rows = (await restSelect(signedIn, "company_settings?select=company_id")) as Array<{
          company_id: string;
        }>;
        for (const r of rows) {
          const del = await restWrite(signedIn, "DELETE", `company_settings?company_id=eq.${r.company_id}`);
          expect(del.status, `the settings row this test created was left behind: ${del.text.slice(0, 200)}`).toBeLessThan(300);
        }
      }
    }
  });

  test("a new category is written with a sort order and can be switched off", async ({ signedIn }) => {
    // The categories card is the other half of the tab. Nothing on the
    // expense form reads expense_categories (see the header), so this is the
    // whole of what the table is for today: the tab's own add and toggle.
    expect(
      await openExpenseTracking(signedIn),
      "Settings has no 'Expense Tracking' section. The owner always has it (Settings.tsx label), so this is a renamed control, not a permission state",
    ).toBe(true);

    const name = tag("E2E-CATEGORY");
    disposeAfter(`expense_categories?name=eq.${encodeURIComponent(name)}`);
    const post = await captureWrite(signedIn, "POST", "expense_categories", async () => {
      await vis(signedIn.getByPlaceholder("New category name")).first().fill(name);
      await clickCentered(vis(signedIn.getByRole("button", { name: /^add$/i })).first());
    });
    expect(post, "Add never POSTed to expense_categories").not.toBeNull();
    expect(post!.status, `the category insert was rejected:\n  ${post!.body.slice(0, 300)}`).toBeLessThan(300);

    const rows = (await restSelect(
      signedIn,
      `expense_categories?select=id,name,active,sort_order&name=eq.${encodeURIComponent(name)}`,
    )) as Array<{ id: string; name: string; active: boolean; sort_order: number | null }>;
    expect(rows.length, "the category did not land in the database").toBe(1);
    disposeAfter(`expense_categories?id=eq.${rows[0].id}`);

    try {
      expect(rows[0].active).toBe(true);
      // The tab orders by sort_order and appends at last+10; a null here would
      // sort the new row to the top of every future list.
      expect(rows[0].sort_order, "the new category has no sort_order").not.toBeNull();

      // The row rendered with its name in an editable input, and its switch
      // on. The name is a React defaultValue — a DOM property, not an
      // attribute — so the row is found by reading each textbox's value.
      const boxes = vis(signedIn.getByRole("textbox"));
      await expect
        .poll(async () => {
          const n = await boxes.count();
          for (let i = 0; i < n; i++) if ((await boxes.nth(i).inputValue()) === name) return i;
          return -1;
        }, { message: "the new category never appeared in the list", timeout: 15_000 })
        .toBeGreaterThanOrEqual(0);
      let index = -1;
      for (let i = 0; i < (await boxes.count()); i++) {
        if ((await boxes.nth(i).inputValue()) === name) index = i;
      }
      const line = boxes.nth(index).locator("xpath=..");
      const toggle = line.getByRole("switch");
      await expect(toggle).toHaveAttribute("aria-checked", "true");

      const patch = await captureWrite(signedIn, "PATCH", "expense_categories", async () => {
        await clickCentered(toggle);
      });
      expect(patch, "the Active switch never PATCHed expense_categories").not.toBeNull();
      expect(patch!.status, patch!.body.slice(0, 300)).toBeLessThan(300);

      const [after] = (await restSelect(
        signedIn,
        `expense_categories?select=active&id=eq.${rows[0].id}`,
      )) as Array<{ active: boolean }>;
      // The switch flips optimistically, so only the column proves the write.
      expect(after?.active, "the optimistic toggle never reached the database").toBe(false);
    } finally {
      await drain(signedIn);
    }
  });
});
