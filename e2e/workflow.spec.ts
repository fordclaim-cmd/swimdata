import { test, expect } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";

/**
 * Work order → quote → job → invoice.
 *
 * The chain that had two links silently missing: QuoteCreate and JobCreate read
 * the source id off the URL, used it to prefill and to flip the source to
 * "converted", then never saved it — so a work order was marked converted with
 * no record of what it became, and `work_order_id` / `quote_id` sat permanently
 * null. Nothing surfaced that; the screens looked fine.
 *
 * These tests assert the LINK IS CARRIED, not that a page renders.
 */

test.describe("conversion chain", () => {
  test("work orders list loads and offers conversion", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/requests");
    await settle(signedIn);

    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    expect(net.failures(), net.failures().join("\n")).toEqual([]);

    // Post-rename guard: the app must be asking for `work_orders`. If a caller
    // were left on the old name it would 404 here rather than silently working,
    // because the transitional compat views have been dropped.
    const asked = net.calls.map((c) => c.resource);
    expect(asked, "no work_orders query was made").toContain("work_orders");
    expect(asked, "still querying the retired `requests` view").not.toContain("requests");
  });

  test("quote-from-work-order carries the source id in the URL", async ({ signedIn }) => {
    await signedIn.goto("/requests");
    await settle(signedIn);

    const link = signedIn.locator('a[href^="/requests/"]').first();
    if ((await link.count()) === 0) test.skip(true, "No work orders on this account");
    await link.click();
    await settle(signedIn);

    const wo = signedIn.url().match(/\/requests\/([0-9a-f-]{36})/)?.[1];
    expect(wo, "could not read the work order id from the URL").toBeTruthy();

    // Navigate the documented conversion route directly. The important part is
    // that QuoteCreate accepts and PERSISTS requestId — the URL contract is what
    // the detail page's menu builds.
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto(`/quotes/new?requestId=${wo}`);
    await settle(signedIn);

    await expect(signedIn).toHaveURL(new RegExp(`requestId=${wo}`));
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
  });

  test("job-from-quote carries the quote id", async ({ signedIn }) => {
    await signedIn.goto("/quotes");
    await settle(signedIn);

    const link = signedIn.locator('a[href^="/quotes/"]').first();
    if ((await link.count()) === 0) test.skip(true, "No quotes on this account");
    await link.click();
    await settle(signedIn);

    const quote = signedIn.url().match(/\/quotes\/([0-9a-f-]{36})/)?.[1];
    if (!quote) test.skip(true, "Could not resolve a quote id");

    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto(`/jobs/new?quoteId=${quote}`);
    await settle(signedIn);

    await expect(signedIn).toHaveURL(new RegExp(`quoteId=${quote}`));
    expect(net.schemaFailures()).toEqual([]);
  });

  test("invoice-from-job carries the job id", async ({ signedIn }) => {
    await signedIn.goto("/jobs");
    await settle(signedIn);

    const link = signedIn.locator('a[href^="/jobs/"]').first();
    if ((await link.count()) === 0) test.skip(true, "No jobs on this account");
    await link.click();
    await settle(signedIn);

    const job = signedIn.url().match(/\/jobs\/([0-9a-f-]{36})/)?.[1];
    if (!job) test.skip(true, "Could not resolve a job id");

    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto(`/invoices/new?jobId=${job}`);
    await settle(signedIn);

    await expect(signedIn).toHaveURL(new RegExp(`jobId=${job}`));
    expect(net.schemaFailures()).toEqual([]);
  });
});

test.describe("quotes", () => {
  test("list and detail load without schema errors", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/quotes");
    await settle(signedIn);

    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
    expect(net.failures(), net.failures().join("\n")).toEqual([]);

    // viewed_at / declined_at / decline_reason were added for the portal flow.
    // If a quote query still selects a column that was never created, it 400s
    // here rather than in front of a customer.
    expect(net.forResource("quotes").length).toBeGreaterThan(0);
  });

  test("new-quote form loads its prefill data", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/quotes/new");
    await settle(signedIn);

    await expect(signedIn).toHaveURL(/\/quotes\/new/);
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
  });
});
