import { describe, it, expect, vi, beforeEach } from "vitest";
import { eqValue, failed, fakeSupabase, ok, type FakeCall } from "@/test/fake-supabase";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fake-supabase")).fakeSupabase.client,
}));

import { insertQuoteLineRows, replaceQuoteLineItems } from "@/lib/quote-line-items";

/**
 * QT-10. The quote page's line editor deleted every line on the quote, then
 * inserted the new set. When the insert failed the quote was left with no
 * lines and its old total. The replacement now inserts first and removes the
 * old rows by id afterwards. When that removal fails it looks again before it
 * undoes its own insert, because an error does not prove the removal did
 * nothing, and it undoes only while an old line is still there. So no failure
 * leaves a priced quote with nothing on it.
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

/** 1 for the read before the insert, 2 for the re-check after a failed removal. */
const selectNumber = (call: FakeCall) => fakeSupabase.calls.filter((c) => c.op === "select").indexOf(call) + 1;

/** Answers the first read with `before` and the re-check with `after`. */
const lineReads = (call: FakeCall, before: string[], after: string[] | "fails") => {
  if (selectNumber(call) === 1) return ok(before.map((id) => ({ id })));
  return after === "fails" ? failed("upstream timeout") : ok(after.map((id) => ({ id })));
};

const LINES_TWICE =
  "The new lines were saved but the old ones couldn't be removed, so the quote may show its lines twice. Open it and save again.";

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

  it("a failed removal while the old lines are still there takes the new ones back out and throws its error", async () => {
    fakeSupabase.respond((call) => {
      if (call.op === "select") return lineReads(call, ["old-1"], ["old-1", "new-1", "new-2"]);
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
      "select quote_line_items",
      'delete quote_line_items in ["new-1","new-2"]',
    ]);
    // The re-check and the undo are fenced to this quote as well.
    expect(eqValue(fakeSupabase.calls[3], "quote_id")).toBe("q-1");
    expect(eqValue(fakeSupabase.calls[4], "quote_id")).toBe("q-1");
  });

  it("a removal that deletes nothing (refused by RLS) is undone and reported as a permission problem", async () => {
    fakeSupabase.respond((call) => {
      if (call.op === "select") return lineReads(call, ["old-1"], ["old-1", "new-1"]);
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
      if (call.op === "select") return lineReads(call, ["old-1"], ["old-1", "new-1"]);
      if (call.op === "insert") return ok([{ id: "new-1" }]);
      if (call.op === "delete") return failed("connection reset");
      return ok(null);
    });

    await expect(replaceQuoteLineItems("q-1", ROWS)).rejects.toThrow(LINES_TWICE);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("a removal whose response was lost after it committed is not undone", async () => {
    // The DELETE landed but its answer never came back. Undoing now would take
    // the new lines out as well and leave the quote with none.
    fakeSupabase.respond((call) => {
      if (call.op === "select") return lineReads(call, ["old-1"], ["new-1", "new-2"]);
      if (call.op === "insert") return ok([{ id: "new-1" }, { id: "new-2" }]);
      if (isDeleteOf(call, ["old-1"])) return failed("fetch failed");
      return ok([{ id: "new-1" }, { id: "new-2" }]);
    });

    await replaceQuoteLineItems("q-1", ROWS);
    expect(fakeSupabase.calls.filter((c) => isDeleteOf(c, ["new-1", "new-2"]))).toEqual([]);
    expect(trail()).toEqual([
      "select quote_line_items",
      "insert quote_line_items",
      'delete quote_line_items in ["old-1"]',
      "select quote_line_items",
    ]);
  });

  it("a removal that finds the old lines already taken by another save, whose lines are still there, says the lines may show twice", async () => {
    // A double-tap on Save: both saves read [old-1], both insert, the other
    // save's removal takes old-1, and this one's removes nothing. The quote now
    // carries both sets against one total, which is not a success.
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeSupabase.respond((call) => {
      if (call.op === "select") return lineReads(call, ["old-1"], ["other-1", "new-1"]);
      if (call.op === "insert") return ok([{ id: "new-1" }]);
      if (isDeleteOf(call, ["old-1"])) return ok([]);
      return ok([{ id: "new-1" }]);
    });

    await expect(replaceQuoteLineItems("q-1", ROWS)).rejects.toThrow(LINES_TWICE);
    // Nothing is taken out. No old line is left to fall back on, so removing
    // this save's lines could empty the quote if the other save undoes its own.
    expect(trail()).toEqual([
      "select quote_line_items",
      "insert quote_line_items",
      'delete quote_line_items in ["old-1"]',
      "select quote_line_items",
    ]);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("a removal error with a failed re-check undoes nothing and says the lines may show twice", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeSupabase.respond((call) => {
      if (call.op === "select") return lineReads(call, ["old-1"], "fails");
      if (call.op === "insert") return ok([{ id: "new-1" }, { id: "new-2" }]);
      if (isDeleteOf(call, ["old-1"])) return failed("fetch failed");
      return ok([{ id: "new-1" }, { id: "new-2" }]);
    });

    await expect(replaceQuoteLineItems("q-1", ROWS)).rejects.toThrow(LINES_TWICE);
    expect(fakeSupabase.calls.filter((c) => isDeleteOf(c, ["new-1", "new-2"]))).toEqual([]);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("an undo that removes fewer than all the new lines says the lines may show twice", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeSupabase.respond((call) => {
      if (call.op === "select") return lineReads(call, ["old-1"], ["old-1", "new-1", "new-2"]);
      if (call.op === "insert") return ok([{ id: "new-1" }, { id: "new-2" }]);
      if (isDeleteOf(call, ["old-1"])) return failed("deadlock detected");
      if (isDeleteOf(call, ["new-1", "new-2"])) return ok([{ id: "new-1" }]);
      return ok(null);
    });

    await expect(replaceQuoteLineItems("q-1", ROWS)).rejects.toThrow(LINES_TWICE);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("with no new lines, a removal error whose old lines are gone on re-check resolves", async () => {
    fakeSupabase.respond((call) => {
      if (call.op === "select") return lineReads(call, ["old-1"], []);
      if (call.op === "delete") return failed("fetch failed");
      return ok(null);
    });

    await replaceQuoteLineItems("q-1", []);
    expect(trail()).toEqual([
      "select quote_line_items",
      'delete quote_line_items in ["old-1"]',
      "select quote_line_items",
    ]);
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

/**
 * QT-19. Both quote editors uploaded a line's photo but wrote its path on no
 * line, so the photo was lost. quote_line_items.image_url comes back with the
 * held migration 20260917120000. Until that is applied, PostgREST answers a
 * line insert naming the column with PGRST204, so the lines are inserted again
 * without it and the caller is told the photos were dropped.
 */
describe("insertQuoteLineRows (QT-19)", () => {
  beforeEach(() => {
    fakeSupabase.reset();
  });

  const WITH_PHOTO = [
    { ...ROWS[0], image_url: "quote-images/co-1/q-1/0-1.jpg" },
    { ...ROWS[1], image_url: null },
  ];
  const NO_COLUMN = {
    data: null,
    error: { code: "PGRST204", message: "Could not find the 'image_url' column of 'quote_line_items' in the schema cache" },
  };

  it("a line with a photo is inserted with its image_url, and a batch with no photo sends no image_url key", async () => {
    fakeSupabase.respond((call) => ok((call.payload as unknown[]).map((_, i) => ({ id: `new-${i}` }))));

    await expect(insertQuoteLineRows("q-1", WITH_PHOTO)).resolves.toEqual({ ids: ["new-0", "new-1"], photosDropped: false });
    const [withPhoto] = fakeSupabase.calls;
    expect(withPhoto.columns).toBe("id");
    expect(withPhoto.payload).toEqual([
      { quote_id: "q-1", ...ROWS[0], image_url: "quote-images/co-1/q-1/0-1.jpg" },
      { quote_id: "q-1", ...ROWS[1] },
    ]);

    await insertQuoteLineRows("q-1", ROWS);
    const noPhoto = fakeSupabase.calls[1].payload as Array<Record<string, unknown>>;
    expect(noPhoto.every((r) => !("image_url" in r))).toBe(true);
  });

  it("when the database has no image_url column yet (PGRST204 naming image_url), the lines are inserted again without it and photosDropped is true", async () => {
    fakeSupabase.respond((call) => {
      const rows = call.payload as Array<Record<string, unknown>>;
      if (rows.some((r) => "image_url" in r)) return NO_COLUMN;
      return ok(rows.map((_, i) => ({ id: `new-${i}` })));
    });

    await expect(insertQuoteLineRows("q-1", WITH_PHOTO)).resolves.toEqual({ ids: ["new-0", "new-1"], photosDropped: true });
    expect(fakeSupabase.calls).toHaveLength(2);
    expect(fakeSupabase.calls[1].payload).toEqual(ROWS.map((r) => ({ quote_id: "q-1", ...r })));
  });

  it("any other insert error is thrown with no retry", async () => {
    fakeSupabase.respond(() => ({ data: null, error: { code: "42501", message: "new row violates row-level security policy" } }));

    await expect(insertQuoteLineRows("q-1", WITH_PHOTO)).rejects.toThrow("new row violates row-level security policy");
    expect(fakeSupabase.calls).toHaveLength(1);
  });

  it("replaceQuoteLineItems passes image_url through, reads only ids, and reports dropped photos", async () => {
    fakeSupabase.respond((call) => {
      if (call.op === "select") return ok([]);
      const rows = call.payload as Array<Record<string, unknown>>;
      if (rows.some((r) => "image_url" in r)) return NO_COLUMN;
      return ok(rows.map((_, i) => ({ id: `new-${i}` })));
    });

    await expect(replaceQuoteLineItems("q-1", WITH_PHOTO)).resolves.toEqual({ photosDropped: true });
    const inserts = fakeSupabase.calls.filter((c) => c.op === "insert");
    expect((inserts[0].payload as Array<Record<string, unknown>>)[0].image_url).toBe("quote-images/co-1/q-1/0-1.jpg");
    expect(fakeSupabase.calls.filter((c) => c.op === "select").map((c) => c.columns)).toEqual(["id"]);

    fakeSupabase.reset();
    fakeSupabase.respond((call) => (call.op === "select" ? ok([]) : ok([{ id: "new-0" }])));
    await expect(replaceQuoteLineItems("q-1", [WITH_PHOTO[0]])).resolves.toEqual({ photosDropped: false });
  });
});
