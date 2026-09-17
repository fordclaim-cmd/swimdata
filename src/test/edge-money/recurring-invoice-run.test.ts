import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { billedThisMonth, claimAfterFailure } from "../../../supabase/functions/_shared/recurring-invoice-run";

/**
 * THE MONTHLY INVOICE RUN BILLS ONE TENANT PER CALLER, AND EACH CONFIG ONCE (XC-04).
 *
 * generate-recurring-invoices let in any user with an admin row in user_roles
 * and then loaded every tenant's configs, so any company's owner could start
 * billing for every company and read the other tenants' errors back. It checked
 * last_generated_at from its read and stamped it only after Stripe had created,
 * finalized and sent the invoice, so the 05:30 cron and a manual call that
 * overlapped both billed the customer. A failed finalize or send was swallowed:
 * the config was stamped and counted as generated.
 *
 * Now a person is pinned to their own company, the month is claimed by a
 * compare-and-set before Stripe is asked for anything, the Stripe draft cannot
 * finalize or email itself, and a failure keeps the claim only while an invoice
 * it made still exists. The first half of this file pins those decisions. The
 * second half pins the wiring. A missing anchor THROWS; re-anchor it, do not
 * delete it. scripts/money-guards-wired.mjs checks the files still exist.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const RECURRING = "supabase/functions/generate-recurring-invoices/index.ts";

/** Position of `needle` in `block` at or after `from`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string, from = 0): number {
  const i = block.indexOf(needle, from);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

const nothing = { stripeInvoiceCreated: false, stripeInvoiceRemoved: false, localInvoiceCreated: false, localInvoiceRemoved: false };

describe("billedThisMonth", () => {
  const monthStart = "2026-09-01T00:00:00.000Z";

  it("a config never billed, or billed last month, is due", () => {
    expect(billedThisMonth(null, monthStart)).toBe(false);
    expect(billedThisMonth("2026-08-31T23:59:59.999Z", monthStart)).toBe(false);
  });

  it("a config billed this month is not, from the first instant of the month", () => {
    expect(billedThisMonth("2026-09-15T05:30:00.000Z", monthStart)).toBe(true);
    expect(billedThisMonth(monthStart, monthStart)).toBe(true);
  });

  it("compares instants, not strings, so Postgres' +00:00 spelling reads the same as Z", () => {
    expect(billedThisMonth("2026-09-01T00:00:00+00:00", monthStart)).toBe(true);
    expect(billedThisMonth("2026-08-31T23:00:00+00:00", monthStart)).toBe(false);
    // A later hour in a timezone west of UTC is still this month.
    expect(billedThisMonth("2026-08-31T20:30:00-04:00", monthStart)).toBe(true);
  });
});

describe("claimAfterFailure: a failed run gives the month back only when it left nothing behind", () => {
  it("releases when nothing was created", () => {
    expect(claimAfterFailure(nothing)).toBe("release");
  });

  it("releases when the Stripe draft was created and removed (its line item or the invoice insert failed)", () => {
    expect(claimAfterFailure({ ...nothing, stripeInvoiceCreated: true, stripeInvoiceRemoved: true })).toBe("release");
  });

  it("releases when both the Stripe draft and the invoice here were removed", () => {
    expect(
      claimAfterFailure({ stripeInvoiceCreated: true, stripeInvoiceRemoved: true, localInvoiceCreated: true, localInvoiceRemoved: true }),
    ).toBe("release");
  });

  it("keeps the month when the Stripe draft could not be removed", () => {
    expect(claimAfterFailure({ ...nothing, stripeInvoiceCreated: true })).toBe("keep");
    expect(
      claimAfterFailure({ stripeInvoiceCreated: true, stripeInvoiceRemoved: false, localInvoiceCreated: true, localInvoiceRemoved: true }),
    ).toBe("keep");
  });

  it("keeps the month when the invoice here could not be removed", () => {
    expect(
      claimAfterFailure({ stripeInvoiceCreated: true, stripeInvoiceRemoved: true, localInvoiceCreated: true, localInvoiceRemoved: false }),
    ).toBe("keep");
  });

  it("keeps the month when the invoice exists and only finalize or send failed", () => {
    expect(claimAfterFailure({ ...nothing, stripeInvoiceCreated: true, localInvoiceCreated: true })).toBe("keep");
  });
});

describe("generate-recurring-invoices: scoped callers, an atomic claim and a draft that stays a draft", () => {
  it("a person is pinned to their own company and must be its owner", () => {
    const src = read(RECURRING);
    expect(src, "the admin gate still reads user_roles with no company").not.toContain("user_roles");
    expect(src).toMatch(/import \{[^}]*\brequireTenant\b[^}]*\} from "\.\.\/_shared\/tenant\.ts"/);
    expect(src).toMatch(/requireTenant\(req, \{ roles: \["owner"\] \}\)/);
    const query = at(src, '.from("recurring_invoice_configs")', RECURRING);
    const scoped = at(src, "if (scopeCompanyId)", RECURRING, query);
    expect(src.slice(scoped, scoped + 200)).toContain('.eq("company_id", scopeCompanyId)');
  });

  it("the month is claimed by compare-and-set after the skips and before Stripe is asked for anything", () => {
    const src = read(RECURRING);
    const customers = at(src, "stripe.customers.list(", RECURRING);
    const create = at(src, "stripe.invoices.create(", RECURRING);
    const emailSkip = at(src, "customer has no email", RECURRING);
    expect(emailSkip, "the no-email skip runs after a Stripe call").toBeLessThan(customers);

    const claim = at(src, ".update({ last_generated_at: claimAt })", RECURRING);
    expect(claim, "the claim comes after the no-email skip").toBeGreaterThan(emailSkip);
    expect(claim, "Stripe's customer is looked up before the month is claimed").toBeLessThan(customers);
    expect(claim, "the Stripe invoice is created before the month is claimed").toBeLessThan(create);
    const claimStatement = src.slice(claim, at(src, '.select("id")', RECURRING, claim) + 1);
    expect(claimStatement).toContain('.eq("company_id", cfg.company_id)');
    expect(src.slice(claim - 400, claim + 600)).toContain('claim.is("last_generated_at", null)');
    expect(src.slice(claim - 400, claim + 600)).toContain('claim.eq("last_generated_at", cfg.last_generated_at)');
  });

  it("the Stripe draft is created with automatic advance off and switched on only at the explicit finalize", () => {
    const src = read(RECURRING);
    const create = at(src, "stripe.invoices.create(", RECURRING);
    const createArgs = src.slice(create, at(src, "});", RECURRING, create));
    expect(createArgs).toContain("auto_advance: false");
    expect(createArgs).not.toContain("auto_advance: true");
    at(src, "finalizeInvoice(stripeInvoice.id, { auto_advance: true })", RECURRING);
    expect(src, "a comment still says the draft finalizes itself").not.toContain("auto_advance would finalize");
  });

  it("a refused Stripe line item deletes the draft before the invoice here is written", () => {
    const src = read(RECURRING);
    const item = at(src, "stripe.invoiceItems.create(", RECURRING);
    const insert = /\.from\("invoices"\)\s*\.insert\(/.exec(src.slice(item));
    expect(insert, "the invoice insert was not found after the Stripe line item").not.toBeNull();
    const between = src.slice(item, item + insert!.index);
    const caught = at(between, "catch (", "the invoice item failure");
    const del = at(between, "stripe.invoices.del(", "the invoice item failure", caught);
    at(between, "stage.stripeInvoiceRemoved = true", "the invoice item failure", del);
  });

  it("a failed finalize or send is reported by stage, keeps the claim and is not counted as generated", () => {
    const src = read(RECURRING);
    const finalize = at(src, "// Finalize and send via Stripe", RECURRING);
    const generated = at(src, "generated++", RECURRING, finalize);
    const tail = src.slice(finalize, generated);
    const caught = at(tail, "catch (sendErr)", "finalize and send");
    const failure = tail.slice(caught);
    expect(failure).toMatch(/stripeFinalized\s*\?|if \(!?stripeFinalized\)/);
    expect(failure).toContain("did not finalize");
    expect(failure).toContain("finalized at Stripe");
    at(failure, "continue;", "finalize and send");
    expect(src.slice(finalize), "the config is still stamped after the invoice goes out").not.toContain(
      "last_generated_at: new Date()",
    );
  });

  it("releases only its own claim, and only when the failure left nothing behind", () => {
    const src = read(RECURRING);
    const release = at(src, '.eq("last_generated_at", claimedAt)', RECURRING);
    const guard = src.lastIndexOf("if (", release);
    const condition = src.slice(guard, src.indexOf("{", guard));
    expect(condition).toContain("claimedAt &&");
    expect(condition).toContain("claimAfterFailure(");
  });
});
