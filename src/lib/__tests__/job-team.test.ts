import { describe, it, expect } from "vitest";
import { jobTeam, leadOnSave, nextLead, teamRowChanges } from "@/lib/job-team";

describe("jobTeam", () => {
  it("puts the lead first and then the crew, in order", () => {
    expect(jobTeam("L", ["A", "B"])).toEqual(["L", "A", "B"]);
  });

  it("shows a lead who also has a crew row once", () => {
    expect(jobTeam("A", ["A", "B"])).toEqual(["A", "B"]);
  });

  it("is just the crew when there is no lead, and empty when there is nobody", () => {
    expect(jobTeam(null, ["A"])).toEqual(["A"]);
    expect(jobTeam(null, [])).toEqual([]);
  });
});

describe("nextLead", () => {
  it("promotes the next member shown", () => {
    expect(nextLead(["L", "A", "B"], "L")).toBe("A");
  });

  it("returns null when nobody is left", () => {
    expect(nextLead(["L"], "L")).toBeNull();
  });
});

describe("leadOnSave", () => {
  it("never promotes a visit crew that an untouched save carried through", () => {
    expect(leadOnSave(null, ["T"], ["T"])).toBeNull();
  });

  it("keeps the lead on an untouched save", () => {
    expect(leadOnSave("L", ["L"], ["L"])).toBe("L");
  });

  it("hands the lead to the next member when the office removes the lead", () => {
    expect(leadOnSave("L", ["L", "A"], ["A"])).toBe("A");
  });

  it("makes the first chip the lead on a job that had no team", () => {
    expect(leadOnSave(null, [], ["a", "b", "c"])).toBe("a");
  });

  it("lets the office hand the lead on and keep the old lead on the crew (remove L, add C, add L back)", () => {
    expect(leadOnSave("L", ["L"], ["C", "L"])).toBe("C");
  });

  it("makes the first person ADDED the lead when a visit crew had none", () => {
    expect(leadOnSave(null, ["T"], ["T", "U"])).toBe("U");
  });

  it("leaves a lead-less crew lead-less when the office only removes someone", () => {
    expect(leadOnSave(null, ["T", "U"], ["U"])).toBeNull();
  });

  it("clears the lead when every chip is removed", () => {
    expect(leadOnSave("L", ["L"], [])).toBeNull();
  });
});

describe("teamRowChanges", () => {
  it("writes a row for every chip on a job that had no team", () => {
    expect(teamRowChanges({ savedLead: null, savedRows: [], chips: ["a", "b", "c"], newLead: "a" })).toEqual({
      insert: ["a", "b", "c"],
      remove: [],
    });
  });

  it("writes nothing for a form-assigned lead who stays the lead", () => {
    expect(teamRowChanges({ savedLead: "L", savedRows: [], chips: ["L"], newLead: "L" })).toEqual({ insert: [], remove: [] });
  });

  it("keeps a row-less old lead on the crew when the lead is handed on", () => {
    expect(teamRowChanges({ savedLead: "L", savedRows: [], chips: ["C", "L"], newLead: "C" })).toEqual({
      insert: ["C", "L"],
      remove: [],
    });
  });

  it("adds only the new member when the lead stays", () => {
    expect(teamRowChanges({ savedLead: "L", savedRows: [], chips: ["L", "C"], newLead: "L" })).toEqual({
      insert: ["C"],
      remove: [],
    });
  });

  it("removes the old lead's row when the lead is removed and the next member takes over", () => {
    expect(teamRowChanges({ savedLead: "L", savedRows: ["L", "A"], chips: ["A"], newLead: "A" })).toEqual({
      insert: [],
      remove: ["L"],
    });
  });

  it("removes only the crew chip that was dropped", () => {
    expect(teamRowChanges({ savedLead: "L", savedRows: ["A", "B"], chips: ["L", "B"], newLead: "L" })).toEqual({
      insert: [],
      remove: ["A"],
    });
  });
});
