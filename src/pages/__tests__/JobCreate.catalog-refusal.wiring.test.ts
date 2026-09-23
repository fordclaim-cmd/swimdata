import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * JB-25. The job form's "Create new item" saved the line to the catalog with
 * no onError, so when the database refused a technician's insert nothing was
 * shown and the item silently never reached the catalog. Both outcomes are
 * now visible, the way AddLineItemSheet and QuoteCreate already report them.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.resolve(HERE, "../JobCreate.tsx"), "utf8");

function saveNewProductBlock(): string {
  const start = src.indexOf("const saveNewProduct = useMutation({");
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf("\n  });", start);
  return src.slice(start, end);
}

describe("JobCreate catalog save", () => {
  it("says so when the catalog insert is refused", () => {
    const block = saveNewProductBlock();
    expect(block).toMatch(/onError:/);
    expect(block).toMatch(/reportDbError\("JobCreate catalog insert"/);
    expect(block).toMatch(/not saved to your catalog/);
    expect(block).toMatch(/variant: "destructive"/);
  });

  it("confirms when it was saved", () => {
    expect(saveNewProductBlock()).toMatch(/title: "Saved to catalog"/);
  });
});
