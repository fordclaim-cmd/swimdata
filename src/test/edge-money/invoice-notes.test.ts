import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  disputeOpenedStaffNote,
  invoiceNoteColumnsPlan,
  paymentFailedStaffNote,
  withNoteLine,
} from "../../../supabase/functions/_shared/invoice-notes";

/**
 * AN INVOICE'S INTERNAL NOTES STAY WITH THE OFFICE, AND ITS CLIENT MESSAGE AND
 * CONTRACT ARE SAVED (IP-14, IP-18).
 *
 * The invoice form labels one box "Internal notes will only be seen by your
 * team", and saved it into invoices.notes. invoices.notes is printed on the
 * invoice, shown in View as Client, and returned to the homeowner by the
 * portal's get_invoice, which selected every column with the service role. The
 * form's Client message and Contract / Disclaimer boxes were never sent at all.
 *
 * invoices.notes stays the customer-facing message (the webhook and the portal
 * write customer-visible lines there on purpose). The office's box gets its own
 * column, internal_notes, and the contract its own, contract_text (NULL follows
 * the company default, "" means none), from a HELD migration. get_invoice names
 * its columns, so neither reaches a homeowner's browser.
 *
 * manage-invoices must work before and after that migration: it probes for the
 * columns and refuses only a typed internal note while they are missing, so a
 * note the form calls private is never silently dropped or put somewhere public.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const MIGRATION = "supabase/migrations/20260917090000_invoices_internal_notes_and_contract_text.sql";
const MANAGE_INVOICES = "supabase/functions/manage-invoices/index.ts";
const CLIENT_PORTAL = "supabase/functions/client-portal/index.ts";
const INVOICE_CREATE = "src/pages/InvoiceCreate.tsx";
const INVOICE_DETAIL = "src/pages/InvoiceDetail.tsx";
const PREVIEW = "src/components/ClientPreviewDialog.tsx";
const PORTAL_PAGE = "src/pages/portal/ClientPortal.tsx";

/** From the line starting with `start` up to (not including) the next line starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

function at(block: string, needle: string, what: string): number {
  const i = block.indexOf(needle);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

describe("invoiceNoteColumnsPlan", () => {
  it("writes an internal note, and clears one that is blank", () => {
    expect(invoiceNoteColumnsPlan({ internalNotes: "gate code 4411", contractText: undefined, columnsExist: true })).toEqual({
      kind: "write",
      columns: { internal_notes: "gate code 4411" },
    });
    for (const blank of ["", "   \n ", null]) {
      expect(invoiceNoteColumnsPlan({ internalNotes: blank, contractText: undefined, columnsExist: true }), String(blank)).toEqual({
        kind: "write",
        columns: { internal_notes: null },
      });
    }
  });

  it("leaves a column alone when the request does not mention it", () => {
    expect(invoiceNoteColumnsPlan({ internalNotes: undefined, contractText: undefined, columnsExist: true })).toEqual({
      kind: "write",
      columns: {},
    });
  });

  it("keeps an empty contract as none, and null as the company default", () => {
    expect(invoiceNoteColumnsPlan({ internalNotes: undefined, contractText: "", columnsExist: true })).toEqual({
      kind: "write",
      columns: { contract_text: "" },
    });
    expect(invoiceNoteColumnsPlan({ internalNotes: undefined, contractText: null, columnsExist: true })).toEqual({
      kind: "write",
      columns: { contract_text: null },
    });
    expect(invoiceNoteColumnsPlan({ internalNotes: undefined, contractText: "Net 30. No refunds.", columnsExist: true })).toEqual({
      kind: "write",
      columns: { contract_text: "Net 30. No refunds." },
    });
  });

  it("before the migration, refuses only a typed internal note, and ignores the contract", () => {
    const refused = invoiceNoteColumnsPlan({ internalNotes: "dog bites", contractText: "terms", columnsExist: false });
    expect(refused).toMatchObject({ kind: "refuse", status: 409, code: "internal_notes_unavailable" });
    if (refused.kind === "refuse") expect(refused.error).toMatch(/Nothing was saved/);

    for (const internalNotes of [undefined, null, "", "  "]) {
      expect(invoiceNoteColumnsPlan({ internalNotes, contractText: "terms", columnsExist: false }), String(internalNotes)).toEqual({
        kind: "write",
        columns: {},
      });
    }
  });
});

describe("the held migration and the types", () => {
  it("adds both columns, is marked NOT YET APPLIED, and says client-portal deploys first", () => {
    expect(existsSync(path.join(ROOT, MIGRATION)), MIGRATION).toBe(true);
    const sql = read(MIGRATION);
    expect(sql.split("\n")[0]).toMatch(/^-- HELD -- NOT YET APPLIED/);
    expect(sql).toMatch(/client-portal/);
    expect(sql).toMatch(/add column if not exists internal_notes text/);
    expect(sql).toMatch(/add column if not exists contract_text text/);
    const order = sql.indexOf("MANDATORY ORDER");
    expect(order).toBeGreaterThan(-1);
    expect(sql.indexOf("client-portal", order)).toBeLessThan(sql.indexOf("manage-invoices", order));
  });

  it("types.ts knows the two invoice columns", () => {
    const types = read("src/integrations/supabase/types.ts");
    const invoices = types.slice(types.indexOf("      invoices: {"), types.indexOf("Relationships", types.indexOf("      invoices: {")));
    const row = invoices.slice(invoices.indexOf("Row: {"), invoices.indexOf("Insert: {"));
    expect(row).toContain("internal_notes: string | null");
    expect(row).toContain("contract_text: string | null");
    expect(invoices.slice(invoices.indexOf("Insert: {"))).toContain("internal_notes?: string | null");
    expect(invoices.slice(invoices.indexOf("Update: {"))).toContain("contract_text?: string | null");
  });
});

describe("manage-invoices writes the note columns only through the plan", () => {
  const src = read(MANAGE_INVOICES);
  const create = slice(src, 'if (action === "create") {', 'if (action === "', MANAGE_INVOICES);
  const update = slice(src, 'if (action === "update") {', 'if (action === "', MANAGE_INVOICES);

  it("imports the shared plan", () => {
    expect(src).toContain('from "../_shared/invoice-notes.ts"');
  });

  it("create decides before any Stripe object and before the insert, and inserts the planned columns", () => {
    const plan = at(create, "invoiceNoteColumnsPlan(", "create");
    expect(plan).toBeLessThan(at(create, "stripe.customers", "create"));
    expect(plan).toBeLessThan(at(create, "stripe.invoices.create(", "create"));
    const insert = at(create, ".insert({", "create");
    expect(plan).toBeLessThan(insert);
    expect(create.slice(insert)).toContain("...notePlan.columns");
    expect(create).toContain("note_columns:");
  });

  it("update decides before its first write", () => {
    const plan = at(update, "invoiceNoteColumnsPlan(", "update");
    expect(plan).toBeLessThan(at(update, ".update(", "update"));
    expect(update).toContain("notePlan.columns");
    expect(update).toContain("note_columns:");
  });

  it("update stops on a failed header write instead of answering note_columns over a note that was lost", () => {
    // The header write carries internal_notes and contract_text, and the page
    // reads note_columns: true as proof both were stored. Since IP-09 the
    // header is the update's one compare-and-set write of updateData.
    const assign = at(update, "Object.assign(updateData, notePlan.columns)", "update");
    const write = at(update, ".update(updateData)", "update");
    expect(assign, "the note columns join updateData after its write").toBeLessThan(write);
    const end = update.indexOf(";", write) + 1;
    const statement = update.slice(update.lastIndexOf("const {", write), end);
    const taken = /error: (\w+) \} = await supabase/.exec(statement);
    expect(taken, "the header write's error is taken").not.toBeNull();
    const after = update.slice(end);
    const check = after.search(new RegExp(`if \\(${taken![1]}\\b`));
    expect(check, "the header write's error is checked").toBeGreaterThanOrEqual(0);
    const thrown = after.indexOf("throw new Error(", check);
    expect(thrown, "a failed header write stops the update").toBeGreaterThan(check);
    // Stopped before the old line items are removed, and before anything answers.
    expect(thrown).toBeLessThan(after.indexOf(".in(\"id\", oldIds)"));
    expect(thrown).toBeLessThan(after.indexOf("note_columns:"));
  });
});

describe("what reaches the homeowner", () => {
  it("get_invoice names its invoice columns, and none of them is the office's", () => {
    const block = slice(read(CLIENT_PORTAL), 'if (action === "get_invoice") {', 'if (action === "', CLIENT_PORTAL);
    // Comment lines may sit between .from and .select (QT-07 documents the list there).
    const m = /\.from\("invoices"\)(?:\s|\/\/[^\n]*\n)*\.select\(\s*"([^"]*)"/.exec(block);
    expect(m, "get_invoice has no literal invoices select").not.toBeNull();
    const cols = m![1];
    expect(cols).not.toContain("*");
    for (const secret of ["internal_notes", "contract_text", "created_by", "void_reason", "write_off_reason", "stripe_"]) {
      expect(cols, secret).not.toContain(secret);
    }
    const top = cols.replace(/\([^)]*\)/g, "").split(",").map((c) => c.trim());
    for (const needed of ["id", "status", "amount_due", "amount_paid", "notes", "property_id", "accept_card", "accept_ach"]) {
      expect(top, needed).toContain(needed);
    }
    expect(cols).toMatch(/invoice_line_items\(id, description, quantity, unit_amount, amount/);
  });

  it("the portal page and View as Client never mention internal notes", () => {
    expect(read(PORTAL_PAGE)).not.toContain("internal_notes");
    expect(read(PREVIEW)).not.toContain("internal_notes");
  });

  it("the invoice page shows internal notes only outside the document and never on paper", () => {
    const page = read(INVOICE_DETAIL);
    const docStart = page.indexOf('<Card className="border-border overflow-hidden');
    const docEnd = page.indexOf("</Card>", docStart);
    expect(docStart).toBeGreaterThan(-1);
    const provenance = page.indexOf("<RecordProvenance", docEnd);
    expect(provenance).toBeGreaterThan(docEnd);
    const hits = [...page.matchAll(/internal_notes/g)].map((x) => x.index ?? -1);
    expect(hits.length).toBeGreaterThan(0);
    for (const i of hits) {
      expect(i, "internal_notes inside the printed document").toBeGreaterThan(docEnd);
      expect(i, "internal_notes outside the office panel").toBeLessThan(provenance);
    }
    // The panel between the document and the provenance line is hidden in
    // print, and the note itself is rendered inside it.
    const panel = page.indexOf("<Card ", docEnd);
    const panelClose = page.indexOf("</Card>", panel);
    expect(panel).toBeGreaterThan(docEnd);
    expect(panelClose).toBeLessThan(provenance);
    expect(page.slice(panel, page.indexOf(">", panel))).toContain("print:hidden");
    const shown = page.indexOf("{invoice.internal_notes}");
    expect(shown).toBeGreaterThan(panel);
    expect(shown).toBeLessThan(panelClose);
  });

  it("the invoice page and View as Client follow the company contract only when the invoice has none of its own", () => {
    expect(read(INVOICE_DETAIL)).toContain("invoice.contract_text ??");
    expect(read(PREVIEW)).toContain("data.contract_text ??");
  });
});

describe("Create Invoice sends what the office typed, where it belongs", () => {
  const page = read(INVOICE_CREATE);
  const body = (action: string) => {
    const start = at(page, `action: "${action}",`, action);
    return page.slice(start, page.indexOf("},\n        });", start));
  };

  it("the client message goes to notes, the internal notes to internal_notes, the contract through contractForSave", () => {
    for (const action of ["create", "update"]) {
      const b = body(action);
      expect(b, action).toContain("notes: notes,");
      expect(b, action).toContain("internal_notes: internalNotes,");
      expect(b, action).toContain("contract_text: contractForSave,");
    }
    expect(page).not.toMatch(/[^_]notes: internalNotes/);
    expect(page).not.toContain("contract_text: contractText");
  });

  it("an edit loads the client message and the internal notes back into their own boxes", () => {
    const loader = slice(page, "if (editData && !editPrepopulated) {", "setLinkedJobId(", INVOICE_CREATE);
    expect(loader).toContain("setNotes(editData.notes");
    expect(loader).toContain("setInternalNotes(editData.internal_notes");
    expect(loader).not.toContain('setNotes("")');
  });

  it("the contract default is filled only after it has actually loaded, and never over typed or stored text", () => {
    const effect = page.slice(page.indexOf("if (!docSettingsLoaded"), page.indexOf("setContractOrigin(\"company_default\")") + 40);
    expect(effect).toContain('contractOrigin !== "unloaded"');
    expect(effect.indexOf('setContractOrigin("company_default")')).toBeGreaterThan(effect.indexOf("docSettingsLoaded"));
    expect([...page.matchAll(/setContractOrigin\("typed"\)/g)].length).toBe(2);
    expect(page).toContain("contractTextForSave(");
  });

  it("warns when the server did not store the internal notes or the contract", () => {
    expect(page).toContain("note_columns !== true");
    expect(page).toContain("Saved, but not everything");
  });
});

/**
 * XC-10. stripe-webhook appended "Payment failed: <the bank's decline reason>"
 * and "Dispute opened: <reason> (Amount: $X)" to invoices.notes, which is the
 * customer's message: the portal renders it, get_invoice returns it and the
 * invoice prints it. Both writes filtered by id only and repeated on every
 * redelivery. They now go to the office's internal_notes, once, fenced on the
 * row's own company, and before the held migration to an activity_log row,
 * never to notes.
 */
