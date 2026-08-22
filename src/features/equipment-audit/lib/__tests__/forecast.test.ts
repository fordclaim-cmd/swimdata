import { describe, expect, it } from "vitest";
import { addYears, forecastComponent, forecastStatus, sortForecast } from "../forecast";
import { decodeSerial } from "../serialDecode";
import type { SerialPattern } from "../../types";

const TODAY = "2026-08-15";

describe("forecast", () => {
  it("projects end of life from the install date", () => {
    const item = forecastComponent({
      component: "pump",
      label: "Pump",
      installedOn: "2022-01-01",
      todayIso: TODAY,
    });
    expect(item.expectedLifeYears).toBe(8);
    expect(item.eolDate).toBe("2030-01-01");
    expect(forecastStatus(item)).toBe("ok");
  });

  it("derates salt cells on the coast", () => {
    const item = forecastComponent({
      component: "salt_cell",
      label: "Cell",
      installedOn: "2023-01-01",
      todayIso: TODAY,
      coastal: true,
    });
    expect(item.expectedLifeYears).toBe(3.4);
    expect(forecastStatus(item)).toBe("overdue");
  });

  it("returns unknown when the install date is missing", () => {
    const item = forecastComponent({
      component: "filter",
      label: "Filter",
      installedOn: null,
      todayIso: TODAY,
    });
    expect(item.eolDate).toBeNull();
    expect(forecastStatus(item)).toBe("unknown");
  });

  it("sorts soonest first and unknowns last", () => {
    const items = sortForecast([
      forecastComponent({ component: "filter", label: "F", installedOn: null, todayIso: TODAY }),
      forecastComponent({ component: "pump", label: "P", installedOn: "2019-01-01", todayIso: TODAY }),
      forecastComponent({ component: "heater", label: "H", installedOn: "2024-01-01", todayIso: TODAY }),
    ]);
    expect(items.map((i) => i.label)).toEqual(["P", "H", "F"]);
  });

  it("adds years without drifting across leap years", () => {
    expect(addYears("2024-02-29", 1)).toBe("2025-02-28");
  });
});

const PATTERNS: SerialPattern[] = [
  {
    id: "hayward",
    brand: "Hayward",
    component: "pump",
    pattern: "^(?<monthAlpha>[A-L])(?<year2>\\d{2})",
    yearOffset: 2000,
    notes: null,
    priority: 10,
  },
  {
    id: "pentair",
    brand: "Pentair",
    component: "pump",
    pattern: "^(?<year2>\\d{2})(?<week>\\d{2})\\d{2}",
    yearOffset: 2000,
    notes: null,
    priority: 10,
  },
  {
    id: "generic",
    brand: "",
    component: null,
    pattern: "\\b(?<year>20\\d{2})\\b",
    yearOffset: null,
    notes: null,
    priority: 999,
  },
];

describe("serialDecode", () => {
  it("decodes an alpha-month serial", () => {
    const d = decodeSerial("C21F1234", PATTERNS, { brand: "Hayward", currentYear: 2026 });
    expect(d).toMatchObject({ year: 2021, month: 3, patternId: "hayward", date: "2021-03-01" });
  });

  it("decodes a week-based serial", () => {
    const d = decodeSerial("2233451234", PATTERNS, { brand: "Pentair", currentYear: 2026 });
    expect(d.year).toBe(2022);
    expect(d.month).toBe(8);
  });

  it("falls back to the generic pattern when the brand is unknown", () => {
    const d = decodeSerial("MFG 2019 REV B", PATTERNS, { brand: null, currentYear: 2026 });
    expect(d.patternId).toBe("generic");
    expect(d.confidence).toBe("medium");
  });

  it("returns no match for an unreadable serial", () => {
    expect(decodeSerial("", PATTERNS, { currentYear: 2026 }).date).toBeNull();
    expect(decodeSerial("XXXX", PATTERNS, { currentYear: 2026 }).date).toBeNull();
  });

  it("never decodes a future year", () => {
    expect(decodeSerial("2099", PATTERNS, { currentYear: 2026 }).date).toBeNull();
  });
});