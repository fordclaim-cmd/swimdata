/**
 * CSV cells that a spreadsheet will not run.
 *
 * Quoting a cell does not stop Excel, Numbers or Google Sheets from running it
 * as a formula: they drop the CSV quotes first, and a cell that then starts
 * with = + - or @ is evaluated. Work order titles, lead names and notes arrive
 * from outside the company (the client portal and lead forms save them as
 * typed), so an export could carry a formula the office opens without knowing.
 *
 * A cell starting with = + - @, a tab or a carriage return gets a ' in front,
 * which spreadsheets treat as "this is text". A plain number is left alone: it
 * cannot run, and the reports write negative figures such as -3 and -45.00.
 *
 * Quoting: "always" is the default and what a new export should use.
 * "when-needed" quotes only cells holding a comma, quote or line break, and is
 * kept for files whose exact text is pinned by a test or read back by the app's
 * own importers.
 */

const FORMULA_LEAD = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

export type CsvQuoting = "always" | "when-needed";

export function neutralizeCsvText(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  return FORMULA_LEAD.test(s) && !PLAIN_NUMBER.test(s) ? `'${s}` : s;
}

export function csvCell(value: unknown, quoting: CsvQuoting = "always"): string {
  const s = neutralizeCsvText(value);
  if (quoting === "when-needed" && !/[",\n\r]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function csvLine(values: readonly unknown[], quoting: CsvQuoting = "always"): string {
  return values.map((v) => csvCell(v, quoting)).join(",");
}

/** Undo neutralizeCsvText on import, so the app's own export files read back exactly. */
export function stripCsvFormulaGuard(cell: string): string {
  const rest = cell.slice(1);
  return cell.startsWith("'") && FORMULA_LEAD.test(rest) && !PLAIN_NUMBER.test(rest) ? rest : cell;
}
