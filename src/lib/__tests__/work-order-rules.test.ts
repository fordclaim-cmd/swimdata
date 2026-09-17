/**
 * The rules a work order's conversions and edits follow.
 *
 * XC-11: a work order converts once. It counts as converted when its status
 * says so OR a quote or a live job already carries its id, because Archive and
 * the status select can move a converted work order off 'converted'.
 * WO-09: a work order with no client must not put customer=null in the link,
 * and a form must read a typed 'null' as "no client chosen".
 * WO-10: an edit or a reschedule keeps to the 6:00 AM to 8:00 PM window the
 * create form enforces.
 * WO-14: Convert to Quote and Delete are offered only to roles that can finish
 * them: QuoteCreate admits an admin or a manager, and the database deletes a
 * work order only for an owner, a dispatcher or the office.
 */
import { describe, it, expect } from "vitest";
import {
  canDeleteWorkOrder,
  canOpenQuotes,
  conversionRefusal,
  isWorkOrderConverted,
  serviceTimeInWindow,
  uuidParam,
  workOrderConvertPath,
  type WorkOrderConversions,
} from "@/lib/work-order-rules";

const none: WorkOrderConversions = { quotes: [], jobs: [] };
const withQuote: WorkOrderConversions = { quotes: [{ id: "q-1", quote_number: 12 }], jobs: [] };
const withJob: WorkOrderConversions = { quotes: [], jobs: [{ id: "j-1", job_number: 7 }] };

describe("isWorkOrderConverted", () => {
  it("is converted by its status alone", () => {
    expect(isWorkOrderConverted("converted", none)).toBe(true);
    expect(isWorkOrderConverted("converted", null)).toBe(true);
  });

  it("is converted by a linked quote or job whatever its status says", () => {
    expect(isWorkOrderConverted("new", withQuote)).toBe(true);
    expect(isWorkOrderConverted("closed", withJob)).toBe(true);
  });

  it("is open with neither", () => {
    expect(isWorkOrderConverted("new", none)).toBe(false);
    expect(isWorkOrderConverted("triaged", undefined)).toBe(false);
  });
});

describe("conversionRefusal", () => {
  it("fails closed when the work order could not be read", () => {
    expect(conversionRefusal("quote", { failed: true })).toEqual({
      title: "Couldn't check the work order",
      description: "Nothing was saved. There's no way to tell whether it was already converted, so try again.",
    });
  });

  it("refuses a work order that no longer exists", () => {
    expect(conversionRefusal("job", { row: null, conversions: none })?.title).toBe("This work order no longer exists");
  });

  it("names the quote a work order already became", () => {
    const refusal = conversionRefusal("quote", { row: { status: "new" }, conversions: withQuote });
    expect(refusal?.title).toBe("This work order was already converted");
    expect(refusal?.description).toBe("It became Quote #12. Nothing was saved.");
  });

  it("points a second job conversion at the quote", () => {
    const refusal = conversionRefusal("job", { row: { status: "converted" }, conversions: withQuote });
    expect(refusal?.title).toBe("This work order was already converted");
    expect(refusal?.description.endsWith("Convert Quote #12 to a job instead.")).toBe(true);
  });

  it("names a job, and a quote with no number", () => {
    expect(conversionRefusal("quote", { row: { status: "new" }, conversions: withJob })?.description).toContain("Job #7");
    const unnumbered = conversionRefusal("quote", {
      row: { status: "new" },
      conversions: { quotes: [{ id: "q-2", quote_number: null }], jobs: [] },
    });
    expect(unnumbered?.description).toBe("It became Quote. Nothing was saved.");
  });

  it("refuses a work order marked converted with nothing linked", () => {
    const refusal = conversionRefusal("job", { row: { status: "converted" }, conversions: none });
    expect(refusal?.title).toBe("This work order was already converted");
    expect(refusal?.description).toBe("Nothing was saved. Open the work order to see what it became.");
  });

  it("lets an open work order convert", () => {
    expect(conversionRefusal("quote", { row: { status: "new" }, conversions: none })).toBeNull();
    expect(conversionRefusal("job", { row: { status: "triaged" }, conversions: none })).toBeNull();
  });
});

