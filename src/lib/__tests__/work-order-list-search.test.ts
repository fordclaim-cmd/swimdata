/**
 * Searching the work order list (WO-13).
 *
 * The Property column shows a work order's own address (location_override),
 * then its linked pool, then the client's own address, and New Work Order
 * writes the client's address into location_override whenever no pool is
 * picked. Search looked only at the client's name, the title, the type and a
 * linked pool's street, so typing the street shown on a row found nothing.
 */
import { describe, it, expect } from "vitest";
import {
  formatWorkOrderAddress,
  matchesWorkOrderSearch,
  resolveWorkOrderAddress,
  type WorkOrderListRow,
} from "@/lib/work-order-list-search";

const client = { name: "Bravo Pools Client", address: "9 Billing Way", city: "Tequesta", state: "FL", zip: "33469" };
const pool = { name: "Back Pool", address: "12 Linked Loop", city: "Jupiter", state: "FL", zip: "33458" };

const overrideRow: WorkOrderListRow = {
  title: "Service Call",
  work_order_type: "Service Call",
  location_override: { name: "Client address", address: "44 Override Ave", city: "Hobe Sound", state: "FL", zip: "33455" },
  locations: null,
  customers: client,
};
const linkedRow: WorkOrderListRow = {
  title: "Heater will not fire",
  work_order_type: "Repair",
  location_override: null,
  locations: pool,
  customers: client,
};
const clientOnlyRow: WorkOrderListRow = {
  title: "Filter Clean",
  work_order_type: "Filter Clean",
  location_override: null,
  locations: null,
  customers: client,
};

describe("matchesWorkOrderSearch", () => {
  it("finds a work order by its own address: street, city and zip", () => {
    expect(matchesWorkOrderSearch(overrideRow, "44 Override")).toBe(true);
    expect(matchesWorkOrderSearch(overrideRow, "Hobe Sound")).toBe(true);
    expect(matchesWorkOrderSearch(overrideRow, "33455")).toBe(true);
  });

  it("finds a work order by its linked pool's street and city", () => {
    expect(matchesWorkOrderSearch(linkedRow, "12 Linked")).toBe(true);
    expect(matchesWorkOrderSearch(linkedRow, "Jupiter")).toBe(true);
  });

  it("finds a work order by the client's own address when there is no override or pool", () => {
    expect(matchesWorkOrderSearch(clientOnlyRow, "9 Billing")).toBe(true);
    expect(matchesWorkOrderSearch(clientOnlyRow, "Tequesta")).toBe(true);
  });

  it("passes an override holding only a map position through to the linked pool, as the column does", () => {
    const row: WorkOrderListRow = { ...linkedRow, location_override: { lat: 26.9, lng: -80.1 } as WorkOrderListRow["location_override"] };
    expect(resolveWorkOrderAddress(row)).toEqual(pool);
    expect(matchesWorkOrderSearch(row, "12 Linked Loop")).toBe(true);
  });

  it("still finds the client name, the title and the type", () => {
    expect(matchesWorkOrderSearch(linkedRow, "bravo pools")).toBe(true);
    expect(matchesWorkOrderSearch(linkedRow, "heater")).toBe(true);
    expect(matchesWorkOrderSearch(linkedRow, "repair")).toBe(true);
  });

  it("ignores case and surrounding spaces, and an empty search matches everything", () => {
    expect(matchesWorkOrderSearch(overrideRow, "  44 OVERRIDE ave ")).toBe(true);
    expect(matchesWorkOrderSearch(overrideRow, "")).toBe(true);
    expect(matchesWorkOrderSearch(overrideRow, "   ")).toBe(true);
  });

  it("does not match text the row does not show", () => {
    // The client's own street is not what an override row shows.
    expect(matchesWorkOrderSearch(overrideRow, "9 Billing Way")).toBe(false);
    expect(matchesWorkOrderSearch(linkedRow, "44 Override")).toBe(false);
    expect(matchesWorkOrderSearch({ title: null, customers: null, locations: null, location_override: null }, "anything")).toBe(false);
  });
});

describe("formatWorkOrderAddress", () => {
  it("reads '—' for no address, and joins the parts it has", () => {
    expect(formatWorkOrderAddress(null)).toBe("—");
    expect(formatWorkOrderAddress(undefined)).toBe("—");
    expect(formatWorkOrderAddress({ address: "1 A St", city: null, state: "FL", zip: "" })).toBe("1 A St, FL");
  });
});
