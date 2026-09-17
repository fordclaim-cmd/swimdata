/**
 * One CSV cell. A spreadsheet runs a cell that starts with = + - or @ as a
 * formula, and some importers treat a leading tab or carriage return the same
 * way. Not all of this text is the company's own -- lead names come from the
 * public lead-intake form and work order titles from the client portal -- so a
 * leading single quote makes the spreadsheet show it as text (OWASP CSV
 * injection guidance). Otherwise the value is written exactly as stored.
 */
export function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