describe("workOrderConvertPath", () => {
  const id = "0b7a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
  const client = "11111111-2222-4333-8444-555555555555";
  const pool = "66666666-7777-4888-9999-aaaaaaaaaaaa";

  it("carries the client, the property and the work order", () => {
    const url = new URL(workOrderConvertPath("quote", { id, customer_id: client, property_id: pool }), "https://x.test");
    expect(url.pathname).toBe("/quotes/new");
    expect(url.searchParams.get("customer")).toBe(client);
    expect(url.searchParams.get("location")).toBe(pool);
    expect(url.searchParams.get("requestId")).toBe(id);
  });

  it("leaves out a missing client and a missing property rather than sending 'null'", () => {
    const path = workOrderConvertPath("job", { id, customer_id: null, property_id: null });
    const url = new URL(path, "https://x.test");
    expect(url.pathname).toBe("/jobs/new");
    expect(url.searchParams.has("customer")).toBe(false);
    expect(url.searchParams.has("location")).toBe(false);
    expect(url.searchParams.get("requestId")).toBe(id);
    expect(path).not.toContain("null");
  });

  it("encodes what it carries", () => {
    const path = workOrderConvertPath("job", { id: "a b&c", customer_id: client, property_id: null });
    expect(new URL(path, "https://x.test").searchParams.get("requestId")).toBe("a b&c");
    expect(path).not.toContain("a b&c");
  });
});

describe("uuidParam", () => {
  it("reads 'null', 'undefined', blank and junk as nothing chosen", () => {
    for (const junk of ["null", "undefined", "", "abc"]) expect(uuidParam(junk)).toBe("");
    expect(uuidParam(null)).toBe("");
  });

  it("keeps a real uuid, in any case", () => {
    expect(uuidParam("11111111-2222-4333-8444-555555555555")).toBe("11111111-2222-4333-8444-555555555555");
    expect(uuidParam("ABCDEF01-2222-4333-8444-555555555555")).toBe("ABCDEF01-2222-4333-8444-555555555555");
  });
});

describe("serviceTimeInWindow", () => {
  it("allows no time at all", () => {
    expect(serviceTimeInWindow("")).toBe(true);
    expect(serviceTimeInWindow(null)).toBe(true);
  });

  it("allows 6:00 AM to 8:00 PM inclusive, with or without seconds", () => {
    for (const t of ["06:00", "20:00", "13:30", "09:00:00"]) expect(serviceTimeInWindow(t), t).toBe(true);
  });

  it("refuses anything outside the window, and anything that is not a time", () => {
    for (const t of ["05:59", "20:01", "20:00:30", "23:00", "25:00", "abc"]) expect(serviceTimeInWindow(t), t).toBe(false);
  });
});

describe("canOpenQuotes", () => {
  it("is true only for an admin or a manager", () => {
    expect(canOpenQuotes("admin")).toBe(true);
    expect(canOpenQuotes("manager")).toBe(true);
    for (const role of ["office", "agent", "reporter", null] as const) expect(canOpenQuotes(role), String(role)).toBe(false);
  });
});

describe("canDeleteWorkOrder", () => {
  const mine = (status: string) => ({ created_by: "u-1", status });
  const theirs = (status: string) => ({ created_by: "someone-else", status });

  it("lets an admin delete any work order, converted or not", () => {
    for (const wo of [mine("new"), theirs("new"), theirs("converted"), { created_by: null, status: "closed" }]) {
      expect(canDeleteWorkOrder({ role: "admin", userId: "u-1" }, wo)).toBe(true);
    }
  });

  it("lets a manager or the office delete only their own unconverted work order", () => {
    for (const role of ["manager", "office"] as const) {
      expect(canDeleteWorkOrder({ role, userId: "u-1" }, mine("new")), `${role} own`).toBe(true);
      expect(canDeleteWorkOrder({ role, userId: "u-1" }, mine("converted")), `${role} own converted`).toBe(false);
      expect(canDeleteWorkOrder({ role, userId: "u-1" }, theirs("new")), `${role} someone else's`).toBe(false);
    }
  });

  it("never offers an agent or a read-only seat a delete the database refuses, even on their own work order", () => {
    for (const role of ["agent", "reporter", null] as const) {
      expect(canDeleteWorkOrder({ role, userId: "u-1" }, mine("new")), String(role)).toBe(false);
      expect(canDeleteWorkOrder({ role, userId: "u-1" }, theirs("new")), String(role)).toBe(false);
    }
  });

  it("does not treat a missing creator and a missing viewer as the same person", () => {
    expect(canDeleteWorkOrder({ role: "office", userId: null }, { created_by: null, status: "new" })).toBe(false);
    expect(canDeleteWorkOrder({ role: "manager" }, { created_by: null, status: "new" })).toBe(false);
  });
});
