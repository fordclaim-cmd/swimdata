import { describe, it, expect } from "vitest";
import { formatZip, formatState } from "@/lib/address-utils";

describe("address-utils", () => {
  it("keeps zips to 5 digits", () => {
    expect(formatZip("33-431abc")).toBe("33431");
    expect(formatZip("334319999")).toBe("33431");
    expect(formatZip("")).toBe("");
  });

  it("normalises state to two uppercase letters", () => {
    expect(formatState("fl")).toBe("FL");
    expect(formatState("f1l2o")).toBe("FL");
    expect(formatState("")).toBe("");
  });
});
