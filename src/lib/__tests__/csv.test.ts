import { describe, it, expect } from "vitest";
import { csvCell, csvLine, neutralizeCsvText, stripCsvFormulaGuard } from "@/lib/csv";

describe("csvCell, quoted always", () => {
  it.each([
    ["=SUM(A1)", `"'=SUM(A1)"`],
    ["+cmd", `"'+cmd"`],
    ["-2+3", `"'-2+3"`],
    ["@x", `"'@x"`],
    ["\tx", `"'\tx"`],
    ["\rx", `"'\rx"`],
  ])("puts a quote mark before %j so a spreadsheet reads it as text", (value, cell) => {
    expect(csvCell(value)).toBe(cell);
  });

  it.each(["-45.00", "-3", "+18135550100", "42", "2026-09-16"])("leaves %j as it is, since a number cannot run", (value) => {
    expect(csvCell(value)).toBe(`"${value}"`);
  });

  it("writes numbers, including negative ones, unchanged", () => {
    expect(csvCell(-3)).toBe(`"-3"`);
    expect(csvCell(0)).toBe(`"0"`);
  });

  it.each([null, undefined, ""])("writes %j as an empty cell", (value) => {
    expect(csvCell(value)).toBe(`""`);
  });

  it("doubles an embedded quote", () => {
    expect(csvCell('a"b')).toBe(`"a""b"`);
  });
});

describe("csvCell, quoted when needed", () => {
  it("leaves a plain value bare", () => {
    expect(csvCell("plain", "when-needed")).toBe("plain");
  });

  it("quotes a value holding a comma, quote or line break", () => {
    expect(csvCell("a,b", "when-needed")).toBe(`"a,b"`);
    expect(csvCell('a"b', "when-needed")).toBe(`"a""b"`);
    expect(csvCell("a\nb", "when-needed")).toBe(`"a\nb"`);
  });

  it("still guards a formula, quoting only if the text needs it", () => {
    expect(csvCell("=x", "when-needed")).toBe("'=x");
    expect(csvCell("=x,y", "when-needed")).toBe(`"'=x,y"`);
  });
});

describe("csvLine", () => {
  it("joins the cells with commas", () => {
    expect(csvLine(["a", "=b", 3])).toBe(`"a","'=b","3"`);
    expect(csvLine(["a", "b,c"], "when-needed")).toBe(`a,"b,c"`);
  });
});

describe("stripCsvFormulaGuard", () => {
  it("removes the guard neutralizeCsvText added", () => {
    expect(stripCsvFormulaGuard("'=x")).toBe("=x");
  });

  it("leaves a value that merely starts with a quote mark alone", () => {
    expect(stripCsvFormulaGuard("'hello")).toBe("'hello");
    expect(stripCsvFormulaGuard("'-45")).toBe("'-45");
  });

  it.each(["=SUM(A1)", "+cmd", "-2+3", "@x", "\tx", "\rx", "-45.00", "-3", "+18135550100", "42", "2026-09-16", "plain", "'hello", ""])(
    "reads %j back exactly as it was written",
    (value) => {
      expect(stripCsvFormulaGuard(neutralizeCsvText(value))).toBe(value);
    },
  );
});