describe("payment failures and disputes are written for the office only (XC-10)", () => {
  const WEBHOOK = "supabase/functions/stripe-webhook/index.ts";
  const webhook = read(WEBHOOK);

  it("words a failed payment with its date, reason and intent", () => {
    expect(
      paymentFailedStaffNote({
        message: "Your card has insufficient funds.",
        paymentIntentId: "pi_123",
        atUnix: Date.UTC(2026, 8, 17, 15, 0, 0) / 1000,
      }),
    ).toBe("Payment failed 2026-09-17: Your card has insufficient funds. (pi_123)");
    expect(paymentFailedStaffNote({ message: "", paymentIntentId: "pi_9", atUnix: null })).toBe(
      "Payment failed: no reason given (pi_9)",
    );
  });

  it("words a dispute with its reason, amount, deadline and id", () => {
    expect(
      disputeOpenedStaffNote({
        reason: "fraudulent",
        amountCents: 12_345,
        disputeId: "dp_1",
        dueByUnix: Date.UTC(2026, 9, 1, 23, 59, 59) / 1000,
      }),
    ).toBe("Dispute opened: fraudulent ($123.45), respond by 2026-10-01 (dp_1)");
    expect(disputeOpenedStaffNote({ reason: null, amountCents: 5, disputeId: "dp_2", dueByUnix: undefined })).toBe(
      "Dispute opened: unknown reason ($0.05), respond by unknown (dp_2)",
    );
  });

  it("appends a line once, and answers null when it is already there", () => {
    const line = "Payment failed 2026-09-17: declined (pi_1)";
    expect(withNoteLine(null, line)).toBe(line);
    expect(withNoteLine("  gate code 4411 \n", line)).toBe(`gate code 4411\n${line}`);
    expect(withNoteLine(`gate code 4411\n${line}`, line)).toBeNull();
  });

  it("the webhook takes the shared wording and the shared append rule", () => {
    expect(webhook).toMatch(/import\s*\{[^}]*\bdisputeOpenedStaffNote\b[^}]*\}\s*from\s*"\.\.\/_shared\/invoice-notes\.ts"/);
    expect(webhook).toMatch(/import\s*\{[^}]*\bpaymentFailedStaffNote\b[^}]*\}\s*from\s*"\.\.\/_shared\/invoice-notes\.ts"/);
    expect(webhook).toMatch(/import\s*\{[^}]*\bwithNoteLine\b[^}]*\}\s*from\s*"\.\.\/_shared\/invoice-notes\.ts"/);
    expect(webhook, "the webhook still carries its own copy of the append rule").not.toContain("function notesWithLine(");
  });

  it("neither handler writes the customer's notes, and each records through the office helper", () => {
    const failed = slice(webhook, 'case "payment_intent.payment_failed": {', 'case "charge.dispute.created": {', WEBHOOK);
    const dispute = slice(webhook, 'case "charge.dispute.created": {', "default:", WEBHOOK);
    for (const [name, block] of [
      ["payment_failed", failed],
      ["dispute.created", dispute],
    ] as const) {
      expect(block, name).not.toMatch(/update\(\{\s*notes/);
      expect(block, name).not.toMatch(/select\("id, notes"\)/);
      at(block, "appendStaffNoteToInvoice(", name);
    }
    at(failed, "paymentFailedStaffNote(", "payment_failed");
    at(dispute, "disputeOpenedStaffNote(", "dispute.created");
  });

  it("the office helper writes internal_notes on the row's own company, checks the rows, and falls back to the activity log", () => {
    const helper = slice(
      webhook,
      "async function appendStaffNoteToInvoice(",
      "async function appendNoteToQuote(",
      WEBHOOK,
    );
    const where = "appendStaffNoteToInvoice";
    at(helper, 'select("id, company_id, internal_notes")', where);
    at(helper, "update({ internal_notes: next })", where);
    at(helper, '.eq("company_id", row.company_id)', where);
    at(helper, '.select("id")', where);
    at(helper, "withNoteLine(row.internal_notes, line)", where);
    const missing = at(helper, '"42703"', where);
    const log = at(helper, '.from("activity_log")', where);
    expect(log).toBeGreaterThan(missing);
    at(helper, '"invoice_payment_problem"', where);
    expect(helper, "the office helper writes the customer's notes").not.toMatch(/(^|[^_])notes:/m);
  });
});

