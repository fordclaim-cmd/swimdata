import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  invoiceVoidDecision,
  officeOffersVoid,
  stripeVoidRefusal,
  syncMayOverwriteWithVoid,
  VOIDABLE_INVOICE_STATUSES,
} from "../../../supabase/functions/_shared/invoice-void";
import { mergeStripeInvoiceSync } from "../../../supabase/functions/_shared/invoice-sync";

/**
 * A PAID, WRITTEN-OFF OR REFUNDED INVOICE CAN'T BE VOIDED (IP-22), AND THE LIST
 * SAYS WHAT ITS SEND AND VOID REALLY DO (IP-24).
 *
 * manage-invoices' void read only stripe_invoice_id. An invoice with no Stripe
 * twin (every cash, check and Collect Payment invoice) was voided whatever its
 * status, and the Stripe branch threw "Cannot void a paid invoice" into a catch
 * that swallowed any message containing "void", then voided the row anyway. The
 * list's bulk Void sends every selected row, so one click voided paid and
 * written-off invoices and took their money out of the totals. sync did the
 * same thing one step later: Stripe's "void" (which write_off itself sets on
 * the Stripe twin) was written over a local bad_debt or paid status.
 *
 * The rule is _shared/invoice-void.ts. The first half of this file pins it; the
 * second half pins that the action, sync and the screens that offer Void ask it.
 * A missing anchor THROWS, so an edit that moves one turns this suite red rather
 * than checking an empty string. scripts/money-guards-wired.mjs checks the files
 * still exist.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const MANAGE_INVOICES = "supabase/functions/manage-invoices/index.ts";
const INVOICES_LIST = "src/pages/Invoices.tsx";
const INVOICE_DETAIL = "src/pages/InvoiceDetail.tsx";
const CUSTOMER_DETAIL = "src/pages/CustomerDetail.tsx";

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

/** Position of `needle` in `block`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string): number {
  const i = block.indexOf(needle);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

const action = (name: string, next: string) =>
  slice(read(MANAGE_INVOICES), `if (action === "${name}") {`, `if (action === "${next}") {`, MANAGE_INVOICES);

const inv = (status: string | null | undefined, amount_due = 10_000, amount_paid = 0) => ({ status, amount_due, amount_paid });

describe("invoiceVoidDecision: only an invoice with nothing settled on it is voided", () => {
  it("voids a draft, a sent invoice and a part-paid one, keeping what was paid", () => {
    expect(invoiceVoidDecision(inv("draft"))).toEqual({ kind: "void" });
    expect(invoiceVoidDecision(inv("sent"))).toEqual({ kind: "void" });
    // The invoice page has always offered Void on a part-paid invoice, and void
    // keeps amount_paid, so the payment stays on the books.
    expect(invoiceVoidDecision(inv("partial", 20_000, 5_000))).toEqual({ kind: "void" });
    // Nothing billed and nothing paid is not "fully collected".
    expect(invoiceVoidDecision(inv("sent", 0, 0))).toEqual({ kind: "void" });
  });

  it("answers an invoice that is already void without voiding it again", () => {
    expect(invoiceVoidDecision(inv("void"))).toEqual({ kind: "already_void" });
  });

  it("refuses a paid invoice, and one whose status lags behind money that covers it", () => {
    const paid = invoiceVoidDecision(inv("paid", 10_000, 10_000));
    expect(paid.kind).toBe("refuse");
    expect(paid.kind === "refuse" && paid.code).toBe("paid");
    expect(paid.kind === "refuse" && paid.message).toMatch(/Refund the payment instead/);
    for (const status of ["draft", "sent", "partial"]) {
      const d = invoiceVoidDecision(inv(status, 10_000, 10_000));
      expect(d.kind === "refuse" && d.code, status).toBe("paid");
      expect(invoiceVoidDecision(inv(status, 10_000, 12_000)).kind, `${status} overpaid`).toBe("refuse");
    }
  });

  it("refuses a written-off invoice and a refunded one, each with its own reason", () => {
    const bad = invoiceVoidDecision(inv("bad_debt", 15_000, 0));
    expect(bad.kind === "refuse" && bad.code).toBe("written_off");
    expect(bad.kind === "refuse" && bad.message).toMatch(/written off as bad debt/);
    for (const status of ["refunded", "partially_refunded"]) {
      const d = invoiceVoidDecision(inv(status, 10_000, 4_000));
      expect(d.kind === "refuse" && d.code, status).toBe("refunded");
      expect(d.kind === "refuse" && d.message, status).toMatch(/refund record is kept/);
    }
  });

  it("fails closed on a status it does not know", () => {
    for (const status of ["open", null, undefined, "", "uncollectible"]) {
      const d = invoiceVoidDecision(inv(status));
      expect(d.kind === "refuse" && d.code, String(status)).toBe("not_voidable");
      expect(d.kind === "refuse" && d.message).toBe("Only a draft, sent or part-paid invoice can be voided.");
    }
  });

  it("the statuses the conditional update may match are exactly the ones it voids", () => {
    expect([...VOIDABLE_INVOICE_STATUSES]).toEqual(["draft", "sent", "partial"]);
    for (const status of VOIDABLE_INVOICE_STATUSES) expect(invoiceVoidDecision(inv(status)).kind).toBe("void");
  });
});

describe("stripeVoidRefusal: Stripe's own word decides a Stripe-linked invoice", () => {
  it("refuses only what Stripe calls paid", () => {
    const r = stripeVoidRefusal("paid");
    expect(r?.code).toBe("paid_in_stripe");
    expect(r?.message).toMatch(/Stripe shows this invoice as paid/);
    for (const status of ["open", "draft", "void", "uncollectible", null, undefined]) {
      expect(stripeVoidRefusal(status), String(status)).toBeNull();
    }
  });
});

describe("officeOffersVoid: the list, its cards and the invoice page offer Void on the same invoices", () => {
  it("offers it on a sent or part-paid invoice", () => {
    expect(officeOffersVoid(inv("sent"))).toBe(true);
    expect(officeOffersVoid(inv("partial", 20_000, 5_000))).toBe(true);
  });

  it("does not offer it on a draft, a closed invoice or a part-paid one that is fully collected", () => {
    for (const status of ["draft", "paid", "bad_debt", "void", "refunded", "partially_refunded", "open", null]) {
      expect(officeOffersVoid(inv(status)), String(status)).toBe(false);
    }
    expect(officeOffersVoid(inv("partial", 20_000, 20_000))).toBe(false);
  });
});

describe("syncMayOverwriteWithVoid: Stripe's void never erases money or a write-off recorded here", () => {
  it("keeps paid, written-off and refunded statuses", () => {
    for (const status of ["paid", "bad_debt", "refunded", "partially_refunded"]) {
      expect(syncMayOverwriteWithVoid(status), status).toBe(false);
    }
    for (const status of ["draft", "sent", "partial", "void", null]) {
      expect(syncMayOverwriteWithVoid(status), String(status)).toBe(true);
    }
  });
});

describe("manage-invoices enforces the void rule", () => {
  it("imports the shared rule", () => {
    expect(read(MANAGE_INVOICES)).toContain('from "../_shared/invoice-void.ts"');
  });

  it("void: reads the money, refuses before Stripe, never guesses from a message, and voids conditionally", () => {
    const block = action("void", "write_off");
    const where = "manage-invoices void";
    const select = /\.select\("([^"]*)"\)/.exec(block);
    expect(select, "void reads nothing").not.toBeNull();
    for (const col of ["status", "amount_due", "amount_paid", "stripe_invoice_id"]) {
      expect(select![1].split(",").map((c) => c.trim()), `void does not read ${col}`).toContain(col);
    }
    const rule = at(block, "invoiceVoidDecision(", where);
    const refusal = at(block, "status: 409", where);
    const firstStripe = at(block, "stripe.", where);
    expect(rule, "the void rule runs after a Stripe call").toBeLessThan(firstStripe);
    expect(refusal, "the refusal is answered after a Stripe call").toBeLessThan(firstStripe);
    at(block, "stripeVoidRefusal(", where);

    expect(block, "a Stripe error is still judged by its message").not.toContain('.includes("void")');
    expect(block, "a Stripe error is still judged by its message").not.toContain('.includes("already")');

    at(block, '.in("status", [...VOIDABLE_INVOICE_STATUSES])', where);
    at(block, '.select("id")', where);
    const updates = [...block.matchAll(/\.update\(/g)];
    expect(updates.length, "void writes the invoice in more than one place").toBe(1);
  });

  it("sync never writes Stripe's void over a paid, written-off or refunded invoice", () => {
    // Sync writes only what mergeStripeInvoiceSync decides (IP-16), so the
    // void rule lives in that merge, and it must agree with the shared rule.
    const block = action("sync", "void");
    at(block, "mergeStripeInvoiceSync(", "manage-invoices sync");
    expect(block, "sync writes a status the merge did not decide").toContain("status: merge.patch.status");
    for (const status of ["draft", "sent", "partial", "paid", "void", "bad_debt", "refunded", "partially_refunded"]) {
      for (const paid of [0, 2_000]) {
        const merge = mergeStripeInvoiceSync(
          { status, amount_due: 10_000, amount_paid: paid },
          { status: "void", amount_due: 10_000, amount_paid: 0, paid_at_unix: null, refunds_netted: true },
        );
        const wroteVoid = merge.patch.status === "void";
        if (wroteVoid) expect(syncMayOverwriteWithVoid(status), `${status} with ${paid} paid was voided by sync`).toBe(true);
        if (!syncMayOverwriteWithVoid(status)) expect(merge.statusSynced, status).toBe(false);
      }
    }
  });
});

describe("the screens offer Void only where the rule allows it", () => {
  it("the list's rows and cards and the invoice page ask the shared rule", () => {
    for (const file of [INVOICES_LIST, INVOICE_DETAIL, CUSTOMER_DETAIL]) {
      const src = read(file);
      expect(src, file).toMatch(/import \{[^}]*\bofficeOffersVoid\b[^}]*\} from "(\.\.\/)+supabase\/functions\/_shared\/invoice-void"/);
      expect(src, file).toContain("officeOffersVoid(");
      expect(src, file).not.toMatch(/\[\s*"sent",\s*"open"\s*\]\.includes/);
    }
    // Three places in the list: the row menu, the card's action strip, the card's Void.
    expect([...read(INVOICES_LIST).matchAll(/officeOffersVoid\(inv\)/g)].length).toBeGreaterThanOrEqual(3);
  });

  it("bulk void reports each refusal with its reason", () => {
    const src = read(INVOICES_LIST);
    const bulk = slice(src, "const handleBulkVoid = async", "const handleSaveRecurring = async", INVOICES_LIST);
    at(bulk, "extractEdgeFunctionError(", "handleBulkVoid");
    at(bulk, "Some invoices could not be voided", "handleBulkVoid");
  });

  it("a refused action shows the server's reason, not a generic failure", () => {
    for (const file of [INVOICES_LIST, INVOICE_DETAIL, CUSTOMER_DETAIL]) {
      const src = read(file);
      const handler = src.slice(src.indexOf("const handleAction = async"));
      expect(handler.slice(0, 900), file).toMatch(/throw new Error\(await extractEdgeFunctionError\(error, data\)\)/);
    }
  });
});

describe("the list's Send says what it does (IP-24)", () => {
  // The wording itself lives in src/lib/invoice-finalize-outcome.ts and is
  // unit-tested there: "Marked as sent" when nobody was contacted, "Invoice
  // sent" only when Stripe emailed the customer.
  it("finalize toasts through the shared outcome and is labelled by what it will do", () => {
    for (const file of [INVOICES_LIST, CUSTOMER_DETAIL]) {
      const src = read(file);
      expect(src, file).not.toContain('"Invoice sent"');
      const handler = src.slice(src.indexOf("const handleAction = async"));
      expect(handler.slice(0, 1400), file).toContain("finalizeOutcomeToast(data, stripeInvoiceId)");
    }
    const list = read(INVOICES_LIST);
    const finalizeSites = [...list.matchAll(/handleAction\(inv\.id, "finalize", inv\.stripe_invoice_id\)/g)];
    expect(finalizeSites.length, "the list no longer has a row and a card finalize").toBe(2);
    for (const site of finalizeSites) {
      const after = list.slice(site.index, (site.index ?? 0) + 600);
      expect(after, "a finalize entry point is not labelled by finalizeActionLabel").toMatch(/finalizeActionLabel\(inv\.stripe_invoice_id\)/);
      expect(after).not.toMatch(/Send Invoice|\/>\s*Send\s*</);
    }
  });
});
