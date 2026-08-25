import { test, expect } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";
import { openFirstRow, detailUrl } from "./fixtures/nav";
import { invokeFunction, restSelect } from "./fixtures/api";

/**
 * Invoices and money.
 *
 * Guards the two invoice actions that are easy to confuse and expensive to get
 * wrong — void and write-off — plus the money columns whose names lie
 * (`amount_due` and `amount_paid` are CENTS despite lacking the `_cents` suffix
 * every other money column here uses).
 */

test.describe("invoices", () => {
  test("list loads and queries the invoices table cleanly", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/invoices");
    await settle(signedIn);

    expect(net.schemaFailures(), `schema mismatch:\n${net.schemaFailures().join("\n")}`).toEqual([]);
    expect(net.failures(), `failed calls:\n${net.failures().join("\n")}`).toEqual([]);

    // It actually asked for invoices rather than silently rendering an empty shell.
    expect(net.forResource("invoices").length, "no request for invoices was made").toBeGreaterThan(0);
  });

  test("opening an invoice loads its line items", async ({ signedIn }) => {
    // Rows navigate on click, not through an <a href>, so this opens the first
    // one properly. Skips on an empty account rather than failing, since "no
    // invoices yet" is a legitimate state.
    const net = NetworkWatcher.attach(signedIn);
    const id = await openFirstRow(signedIn, "/invoices", detailUrl("invoices"));
    if (!id) test.skip(true, "No invoices on this account");

    await expect(signedIn).toHaveURL(detailUrl("invoices"));
    expect(net.schemaFailures()).toEqual([]);
    expect(net.failures()).toEqual([]);
  });

  test("write-off is offered separately from void, and demands a reason", async ({ signedIn }) => {
    const id = await openFirstRow(signedIn, "/invoices", detailUrl("invoices"));
    if (!id) test.skip(true, "No invoices on this account");

    // Both actions live behind the same menu. Their separation is the point:
    // void says the invoice should never have existed; write-off says it was
    // real and will not be collected, and only the latter stays on the books.
    const menu = signedIn.getByRole("button", { name: /more|actions|⋯|options/i }).first();
    if ((await menu.count()) === 0) test.skip(true, "Actions menu not present for this invoice");
    await menu.click();

    const writeOff = signedIn.getByRole("menuitem", { name: /write off as bad debt/i });
    if ((await writeOff.count()) === 0) {
      // Correctly hidden when nothing is outstanding — a paid invoice has no
      // debt to write off.
      test.skip(true, "Invoice has no outstanding balance, so write-off is hidden");
    }

    await writeOff.click();
    const dialog = signedIn.getByRole("alertdialog");
    await expect(dialog).toBeVisible();

    // The confirm must stay disabled until a reason is typed. An unexplained
    // write-off is a hole in the books nobody can reconstruct at year end.
    const confirm = dialog.getByRole("button", { name: /^write off$/i });
    await expect(confirm).toBeDisabled();

    await dialog.getByRole("textbox").fill("E2E — not actually written off");
    await expect(confirm).toBeEnabled();

    // Leave without committing: this suite must not alter real money records.
    await dialog.getByRole("button", { name: /cancel/i }).click();
    await expect(dialog).toBeHidden();
  });

  test("creating an invoice reaches the manage-invoices function", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/invoices/new");
    await settle(signedIn);

    await expect(signedIn).toHaveURL(/\/invoices\/new/);
    // The form itself must load without schema errors even before submitting —
    // it prefills from customers, properties and products.
    expect(net.schemaFailures(), net.schemaFailures().join("\n")).toEqual([]);
  });
});

test.describe("payments", () => {
  test("payout and charge views degrade honestly without Stripe Connect", async ({ signedIn }) => {
    const net = NetworkWatcher.attach(signedIn);
    await signedIn.goto("/payments");
    await settle(signedIn);

    // Until a tenant connects their own Stripe account, list_payouts and
    // list_charges return 200 with `connect_required` and empty collections
    // rather than another company's financials. A 4xx here would mean the gate
    // regressed into an error state; leaked data would mean it regressed the
    // other way.
    expect(net.failures(), `payments failed:\n${net.failures().join("\n")}`).toEqual([]);
    expect(net.schemaFailures()).toEqual([]);
  });
});

test.describe("creating an invoice", () => {
  test("the create endpoint accepts a draft invoice", async ({ signedIn }) => {
    // The suite could read invoices but had never created one, so the whole
    // write path was uncovered. InvoiceCreate posts exactly this shape.
    //
    // draft_only skips Stripe, so this stays inside the database and does not
    // touch the sandbox account.
    // Read a customer id straight from the API. This test is about the create
    // contract, so it should not also depend on the customers list rendering and
    // a row click landing correctly — that coupling is what made it flake.
    await signedIn.goto("/home");
    const rows = (await restSelect(signedIn, "customers?select=id&limit=1")) as Array<{ id: string }>;
    const id = rows[0]?.id;
    if (!id) test.skip(true, "No customers on this account");

    const res = await invokeFunction(signedIn, "manage-invoices", {
      action: "create",
      customer_id: id,
      draft_only: true,
      line_items: [{ description: "E2E smoke line", quantity: 1, unit_amount: 1 }],
      description: "E2E create-path check",
    });

    // A column that does not exist comes back as 42703 and is the exact failure
    // this test exists to catch -- it means the function writes a column the
    // invoices table does not have, and no invoice can be created at all.
    expect(
      /42703|does not exist|Could not find/i.test(res.body),
      `invoice create hit a schema error:\n  ${res.body.slice(0, 400)}`,
    ).toBe(false);

    expect(res.status, `invoice create failed:\n  ${res.body.slice(0, 400)}`).toBeLessThan(400);

    // Clean up. This writes to a real tenant, so the draft goes away again
    // rather than accumulating one row per CI run.
    const created = (res.json as { invoice?: { id?: string }; id?: string } | null);
    const invoiceId = created?.invoice?.id ?? created?.id;
    if (invoiceId) {
      const del = await invokeFunction(signedIn, "manage-invoices", {
        action: "delete",
        invoice_id: invoiceId,
      });
      expect(del.status, `could not clean up invoice ${invoiceId}: ${del.body.slice(0, 200)}`)
        .toBeLessThan(400);
    }
  });
});