describe("the office can read a payment problem before internal_notes exists (XC-10)", () => {
  // Until the HELD migration adds internal_notes, the webhook's decline and
  // dispute lines land only in activity_log. The invoice page and the activity
  // feed must show them, or deploying the webhook first would hide a dispute's
  // respond-by date from the office.
  it("InvoiceDetail reads the invoice's payment-problem rows and shows them with the internal notes", () => {
    const detail = read(INVOICE_DETAIL);
    const where = INVOICE_DETAIL;
    const query = at(detail, '.from("activity_log")', where);
    at(detail, '.select("id, entity_label, created_at")', where);
    at(detail, '.eq("entity_type", "invoice")', where);
    at(detail, '.eq("action", "invoice_payment_problem")', where);
    const card = at(detail, "Payment problems reported by Stripe", where);
    expect(card).toBeGreaterThan(query);
  });

  it("the activity feed names the payment problem and does not cut its line short", () => {
    const feed = read("src/components/ActivityFeedSheet.tsx");
    const phrase = slice(feed, "function actionPhrase(", "if (t === \"quote\")", "ActivityFeedSheet.actionPhrase");
    at(phrase, 'action === "invoice_payment_problem"', "actionPhrase");
    at(feed, 'a.action === "invoice_payment_problem"', "ActivityFeedSheet label");
  });
});
