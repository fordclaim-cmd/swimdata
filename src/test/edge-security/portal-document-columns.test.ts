import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * THE PORTAL HANDS A HOMEOWNER THE COLUMNS A HOMEOWNER MAY READ, AND NO OTHERS.
 *
 * client-portal runs under the service role with RLS off, and get_quote and
 * get_invoice answered with the whole row: `.select("*, quote_line_items(*)")`
 * and `.select("*, invoice_line_items(*)")`. Anyone holding the emailed link
 * therefore received the office's internal_notes on a quote, the user ids of
 * whoever created, voided or wrote off the record, the void and write-off
 * reasons, and the Stripe ids (QT-07). The page renders none of those, so
 * nothing on screen showed it; the response body did.
 *
 * Both selects are explicit column lists now. This reads the handler source by
 * path, slices each action between its own `if (action === ...)` lines, and
 * holds the literal to that list: no `*`, none of the office-only columns, and
 * every column the page and the handler's own arithmetic read. A missing anchor
 * THROWS, so an edit that moves one turns this red rather than checking an
 * empty string. Re-anchor it; do not delete it.
 *
 * A `*` coming back is the likeliest regression, because it is the shortest way
 * to "fix" a page that wants one more column. Add the column to the list here
 * instead, after deciding a homeowner may read it.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const CLIENT_PORTAL = "supabase/functions/client-portal/index.ts";
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

const portalAction = (action: string): string =>
  slice(read(CLIENT_PORTAL), `if (action === "${action}") {`, `if (action === "`, CLIENT_PORTAL);

/** The literal of the first `.select("...")` after `.from("<table>")`, line comments between them allowed. */
function selectAfterFrom(block: string, table: string, what: string): string {
  const m = new RegExp(`\\.from\\("${table}"\\)(?:\\s|//[^\\n]*\\n)*\\.select\\("([^"]*)"\\)`).exec(block);
  if (!m) throw new Error(`${what}: no .from("${table}").select("<literal>") found`);
  return m[1];
}

interface ParsedSelect {
  columns: string[];
  embeds: Record<string, string[]>;
}

/** Top-level columns, and each embedded resource's columns, of a PostgREST select literal. */
function parseSelect(literal: string): ParsedSelect {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of literal) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  const out: ParsedSelect = { columns: [], embeds: {} };
  for (const p of parts) {
    const embed = /^([a-z_]+)\((.*)\)$/s.exec(p);
    if (embed) out.embeds[embed[1]] = embed[2].split(",").map((c) => c.trim());
    else out.columns.push(p);
  }
  return out;
}

const QUOTE_OFFICE_ONLY = [
  "internal_notes",
  "created_by",
  "company_id",
  "customer_id",
  "property_id",
  "work_order_id",
  "decline_reason",
  "deposit_required_cents",
  "rejected_at",
  "updated_at",
];
// status feeds the view update and the deposit panel; quote_number feeds
// depositDescriptionMatcher; the deposit_* columns and amount_total are the
// deposit arithmetic get_quote does before it answers.
const QUOTE_REQUIRED = [
  "id",
  "quote_number",
  "subject",
  "status",
  "notes",
  "amount_total",
  "deposit_mode",
  "deposit_type",
  "deposit_value",
  "deposit_paid_cents",
  "valid_until",
  "sent_at",
  "viewed_at",
  "created_at",
];
const LINE_OFFICE_ONLY = ["company_id", "product_id", "unit_price_cents"];
const LINE_REQUIRED = ["id", "description", "quantity", "unit_amount", "amount"];

const INVOICE_OFFICE_ONLY = [
  "void_reason",
  "write_off_reason",
  "voided_by",
  "written_off_by",
  "written_off_at",
  "created_by",
  "stripe_customer_id",
  "stripe_invoice_id",
  "stripe_payment_intent_id",
  "company_id",
  "customer_id",
  "job_id",
  "service_agreement_id",
  "updated_at",
];
// status, amount_due and amount_paid are portalInvoiceStanding's inputs;
// property_id is the service-address lookup; accept_card and accept_ach decide
// which payment methods the page offers (IP-21).
const INVOICE_REQUIRED = [
  "id",
  "invoice_number",
  "status",
  "amount_due",
  "amount_paid",
  "currency",
  "issued_at",
  "due_date",
  "notes",
  "property_id",
  "accept_card",
  "accept_ach",
];

function expectColumns(parsed: ParsedSelect, required: string[], forbidden: string[], what: string): void {
  expect(parsed.columns, `${what} selects every column`).not.toContain("*");
  for (const c of required) expect(parsed.columns, `${what} no longer selects ${c}`).toContain(c);
  for (const c of forbidden) expect(parsed.columns, `${what} hands the homeowner ${c}`).not.toContain(c);
}

describe("get_quote answers with a homeowner's columns only", () => {
  const parsed = () => parseSelect(selectAfterFrom(portalAction("get_quote"), "quotes", "get_quote"));

  it("selects no `*` and none of the office's own columns, internal_notes above all", () => {
    expectColumns(parsed(), QUOTE_REQUIRED, QUOTE_OFFICE_ONLY, "get_quote");
  });

  it("embeds its line items by explicit columns too", () => {
    const lines = parsed().embeds.quote_line_items;
    expect(lines, "get_quote no longer embeds quote_line_items").toBeDefined();
    expect(lines).not.toContain("*");
    for (const c of LINE_REQUIRED) expect(lines, `quote_line_items lost ${c}`).toContain(c);
    for (const c of LINE_OFFICE_ONLY) expect(lines, `quote_line_items hands over ${c}`).not.toContain(c);
  });
});

describe("get_invoice answers with a homeowner's columns only", () => {
  const parsed = () => parseSelect(selectAfterFrom(portalAction("get_invoice"), "invoices", "get_invoice"));

  it("selects no `*`, no void or write-off reason, no office user id and no Stripe id", () => {
    expectColumns(parsed(), INVOICE_REQUIRED, INVOICE_OFFICE_ONLY, "get_invoice");
  });

  it("embeds its line items by explicit columns too", () => {
    const lines = parsed().embeds.invoice_line_items;
    expect(lines, "get_invoice no longer embeds invoice_line_items").toBeDefined();
    expect(lines).not.toContain("*");
    for (const c of LINE_REQUIRED) expect(lines, `invoice_line_items lost ${c}`).toContain(c);
    for (const c of LINE_OFFICE_ONLY) expect(lines, `invoice_line_items hands over ${c}`).not.toContain(c);
  });
});

describe("list_quotes answers with the quote number the office uses (QT-23)", () => {
  it("selects quote_number and no `*`", () => {
    const parsed = parseSelect(selectAfterFrom(portalAction("list_quotes"), "quotes", "list_quotes"));
    expect(parsed.columns).not.toContain("*");
    for (const c of ["id", "quote_number", "subject", "status", "amount_total"]) expect(parsed.columns).toContain(c);
    for (const c of QUOTE_OFFICE_ONLY) expect(parsed.columns).not.toContain(c);
  });
});

describe("the select parser this file trusts", () => {
  it("splits top-level columns from an embed's, and sees a star", () => {
    expect(parseSelect("*, invoice_line_items(*)")).toEqual({ columns: ["*"], embeds: { invoice_line_items: ["*"] } });
    expect(parseSelect("id, status, quote_line_items(id, amount)")).toEqual({
      columns: ["id", "status"],
      embeds: { quote_line_items: ["id", "amount"] },
    });
  });
});
