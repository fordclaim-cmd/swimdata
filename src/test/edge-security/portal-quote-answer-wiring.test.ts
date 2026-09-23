import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PORTAL_QUOTE_ANSWERABLE_FROM,
  PORTAL_QUOTE_LISTED_STATUSES,
} from "../../../supabase/functions/_shared/portal-quote-answer";

/**
 * THE PORTAL'S QUOTE RULE IS ASKED WHERE A HOMEOWNER SEES OR ANSWERS A QUOTE (QT-08, QT-17).
 *
 * portal-quote-answer.test.ts pins the rule. This pins that client-portal and
 * the portal page still ask it:
 *
 *   - list_quotes filters on the listed statuses, as a literal schema:audit can
 *     check against the enum;
 *   - get_quote hides a draft before it records a view or reads a deposit;
 *   - decline_quote asks the rule, reads the deposit the way get_quote does and
 *     refuses with money on file, all before its write, and the write is a
 *     compare-and-set on the status and the deposit ledger it read;
 *   - approve_quote exists, asks the rule and writes the same compare-and-set;
 *   - the page's list hides drafts, and its Decline is gated on the deposit.
 *
 * Every handler here talks to an untyped Supabase client, so none of this is
 * visible to typecheck. Each file is read by path and sliced between exact
 * anchor lines. A missing anchor THROWS. Re-anchor it; do not delete it.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const CLIENT_PORTAL = "supabase/functions/client-portal/index.ts";
const PORTAL_PAGE = "src/pages/portal/ClientPortal.tsx";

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

/** Position of `needle` in `block`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string): number {
  const i = block.indexOf(needle);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

/** The array literal passed as `.in("status", [...])` in `block`, parsed. */
function statusInLiteral(block: string, what: string): string[] {
  const m = /\.in\("status", (\[[^\]]*\])\)/.exec(block);
  if (!m) throw new Error(`${what}: no literal .in("status", [...]) found`);
  return JSON.parse(m[1]) as string[];
}

/** From `.update(` to the end of the statement it starts. */
function updateChain(block: string, what: string): string {
  const start = at(block, ".update(", what);
  const end = block.indexOf(";", start);
  expect(end, `${what}: the update statement never ends`).toBeGreaterThan(start);
  return block.slice(start, end);
}

describe("list_quotes", () => {
  it("lists only the statuses the rule lists, inside the token's tenant", () => {
    const b = portalAction("list_quotes");
    const query = b.slice(at(b, '.from("quotes")', "list_quotes"));
    expect(statusInLiteral(query, "list_quotes")).toEqual([...PORTAL_QUOTE_LISTED_STATUSES]);
    expect(query).toContain('.eq("company_id", portalCompanyId)');
  });
});

describe("get_quote", () => {
  it("hides a draft before recording a view or reading the deposit", () => {
    const b = portalAction("get_quote");
    const hidden = at(b, "portalQuoteHidden(", "get_quote");
    expect(hidden).toBeLessThan(at(b, 'status: "viewed"', "get_quote"));
    expect(hidden).toBeLessThan(at(b, "readPortalQuoteDeposit(", "get_quote"));
  });
});

describe("readPortalQuoteDeposit, the one deposit read get_quote and decline_quote share", () => {
  it("reads the deposit invoices, reconciles them and adds the holds", () => {
    const helper = slice(read(CLIENT_PORTAL), "async function readPortalQuoteDeposit(", "/**", CLIENT_PORTAL);
    expect(helper).toContain("depositDescriptionMatcher(");
    expect(helper).toContain('.ilike("description", DEPOSIT_DESCRIPTION_PREFILTER)');
    expect(helper).toContain('.eq("company_id", ');
    expect(helper).toContain("reconcileDepositPaid(");
    expect(helper).toContain("depositHoldCents(");
  });
});

describe("decline_quote", () => {
  it("asks the rule, reads the deposit and refuses with money on file, all before it writes", () => {
    const b = portalAction("decline_quote");
    const rule = at(b, "portalQuoteAnswer(", "decline_quote");
    const deposit = at(b, "readPortalQuoteDeposit(", "decline_quote");
    const onFile = at(b, "portalQuoteDepositOnFile(", "decline_quote");
    const write = at(b, ".update(", "decline_quote");
    expect(rule).toBeLessThan(deposit);
    expect(deposit).toBeLessThan(onFile);
    expect(onFile).toBeLessThan(write);
    expect(b).toContain('code: "deposit_on_file"');
    expect(b).toContain('code: "quote_changed"');
  });

  it("reads the columns the deposit read needs, inside the tenant", () => {
    const b = portalAction("decline_quote");
    const m = /\.from\("quotes"\)(?:\s|\/\/[^\n]*\n)*\.select\("([^"]*)"\)/.exec(b);
    if (!m) throw new Error("decline_quote: no .from(\"quotes\").select(\"<literal>\") found");
    const cols = m[1].split(",").map((c) => c.trim());
    for (const c of ["id", "status", "quote_number", "deposit_paid_cents"]) expect(cols, c).toContain(c);
    expect(b.slice(0, write(b))).toContain('.eq("company_id", portalCompanyId)');
  });

  it("writes only if the status and the deposit ledger are still what it read", () => {
    const chain = updateChain(portalAction("decline_quote"), "decline_quote");
    expect(chain).toContain('.eq("company_id", portalCompanyId)');
    expect(statusInLiteral(chain, "decline_quote update")).toEqual([...PORTAL_QUOTE_ANSWERABLE_FROM]);
    expect(chain).toContain('.eq("deposit_paid_cents", quote.deposit_paid_cents)');
    expect(chain).toContain('.select("id")');
  });
});

function write(b: string): number {
  return at(b, ".update(", "update");
}

describe("approve_quote", () => {
  it("exists, asks the rule before it writes, and writes a compare-and-set in the tenant", () => {
    const b = portalAction("approve_quote");
    expect(at(b, "portalQuoteAnswer(", "approve_quote")).toBeLessThan(write(b));
    const chain = updateChain(b, "approve_quote");
    expect(chain).toContain('status: "approved"');
    expect(chain).toContain("approved_at:");
    expect(chain).toContain('.eq("company_id", portalCompanyId)');
    expect(statusInLiteral(chain, "approve_quote update")).toEqual([...PORTAL_QUOTE_ANSWERABLE_FROM]);
    expect(chain).toContain('.select("id")');
  });
});

describe("the portal page", () => {
  it("imports the rule", () => {
    expect(read(PORTAL_PAGE)).toMatch(/from "(\.\.\/)+supabase\/functions\/_shared\/portal-quote-answer"/);
  });

  it("hides drafts from the quote list", () => {
    const list = slice(read(PORTAL_PAGE), "function QuotesList(", "function QuoteView(", PORTAL_PAGE);
    expect(list).toContain("portalQuoteHidden(");
  });

  it("offers Approve and Decline only on an answerable quote, and Decline only with no deposit on file", () => {
    const view = slice(read(PORTAL_PAGE), "function QuoteView(", "function Appointments(", PORTAL_PAGE);
    expect(view).toContain("portalQuoteAnswerable(");
    expect(view).toContain('"approve_quote"');
    expect(view).toContain('"decline_quote"');
    const canDecline = at(view, "const canDecline", "QuoteView");
    const gate = view.slice(canDecline, view.indexOf(";", canDecline));
    expect(gate, "Decline is not gated on the deposit").toContain("portalQuoteDepositOnFile(");
    expect(view).toContain("canDecline ?");
  });
});
