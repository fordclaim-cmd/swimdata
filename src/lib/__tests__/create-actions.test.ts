/**
 * What the desktop '+' offers each role (XC-14).
 *
 * A read-only seat was cast to 'agent' and offered Client and Work order, both
 * of which the database's role fence refuses for read_only.
 */
import { describe, it, expect } from "vitest";
import { visibleCreateActions } from "@/lib/create-actions";

const labels = (role: Parameters<typeof visibleCreateActions>[0]): string[] =>
  visibleCreateActions(role).map((a) => a.label);

describe("visibleCreateActions", () => {
  it("offers a read-only seat nothing", () => {
    expect(labels("reporter")).toEqual([]);
  });

  it("offers office and field staff a client and a work order", () => {
    expect(labels("office")).toEqual(["Client", "Work order"]);
    expect(labels("agent")).toEqual(["Client", "Work order"]);
  });

  it("offers the owner and a manager everything", () => {
    const all = ["Client", "Work order", "Quote", "Job", "Invoice"];
    expect(labels("admin")).toEqual(all);
    expect(labels("manager")).toEqual(all);
  });
});
