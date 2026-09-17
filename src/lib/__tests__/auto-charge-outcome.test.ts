import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { autoChargeOutcome } from "@/lib/auto-charge-outcome";

/**
 * WHAT THE INVOICE PAGE TELLS THE OFFICE AFTER CHARGE CARD / CHARGE ACH (IP-11).
 *
 * auto_charge answers HTTP 200 with `success: paymentIntent.status ===
 * "succeeded"` and credits the invoice only then. A saved bank account's
 * off-session debit comes back "processing", which is the normal ACH path: the
 * webhook credits it days later, and it can still fail. The page threw only on
 * an `error`, so every 200 toasted "Payment collected successfully!" and logged
 * a completed payment while the invoice stayed unpaid.
 */

describe("autoChargeOutcome", () => {
  it("success is money collected, whichever writer credited it", () => {
    expect(autoChargeOutcome({ success: true, status: "succeeded" }, { isCard: true })).toMatchObject({
      kind: "collected",
      title: "Payment collected successfully!",
    });
    expect(autoChargeOutcome({ success: true, already_recorded: true }, { isCard: false }).kind).toBe("collected");
  });

  it("a processing bank debit is submitted, not collected, and says not to charge again", () => {
    const o = autoChargeOutcome({ success: false, status: "processing" }, { isCard: false });
    expect(o.kind).toBe("submitted");
    expect(o.title).toBe("Bank payment submitted");
    expect(o.title).not.toMatch(/collected/i);
    expect(o.description).toMatch(/don't charge again/i);
    expect(autoChargeOutcome({ success: false, status: "processing" }, { isCard: true })).toMatchObject({
      kind: "submitted",
      title: "Payment submitted",
    });
  });

  it("everything else is not collected, and names what Stripe said", () => {
    const cases: Array<[unknown, string]> = [
      [{ success: false, status: "requires_action" }, "requires_action"],
      [{ success: false, status: "requires_payment_method" }, "requires_payment_method"],
      [{ success: false, status: "canceled" }, "canceled"],
      [{ success: false, status: "something_new" }, "something_new"],
      [{ success: false }, "no status"],
      [{}, "no status"],
    ];
    for (const [data, named] of cases) {
      const o = autoChargeOutcome(data as Parameters<typeof autoChargeOutcome>[0], { isCard: true });
      expect(o.kind, JSON.stringify(data)).toBe("not_collected");
      expect(o.title).toBe("Payment not collected");
      expect(o.title).not.toMatch(/collected successfully/);
      expect(o.description).toContain(named);
    }
    expect(autoChargeOutcome(null, { isCard: true }).kind).toBe("not_collected");
    expect(autoChargeOutcome(undefined, { isCard: false }).kind).toBe("not_collected");
    expect(autoChargeOutcome({ success: false, status: "requires_action" }, { isCard: true }).description).toMatch(/confirm/);
  });

  it("success must be exactly true", () => {
    expect(autoChargeOutcome({ success: "true", status: "succeeded" }, { isCard: true }).kind).toBe("not_collected");
  });
});

describe("the invoice page uses it", () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const ROOT = path.resolve(HERE, "..", "..", "..");
  const page = readFileSync(path.join(ROOT, "src/pages/InvoiceDetail.tsx"), "utf8").replace(/\r\n/g, "\n");
  const start = page.indexOf("const handleAutoCharge");
  const end = page.indexOf("// Fetch location if linked");
  const handler = page.slice(start, end);

  it("finds the handler", () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
  });

  it("reads the outcome and the refusal code instead of assuming success", () => {
    expect(handler).toContain("autoChargeOutcome(");
    expect(handler).toContain("extractEdgeFunctionErrorDetails(");
    expect(handler).toContain('code === "payment_in_flight"');
    expect(handler).not.toMatch(/toast\(\{\s*title:\s*"Payment collected successfully!"\s*\}\)/);
  });

  it("a check that could not finish says nothing was charged and leaves the button free for another try", () => {
    const check = handler.indexOf('code === "in_flight_check_incomplete"');
    expect(check, "the handler maps in_flight_check_incomplete").toBeGreaterThanOrEqual(0);
    const branch = handler.slice(check, handler.indexOf("return;", check));
    expect(branch).toContain("Charge not attempted");
    // Stripe or the ledger may answer next time, so this must not lock Charge
    // the way a payment already in progress does.
    expect(branch).not.toContain("setChargeSubmittedFor(");
  });

  it("a refusal for a payment already in progress is worded for one still clearing and one not yet recorded", () => {
    expect(handler).toContain('"Not charged: a payment for this invoice is already in progress"');
    expect(handler).not.toContain('"A payment is already clearing"');
  });

  it("logs a completed payment only for money collected, and locks the button after a submitted one", () => {
    const collected = handler.indexOf('outcome.kind === "collected"');
    const logged = handler.indexOf('logActivity({ action: "completed"');
    expect(collected).toBeGreaterThanOrEqual(0);
    expect(logged).toBeGreaterThan(collected);
    expect(handler.indexOf('logActivity({ action: "completed"', logged + 1), "a second completed log").toBe(-1);
    const submitted = handler.indexOf('outcome.kind === "submitted"');
    expect(submitted).toBeGreaterThanOrEqual(0);
    expect(handler.indexOf("setChargeSubmittedFor(id)", submitted)).toBeGreaterThan(submitted);
    expect(page).toMatch(/disabled=\{[^}]*chargeSubmittedFor === id[^}]*\}/);
  });

  it("while a payment is in progress, Collect Payment warns against charging again but stays open for cash and checks", () => {
    const buttonAt = page.indexOf("navigate(`/invoices/${id}/collect-payment`)");
    expect(buttonAt, "the Collect Payment button").toBeGreaterThanOrEqual(0);
    const button = page.slice(page.lastIndexOf("<Button", buttonAt), page.indexOf("</Button>", buttonAt));
    // collect_payment runs no in-flight check of its own yet (IP-57), so the
    // page says so. Disabling the button would also block recording cash or a
    // check, which cannot take the money twice.
    expect(button).not.toMatch(/disabled=/);
    expect(button).toMatch(/title=\{\s*chargeSubmittedFor === id\s*\?/);
    const warning = page.indexOf('data-testid="payment-in-progress-warning"');
    expect(warning, "a visible warning, not only a tooltip").toBeGreaterThanOrEqual(0);
    expect(page.lastIndexOf("chargeSubmittedFor === id", warning)).toBeGreaterThan(page.indexOf("</DropdownMenu>"));
    const text = page.slice(warning, page.indexOf("</div>", warning));
    expect(text).toMatch(/cash or a check/);
    expect(text).toMatch(/saved card or bank account/);
    expect(text).toMatch(/payment link/);
  });
});
