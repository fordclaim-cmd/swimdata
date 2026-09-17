/**
 * csvCell: one cell of an exported CSV.
 *
 * The work order export quoted only commas, quotes and newlines, so a customer
 * name or request title starting with = + - or @ opened in a spreadsheet as a
 * live formula. Some of that text is not the company's own: lead names arrive
 * from the public lead-intake form and work order titles from the client
 * portal.
 */
import { describe, it, expect } from "vitest";
import { csvCell } from "@/lib/csv";

describe("csvCell", () => {
  it("makes a cell that would run as a formula show as text", () => {
    expect(csvCell("=2+3 x")).toBe("'=2+3 x");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tx")).toBe("'\tx");
    // A carriage return also needs quoting, so the prefix sits inside the quotes.
    expect(csvCell("\rx")).toBe("\"'\rx\"");
  });

  it("prefixes, then quotes, a formula that also carries quotes and commas", () => {
    expect(csvCell('=HYPERLINK("http://e","y")')).toBe("\"'=HYPERLINK(\"\"http://e\"\",\"\"y\"\")\"");
  });

  it("quotes commas and newlines as before", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });

  it("writes everything else exactly as stored", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(0)).toBe("0");
    expect(csvCell("[2026-09-16 10:00] Joe: hi")).toBe("[2026-09-16 10:00] Joe: hi");
    expect(csvCell("E2E plain")).toBe("E2E plain");
    expect(csvCell("(561) 555-0100")).toBe("(561) 555-0100");
  });
});
