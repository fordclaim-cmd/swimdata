import { describe, it, expect, vi, beforeEach } from "vitest";
import { eqValue, failed, fakeSupabase, ok, type FakeCall } from "@/test/fake-supabase";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fake-supabase")).fakeSupabase.client,
}));

import { replaceQuoteLineItems } from "@/lib/quote-line-items";

/**
 * QT-10. The quote page's line editor deleted every line on the quote, then
 * inserted the new set. When the insert failed the quote was left with no
 * lines and its old total. The replacement now inserts first and removes the
 * old rows by id afterwards, and undoes its own insert when that removal
 * fails, so no failure leaves a priced quote with nothing on it.
 */

const ROWS = [
  { description: "Pump: rebuild", quantity: 1, unit_amount: 10000, amount: 10000, sort_order: 0, product_id: null },
  { description: "Filter: clean", quantity: 2, unit_amount: 2500, amount: 5000, sort_order: 1, product_id: "p-1" },
];

/** A short label per call, in the order the requests went out. */
const trail = () =>
  fakeSupabase.calls.map((c) => {
    const ids = c.filters.find((f) => f.method === "in")?.args[1];
    return `${c.op} ${c.table}${ids ? ` in ${JSON.stringify(ids)}` : ""}`;
  });

const isDeleteOf = (call: FakeCall, ids: string[]) =>
  call.op === "delete" && JSON.stringify(call.filters.find((f) => f.method === "in")?.args[1]) === JSON.stringify(ids);

describe("replaceQuoteLineItems", () => {
  beforeEach(() => {
    fakeSupabase.reset();
  });

  it("reads the old ids, inserts the new lines, then removes exactly the old ids, in that order", async () => {
    fakeSupabase.respond((call) => {
      if (call.op === "select") return ok([{ id: "old-1" }, { id: "old-2" }]);
      if (call.op === "insert") return ok([{ id: "new-1" }, { id: "new-2" }]);
      if (call.op === "delete") return ok([{ id: "old-1" }, { id: "old-2" }]);
      return ok(null);
    });

    await replaceQuoteLineItems("q-1", ROWS);

    expect(trail()).toEqual([
      "select quote_line_items",
      "insert quote_line_items",
      'delete quote_line_items in ["old-1","old-2"]',
    ]);
    expect(eqValue(fakeSupabase.calls[0], "quote_id")).toBe("q-1");
    // Every row is written onto the quote being replaced, whatever else it carries.
    expect(fakeSupabase.calls[1].payload).toEqual(ROWS.map((r) => ({ quote_id: "q-1", ...r })));
    // The removal is fenced to this quote as well as to the ids.
    expect(eqValue(fakeSupabase.calls[2], "quote_id")).toBe("q-1");
  });

  it("a failed insert removes nothing and throws", async () => {
    fakeSupabase.respond((call) => {
      if (call.op === "select") return ok([{ id: "old-1" }]);
      if (call.op === "insert") return failed("network dropped");
      return ok([]);
    });

    await expect(replaceQuoteLineItems("q-1", ROWS)).rejects.toThrow("network dropped");
    expect(fakeSupabase.calls.filter((c) => c.op === "delete")).toEqual([]);
  });

  it("a failed read changes nothing and throws", async () => {
    fakeSupabase.respond(() => failed("timeout"));
    await expect(replaceQuoteLineItems("q-1", ROWS)).rejects.toThrow("Could not read this quote's lines; nothing was changed.");
    expect(trail()).toEqual(["select quote_line_items"]);
  });

  it("a failed removal of the old lines takes the new ones back out and throws its error", async () => {
    fakeSupabase.respond((call) => {
      if (call.op === "select") return ok([{ id: "old-1" }]);
      if (call.op === "insert") return ok([{ id: "new-1" }, { id: "new-2" }]);
      if (isDeleteOf(call, ["old-1"])) return failed("deadlock detected");
      if (isDeleteOf(call, ["new-1", "new-2"])) return ok([{ id: "new-1" }, { id: "new-2" }]);
      return ok(null);
    });

    await expect(replaceQuoteLineItems("q-1", ROWS)).rejects.toThrow("deadlock detected");
    expect(trail()).toEqual([
      "select quote_line_items",
      "insert quote_line_items",
      'delete quote_line_items in ["old-1"]',
      'delete quote_line_items in ["new-1","new-2"]',
    ]);
  });

  it("a removal that deletes nothing (refused by RLS) is undone and reported as a permission problem", async () => {
    fakeSupabase.respond((call) => {
      if (call.op === "select") return ok([{ id: "old-1" }]);
      if (call.op === "insert") return ok([{ id: "new-1" }]);
      if (isDeleteOf(call, ["old-1"])) return ok([]);
      if (isDeleteOf(call, ["new-1"])) return ok([{ id: "new-1" }]);
      return ok(null);
    });

    await expect(replaceQuoteLineItems("q-1", ROWS)).rejects.toThrow("You don't have permission to change this quote's lines.");
    expect(fakeSupabase.calls.filter((c) => isDeleteOf(c, ["new-1"]))).toHaveLength(1);
  });

  it("when the undo fails too, it says the lines may show twice", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeSupabase.respond((call) => {
      if (call.op === "select") return ok([{ id: "old-1" }]);
      if (call.op === "insert") return ok([{ id: "new-1" }]);
      if (call.op === "delete") return failed("connection reset");
      return ok(null);
    });

    await expect(replaceQuoteLineItems("q-1", ROWS)).rejects.toThrow(
      "The new lines were saved but the old ones couldn't be removed, so the quote may show its lines twice. Open it and save again.",
    );
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("with no new lines it only removes the old ones", async () => {
    fakeSupabase.respond((call) => {
      if (call.op === "select") return ok([{ id: "old-1" }]);
      if (call.op === "delete") return ok([{ id: "old-1" }]);
      return ok(null);
    });

    await replaceQuoteLineItems("q-1", []);
    expect(trail()).toEqual(["select quote_line_items", 'delete quote_line_items in ["old-1"]']);
  });

  it("a quote with no lines yet gets its new lines and no delete", async () => {
    fakeSupabase.respond((call) => {
      if (call.op === "select") return ok([]);
      if (call.op === "insert") return ok([{ id: "new-1" }, { id: "new-2" }]);
      return ok(null);
    });

    await replaceQuoteLineItems("q-1", ROWS);
    expect(trail()).toEqual(["select quote_line_items", "insert quote_line_items"]);
  });
});
