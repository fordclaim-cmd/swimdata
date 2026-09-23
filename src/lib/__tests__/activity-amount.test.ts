import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { activityAmountSuffix } from "../activity-amount";

/**
 * JB-08 review. Activity metadata holds amounts in two units: CollectPayment
 * writes amount_cents, Expenses and the autopay link write dollars under
 * `amount`. The feed used to read only `amount` as dollars, so once creates
 * were logged a $100.00 deposit (written as amount: 10000 cents) would have
 * read "$10,000.00". Amounts here stay under 1,000 so the locale's thousands
 * separator cannot matter.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.resolve(HERE, "../../..", rel), "utf8");

describe("activityAmountSuffix", () => {
  it("renders a cents amount as dollars", () => {
    expect(activityAmountSuffix({ deposit: true, amount_cents: 10000 })).toBe(" — $100.00");
  });

  it("prefers amount_cents over a dollar amount", () => {
    expect(activityAmountSuffix({ amount_cents: 4550, amount: 9 })).toBe(" — $45.50");
  });

  it("falls back to the dollar amount or total", () => {
    expect(activityAmountSuffix({ amount: 45.5 })).toBe(" — $45.50");
    expect(activityAmountSuffix({ total: 12 })).toBe(" — $12.00");
  });

  it("returns null when there is no numeric amount", () => {
    expect(activityAmountSuffix({})).toBeNull();
    expect(activityAmountSuffix(null)).toBeNull();
    expect(activityAmountSuffix(undefined)).toBeNull();
    expect(activityAmountSuffix({ amount_cents: "100" })).toBeNull();
  });
});

describe("activity amount wiring", () => {
  it("Collect Deposit logs its amount in cents under amount_cents", () => {
    const src = read("src/pages/CollectDeposit.tsx");
    expect(src).toContain("amount_cents: recordedCents");
    expect(src).not.toContain("amount: recordedCents");
  });

  it("the activity feed formats amounts through activity-amount", () => {
    const src = read("src/components/ActivityFeedSheet.tsx");
    expect(src).toMatch(/from "@\/lib\/activity-amount"/);
  });
});
