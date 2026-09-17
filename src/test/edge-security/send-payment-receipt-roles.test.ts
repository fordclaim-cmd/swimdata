import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * ONLY THE PEOPLE WHO TAKE PAYMENTS MAY HAVE THE COMPANY EMAIL A RECEIPT (IP-28).
 *
 * send-payment-receipt admitted owner, dispatcher, office AND tech, on the
 * premise that "every other member role reaches the Collect* screens". It does
 * not: Collect Payment, Collect Deposit and the charge detail page all gate on
 * isAdmin || isManager, and manage-invoices and collect-deposit refuse everyone
 * else. In invoice mode the amount is the caller's, so a technician could have
 * the company email any customer a receipt for any amount.
 *
 * The server and the screens have to agree. If office staff are ever to take
 * payments, both change together, and this test is where that shows.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const FN = "supabase/functions/send-payment-receipt/index.ts";
const SCREENS = ["src/pages/CollectPayment.tsx", "src/pages/CollectDeposit.tsx", "src/pages/PaymentDetail.tsx"];

describe("send-payment-receipt roles (IP-28)", () => {
  it("admits owners and dispatchers only", () => {
    const src = read(FN);
    const call = /requireTenant\(req,\s*\{([^}]*)\}\)/.exec(src);
    expect(call, "send-payment-receipt no longer calls requireTenant with options").not.toBeNull();
    const options = call![1];
    expect(options).toMatch(/roles:\s*\["owner", "dispatcher"\]/);
    for (const role of ["tech", "office", "read_only", "agent", "reporter"]) {
      expect(options, role).not.toContain(`"${role}"`);
    }
  });

  it("matches every screen that sends one, each gated on admin or manager", () => {
    for (const screen of SCREENS) {
      const src = read(screen);
      expect(src, screen).toContain("const canAccess = isAdmin || isManager");
      expect(src, screen).toMatch(/functions\.invoke\("send-payment-receipt"/);
    }
  });
});
