import { describe, it, expect } from "vitest";
import {
  buildRoutesTabUrl,
  parseRouteDateParam,
  parseRouteDayParam,
  parseRouteWeekParam,
} from "@/lib/routes-url";

describe("routes-url", () => {
  it("parses valid YYYY-MM-DD dates and rejects malformed input", () => {
    const d = parseRouteDateParam("2026-08-03");
    expect(d).not.toBeNull();
    expect(d!.getFullYear()).toBe(2026);
    expect(d!.getMonth()).toBe(7);
    expect(d!.getDate()).toBe(3);

    expect(parseRouteDateParam(null)).toBeNull();
    expect(parseRouteDateParam("")).toBeNull();
    expect(parseRouteDateParam("2026-8-3")).toBeNull();
    expect(parseRouteDateParam("not-a-date")).toBeNull();
  });

  it("parses valid weekday integers 0..6", () => {
    expect(parseRouteDayParam("0")).toBe("0");
    expect(parseRouteDayParam("6")).toBe("6");
    expect(parseRouteDayParam("-1")).toBeNull();
    expect(parseRouteDayParam("7")).toBeNull();
    expect(parseRouteDayParam("")).toBeNull();
    expect(parseRouteDayParam(null)).toBeNull();
  });

  it("parses valid week params", () => {
    expect(parseRouteWeekParam("this")).toBe("this");
    expect(parseRouteWeekParam("next")).toBe("next");
    expect(parseRouteWeekParam("other")).toBeNull();
    expect(parseRouteWeekParam(null)).toBeNull();
  });

  it("preserves date, tech, and derived weekday across /routes tabs", () => {
    // 2026-08-03 is a Monday (day = 1)
    const fromDash = new URLSearchParams("date=2026-08-03&tech=tech-1");
    expect(buildRoutesTabUrl("builder", fromDash)).toBe("/routes/builder?tech=tech-1&day=1");
    expect(buildRoutesTabUrl("assignments", fromDash)).toBe("/routes/assignments?tech=tech-1&day=1");
    expect(buildRoutesTabUrl("dashboard", fromDash)).toBe("/routes/dashboard?date=2026-08-03&tech=tech-1");
  });

  it("strips 'all' and 'unassigned' when returning to dashboard", () => {
    const fromAssignments = new URLSearchParams("tech=unassigned&day=3");
    expect(buildRoutesTabUrl("dashboard", fromAssignments)).toBe("/routes/dashboard");
    expect(buildRoutesTabUrl("builder", fromAssignments)).toBe("/routes/builder?tech=unassigned&day=3");

    const allTechs = new URLSearchParams("tech=all&day=2");
    expect(buildRoutesTabUrl("builder", allTechs)).toBe("/routes/builder?day=2");
    expect(buildRoutesTabUrl("assignments", allTechs)).toBe("/routes/assignments?tech=all&day=2");
  });
});
