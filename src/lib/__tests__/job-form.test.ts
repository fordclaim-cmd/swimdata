import { describe, it, expect } from "vitest";
import { catalogRowFromJobLine, jobDescriptionOnSave } from "@/lib/job-form";

describe("catalogRowFromJobLine", () => {
  it("prices the catalog row at the line's PRICE and keeps its cost as the cost", () => {
    const row = catalogRowFromJobLine({ name: "Filter clean", description: "Cartridge", unitCost: 12.5, unitPrice: 30.25 });
    expect(row).toEqual({
      name: "Filter clean",
      description: "Cartridge",
      type: "service",
      unit_cost: 12.5,
      unit_cost_cents: 1250,
      unit_price_cents: 3025,
    });
  });

  it("saves a $0 price as 0, never as the cost", () => {
    const row = catalogRowFromJobLine({ name: "Free check", description: "", unitCost: 12.5, unitPrice: 0 });
    expect(row.unit_price_cents).toBe(0);
    expect(row.unit_cost_cents).toBe(1250);
    expect(row.description).toBeNull();
  });
});

describe("jobDescriptionOnSave", () => {
  it("saves nothing when there is nothing to say", () => {
    expect(jobDescriptionOnSave("", [])).toBeNull();
    expect(jobDescriptionOnSave("   ", [{ description: "" }])).toBeNull();
  });

  it("keeps the Instructions box, trimmed", () => {
    expect(jobDescriptionOnSave("  pump hums  ", [])).toBe("pump hums");
  });

  it("joins the line descriptions exactly as before when Instructions is empty", () => {
    expect(jobDescriptionOnSave("", [{ description: "a" }, { description: "b" }])).toBe("a\nb");
  });

  it("puts Instructions first and skips empty lines", () => {
    expect(jobDescriptionOnSave("problem", [{ description: "" }, { description: "a" }])).toBe("problem\na");
  });
});
