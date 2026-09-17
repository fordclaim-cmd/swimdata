import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * THE INVOICE WRITERS REFUSE BEFORE THEY WRITE, AND CHECK EVERY WRITE THEY MAKE.
 *
 * invoice-lines, invoice-send and invoice-sync pin the decisions. Every bug
 * they exist for was a WIRING bug in manage-invoices, which no pure-function
 * test sees:
 *
 *   - IP-09: update wrote a sent invoice's description, notes and due date,
 *     then refused the edit because it was not a draft.
 *   - IP-15: create and update never read the result of their line-item writes,
 *     so an invoice could end with a total and no lines. Two saves at once could
 *     leave both line sets under one total.
 *   - IP-13: send_portal_email wrote status 'sent' with no condition before the
 *     email went out, on any invoice, and finalized the Stripe twin before
 *     anything that could fail. A resend could still finalize the twin of an
 *     invoice with a debit in flight.
 *   - IP-16: sync overwrote amount_due with Stripe's and took the status from
 *     Stripe alone, and finalize marked an invoice paid whenever Stripe did.
 *   - IP-09 (review): a charge priced an invoice, then issued it; an edit saved
 *     in between was charged at the old amount.
 *
 * Each handler is sliced between exact anchor lines. A missing anchor THROWS,
 * so an edit that moves one turns this red rather than quietly checking an
 * empty string. Re-anchor it; do not delete it. scripts/money-guards-wired.mjs
 * checks the files still exist.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const MANAGE_INVOICES = "supabase/functions/manage-invoices/index.ts";
const RECURRING = "supabase/functions/generate-recurring-invoices/index.ts";
const INVOICE_DETAIL = "src/pages/InvoiceDetail.tsx";
const CUSTOMER_DETAIL = "src/pages/CustomerDetail.tsx";

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

/** Position of `needle` in `block` at or after `from`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string, from = 0): number {
  const i = block.indexOf(needle, from);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

const action = (name: string, next: string) =>
  slice(read(MANAGE_INVOICES), `if (action === "${name}") {`, `if (action === "${next}") {`, MANAGE_INVOICES);

/** The index just past the `}` closing the block whose `{` is the first one at or after `from`. */
function blockEnd(block: string, from: number, what: string): number {
  const open = block.indexOf("{", from);
  expect(open, `${what}: no block opens after the guard`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = open; i < block.length; i++) {
    if (block[i] === "{") depth++;
    else if (block[i] === "}" && --depth === 0) return i + 1;
  }
  throw new Error(`${what}: the block never closes`);
}

/** Lines that await a Supabase call and throw its result away. */
const bareSupabaseAwaits = (block: string) => block.split("\n").filter((l) => /^\s*await supabase\b/.test(l));

/**
 * The statement around the `.update(` at `index`: from the `await supabase` that
 * starts it to its semicolon, plus the text just before it (where the result is
 * bound).
 */
function statementAt(block: string, index: number): { binding: string; statement: string } {
  const start = block.lastIndexOf("await supabase", index);
  const end = block.indexOf(";", index);
  expect(start, "statement start not found").toBeGreaterThanOrEqual(0);
  expect(end, "statement end not found").toBeGreaterThan(index);
  const lineStart = block.lastIndexOf("\n", start);
  return { binding: block.slice(lineStart, start), statement: block.slice(start, end) };
}

/**
 * The keys sync's one invoice UPDATE writes, each required to be the same key
 * of the shared merge's patch (`amount_due: merge.patch.amount_due`). Anything
 * else in that object is a value the merge did not decide.
 */
function syncWriteKeys(syncBlock: string): string[] {
  const start = syncBlock.indexOf(".update({");
  expect(start, "sync's invoice UPDATE was not found").toBeGreaterThanOrEqual(0);
  const body = syncBlock.slice(start + ".update({".length, syncBlock.indexOf("})", start));
  const entries = body
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//"));
  return entries.map((entry) => {
    const m = /^(\w+): merge\.patch\.(\w+),?$/.exec(entry);
    expect(m, `sync writes \`${entry}\``).not.toBeNull();
    expect(m![2], entry).toBe(m![1]);
    return m![1];
  });
}

describe("update: refuses before it writes (IP-09) and replaces lines safely (IP-15)", () => {
  const block = () => action("update", "list_payouts");

  it("validates the lines, then reads the invoice with what the guards need and treats a missing one as not found", () => {
    const b = block();
    const check = at(b, "checkInvoiceLines(", "update");
    const read = at(b, '.from("invoices")', "update");
    expect(check, "update reads the invoice before validating its lines").toBeLessThan(read);
    const select = /\.from\("invoices"\)\s*\.select\("([^"]*)"\)/.exec(b);
    expect(select, "update's invoice read has no literal select").not.toBeNull();
    expect(select![1]).toContain("updated_at");
    expect(select![1]).toContain("amount_paid");
    at(b, "if (!existingInv)", "update");
  });

  it("refuses a non-draft, a draft with money on it and an issued Stripe twin before any write", () => {
    const b = block();
    const firstWrite = Math.min(
      ...[".update(", ".insert(", ".delete("].map((w) => at(b, w, "update")),
    );
    expect(at(b, 'existingInv.status !== "draft"', "update"), "the draft guard comes after a write").toBeLessThan(firstWrite);
    expect(at(b, "existingInv.amount_paid", "update"), "the money guard comes after a write").toBeLessThan(firstWrite);
    expect(at(b, 'twin.status !== "draft"', "update"), "the Stripe twin guard comes after a write").toBeLessThan(
      at(b, ".insert(", "update"),
    );
    expect(b).toContain('code: "issued_in_stripe"');
    expect(b).toContain('code: "not_draft"');
  });

  it("a Stripe twin that cannot be read stops the edit before any write, unless it is gone or Stripe is not connected", () => {
    const b = block();
    const catchBlock = slice(b, "} catch (twinErr)", 'if (twin && twin.status !== "draft")', "update");
    // Carrying on without knowing whether the twin is issued is the split the
    // twin guard exists to prevent. Only a deleted twin, or a tenant whose
    // Stripe connection is not ready, has no hosted page that could bill.
    at(catchBlock, "isStripeResourceMissing(twinErr)", "update's twin catch");
    at(catchBlock, "ConnectNotReadyError", "update's twin catch");
    at(catchBlock, "status: 503", "update's twin catch");
    at(catchBlock, 'code: "stripe_unavailable"', "update's twin catch");
    const refusal = at(b, 'code: "stripe_unavailable"', "update");
    expect(refusal, "the Stripe-unavailable refusal comes after a write").toBeLessThan(at(b, ".insert(", "update"));
    expect(refusal).toBeLessThan(at(b, ".update(", "update"));
    expect(refusal).toBeLessThan(at(b, ".delete(", "update"));
  });

  it("inserts the new lines, then writes the invoice as a compare-and-set, then removes the old lines by id", () => {
    const b = block();
    const newLines = at(b, ".insert(", "update");
    const invoiceUpdate = at(b, ".update(", "update");
    const oldDelete = at(b, '.in("id", oldIds)', "update");
    expect(newLines, "the old lines go before the new ones are in").toBeLessThan(invoiceUpdate);
    expect(invoiceUpdate).toBeLessThan(oldDelete);
    expect(b).not.toMatch(/\.delete\(\)\s*\.eq\("invoice_id"/);

    const { binding, statement } = statementAt(b, invoiceUpdate);
    expect(binding, "the invoice update does not bind its error").toMatch(/\berror\b/);
    expect(statement).toContain('.eq("status", "draft")');
    expect(statement).toContain('.eq("updated_at", existingInv.updated_at)');
    expect(statement).toContain(".select(");
  });

  it("a save that lost the race removes the lines it inserted before answering 409", () => {
    const b = block();
    const invoiceUpdate = at(b, ".update(", "update");
    const changed = at(b, 'code: "changed"', "update", invoiceUpdate);
    const cleanup = b.slice(invoiceUpdate, changed);
    expect(cleanup, "the zero-row branch leaves its lines behind").toMatch(/\.delete\(\)[\s\S]*\.in\("id", newIds\)/);
    expect(b.slice(changed, changed + 200)).toMatch(/status: 409/);
  });

  it("syncs Stripe only after the local writes, and checks every write", () => {
    const b = block();
    expect(at(b, "stripe.invoiceItems.del(", "update")).toBeGreaterThan(at(b, ".update(", "update"));
    expect(bareSupabaseAwaits(b), "update throws a write's result away").toEqual([]);
  });
});

describe("create: validates first and never leaves an invoice without its lines (IP-15)", () => {
  const block = () => action("create", "finalize");

  it("checks the lines before Stripe and before the invoice insert", () => {
    const b = block();
    const check = at(b, "checkInvoiceLines(", "create");
    expect(check).toBeLessThan(at(b, "stripe.customers", "create"));
    expect(check).toBeLessThan(at(b, '.from("invoices")', "create"));
  });

  it("reads the line insert's result and removes the unfinished draft when it fails", () => {
    const b = block();
    const lines = /const \{ error: (\w+) \} = await supabase\s*\.from\("invoice_line_items"\)\s*\.insert\(/.exec(b);
    expect(lines, "the invoice_line_items insert does not bind its error").not.toBeNull();
    const failure = b.slice(lines!.index, b.indexOf("return new Response", lines!.index));
    expect(failure).toMatch(/\.from\("invoices"\)\s*\.delete\(\)/);
    expect(failure).toContain('.eq("status", "draft")');
    expect(failure).toContain("stripe.invoices.del(");
    expect(bareSupabaseAwaits(b), "create throws a write's result away").toEqual([]);
  });

  it("refuses a job that is not this company's or is in the trash before Stripe or any write (XC-30)", () => {
    const b = block();
    const jobRead = at(b, '.from("jobs")', "create");
    expect(jobRead, "create reaches Stripe before it checks the job").toBeLessThan(at(b, "stripe.customers", "create"));
    expect(jobRead, "create writes the invoice before it checks the job").toBeLessThan(at(b, '.from("invoices")', "create"));
    const guard = b.slice(jobRead, at(b, "if (draft_only) {", "create", jobRead));
    expect(guard).toContain('.eq("company_id", companyId)');
    expect(guard).toContain("if (job.deleted_at)");
    expect(guard).toContain('"job_in_trash"');
    expect(guard).toContain("status: 409");
    expect(guard).toContain('"job_not_found"');
    expect(guard).toContain("status: 404");
  });
});

describe("send_portal_email: refuses what it must not send, and changes nothing until the email is out (IP-13)", () => {
  const block = () => action("send_portal_email", "sync");

  it("reads status and decides before touching Stripe or the portal token", () => {
    const b = block();
    const select = /\.select\("([^"]*)"\)/.exec(b);
    expect(select?.[1]).toMatch(/\bstatus\b/);
    const decide = at(b, "invoiceSendDecision(", "send_portal_email");
    expect(decide).toBeLessThan(at(b, "stripe.invoices", "send_portal_email"));
    expect(decide).toBeLessThan(at(b, "client_portal_tokens", "send_portal_email"));
    expect(b).not.toContain("hostedInvoiceUrl");
  });

  it("marks sent only after a successful send, only from draft, and checks the write", () => {
    const b = block();
    const send = at(b, "invokeFunction(", "send_portal_email");
    const mark = at(b, 'status: "sent"', "send_portal_email");
    expect(mark, "the invoice is marked sent before the email goes out").toBeGreaterThan(send);
    expect(mark).toBeGreaterThan(at(b, "if (!sendRes.ok)", "send_portal_email"));
    const { binding, statement } = statementAt(b, b.lastIndexOf(".update(", mark));
    expect(binding).toMatch(/\berror\b/);
    expect(statement).toContain('.eq("status", "draft")');
  });

  it("finalizes the Stripe twin last, and only when the shared decision allows it", () => {
    const b = block();
    const finalize = at(b, "finalizeInvoice(", "send_portal_email");
    expect(finalize).toBeGreaterThan(at(b, "if (!sendRes.ok)", "send_portal_email"));
    expect(finalize).toBeGreaterThan(at(b, 'status: "sent"', "send_portal_email"));
    const decision = at(b, "stripeTwinFinalizeDecision(", "send_portal_email");
    expect(decision).toBeLessThan(finalize);
    expect(bareSupabaseAwaits(b)).toEqual([]);
  });

  it("only the send that marked the invoice sent finalizes, against the invoice as marked and the twin as it is now", () => {
    const b = block();
    const mark = at(b, 'status: "sent"', "send_portal_email");
    const { statement } = statementAt(b, b.lastIndexOf(".update(", mark));
    const markSelect = /\.select\("([^"]*)"\)/.exec(statement);
    expect(markSelect, "the mark does not return the row it marked").not.toBeNull();
    expect(markSelect![1]).toContain("amount_due");
    expect(markSelect![1]).toContain("amount_paid");

    const decision = at(b, "stripeTwinFinalizeDecision(", "send_portal_email");
    const call = b.slice(decision, b.indexOf("});", decision));
    expect(call).toContain("markedByThisSend:");
    // The amounts read before the email are stale by the time the email is out.
    expect(call).toMatch(/marked\[0\]|markedRow/);
    expect(call).not.toContain("inv.amount_due");

    const finalize = at(b, "finalizeInvoice(", "send_portal_email");
    const reread = b.indexOf("stripe.invoices.retrieve(", mark);
    expect(reread, "the twin is not read again after the mark").toBeGreaterThan(mark);
    expect(reread, "the twin is read again only after it was finalized").toBeLessThan(finalize);

    // A resend (markSent false) never reaches the finalize.
    const guard = at(b, "if (sendDecision.markSent)", "send_portal_email");
    expect(guard).toBeLessThan(finalize);
    expect(blockEnd(b, guard, "send_portal_email's markSent block"), "finalizeInvoice runs outside the markSent block").toBeGreaterThan(
      finalize,
    );
  });

  it("a Stripe twin deleted at Stripe does not stop the email; any other failed read stops it before anything changes", () => {
    const b = block();
    const firstRead = at(b, "stripe.invoices.retrieve(", "send_portal_email");
    const catchAt = at(b, "} catch (", "send_portal_email", firstRead);
    const handler = b.slice(catchAt, blockEnd(b, catchAt, "send_portal_email's first twin read"));
    at(handler, "isStripeResourceMissing(", "send_portal_email's first twin read");
    expect(handler).toMatch(/throw \w+/);
    expect(catchAt, "the twin read's catch comes after the email").toBeLessThan(at(b, "invokeFunction(", "send_portal_email"));
  });
});

describe("finalize: an issued invoice is left alone and the local total is never replaced (IP-13, IP-16)", () => {
  const block = () => action("finalize", "send_portal_email");

  it("returns for a non-draft before any Stripe call", () => {
    const b = block();
    expect(at(b, 'inv.status !== "draft"', "finalize")).toBeLessThan(at(b, "stripe.invoices.retrieve", "finalize"));
  });

  it("refuses a twin whose total differs before finalizing it", () => {
    const b = block();
    expect(at(b, "stripeTwinTotalsAgree(", "finalize")).toBeLessThan(at(b, "finalizeInvoice(", "finalize"));
    // Stripe's figures go INTO the shared merge; nothing else may carry them to the row.
    const call = at(b, "mergeStripeInvoiceSync(", "finalize");
    const outsideMerge = b.slice(0, call) + b.slice(at(b, "\n      );", "finalize's merge call", call));
    expect(outsideMerge).not.toContain("amount_due: stripeInv.amount_due");
  });

  it("Mark as Sent finalizes a Stripe twin without having Stripe email the customer (IP-38)", () => {
    const b = block();
    at(b, "body.mark_only === true", "finalize");
    const finalize = at(b, "finalizeInvoice(", "finalize");
    const finalizeCall = b.slice(finalize, b.indexOf(";", finalize));
    expect(finalizeCall, "a marked-only twin is finalized with automatic emails on").toMatch(
      /markOnly \? \{ auto_advance: false \}/,
    );
    const send = at(b, "sendInvoice(", "finalize");
    const guard = b.lastIndexOf("if (", send);
    const condition = b.slice(guard, b.indexOf("{", guard));
    expect(condition, "Stripe's send is not skipped for Mark as Sent").toContain("!markOnly");
    expect(b.slice(at(b, "return new Response", "finalize", send)), "the response does not say whether Stripe emailed").toContain(
      "emailed",
    );

    const src = read(INVOICE_DETAIL);
    const handleAction = slice(src, "const handleAction = async", "const handleWriteOff = async", INVOICE_DETAIL);
    at(handleAction, "mark_only: true", "InvoiceDetail handleAction");
  });

  it("refuses a closed twin, and an open twin issued at another total, before sending anything", () => {
    const b = block();
    const retrieve = at(b, "stripe.invoices.retrieve(", "finalize");
    const draftBranch = at(b, 'if (stripeInv.status === "draft")', "finalize");
    const closed = at(b, 'code: "stripe_closed"', "finalize");
    expect(closed).toBeGreaterThan(retrieve);
    expect(closed, "a void or uncollectible twin is refused only after it was finalized or sent").toBeLessThan(draftBranch);
    const closedGuard = b.slice(b.lastIndexOf("if (", closed), closed);
    expect(closedGuard).toContain('"void"');
    expect(closedGuard).toContain('"uncollectible"');

    const openGuard = /if \(stripeInv\.status === "open" && !stripeTwinTotalsAgree\(/.exec(b);
    expect(openGuard, "an open twin's total is not compared with the invoice's").not.toBeNull();
    expect(openGuard!.index).toBeGreaterThan(retrieve);
    expect(openGuard!.index).toBeLessThan(draftBranch);
    expect(b.slice(openGuard!.index, b.indexOf("status: 409", openGuard!.index))).toContain('code: "stripe_out_of_sync"');
    expect(openGuard!.index).toBeLessThan(at(b, "sendInvoice(", "finalize"));
  });

  it("marks the invoice by the shared money rule, never paid just because Stripe says paid", () => {
    const b = block();
    expect(b).not.toContain('stripeInv.status === "paid" ? "paid"');
    const updates = [...b.matchAll(/\.update\(/g)];
    const lastUpdate = updates[updates.length - 1].index!;
    const merge = at(b, "mergeStripeInvoiceSync(", "finalize");
    expect(merge).toBeLessThan(lastUpdate);
    const refusal = at(b, 'code: "stripe_status"', "finalize", merge);
    expect(refusal, "a status the merge did not issue is written anyway").toBeLessThan(lastUpdate);
    const { statement } = statementAt(b, lastUpdate);
    expect(statement).toContain("merge.patch.amount_paid");
    expect(statement).not.toContain("stripeInv.");
  });

  it("every status write is conditional on draft and checked", () => {
    const b = block();
    const updates = [...b.matchAll(/\.update\(/g)];
    expect(updates.length).toBeGreaterThanOrEqual(2);
    for (const u of updates) {
      const { binding, statement } = statementAt(b, u.index!);
      expect(binding, statement).toMatch(/\berror\b/);
      expect(statement).toContain('.eq("status", "draft")');
    }
    expect(bareSupabaseAwaits(b)).toEqual([]);
  });
});

describe("sync: the shared merge decides, and a concurrent write wins (IP-16)", () => {
  it("writes only the merge's patch, as a compare-and-set on updated_at", () => {
    const b = action("sync", "void");
    // Stripe's figures go INTO the merge; nothing else may carry them to the row.
    const call = at(b, "mergeStripeInvoiceSync(", "sync");
    const outsideMerge = b.slice(0, call) + b.slice(b.indexOf("});", call));
    expect(outsideMerge).not.toContain("amount_due: stripeInv.amount_due");
    const select = /\.from\("invoices"\)\s*\.select\("([^"]*)"\)/.exec(b);
    expect(select?.[1]).toContain("updated_at");
    const update = at(b, ".update({", "sync");
    expect([...b.matchAll(/\.update\(/g)].length, "sync writes the invoice in more than one place").toBe(1);
    expect(syncWriteKeys(b), "sync writes something other than the merge's patch").toEqual([
      "amount_due",
      "amount_paid",
      "status",
      "paid_at",
    ]);
    const { binding, statement } = statementAt(b, update);
    expect(binding).toMatch(/\berror\b/);
    expect(statement).toContain('.eq("updated_at", inv.updated_at)');
    expect(statement).toContain('.select("id")');
    expect(b.slice(update)).toMatch(/code: "changed"[\s\S]*status: 409/);
  });
});

describe("write_off: refuses before it touches Stripe or the invoice, and writes only the invoice it judged (IP-41)", () => {
  const block = () => action("write_off", "delete");

  it("decides from the invoice as read, before the write and before Stripe", () => {
    const b = block();
    expect(b).toMatch(/\.select\("id, status, amount_due, amount_paid, stripe_invoice_id, updated_at"\)/);
    const decide = at(b, "invoiceWriteOffDecision(inv)", "write_off");
    const update = at(b, ".update({", "write_off");
    const stripe = at(b, "stripe.invoices.retrieve(", "write_off");
    expect(decide, "write_off writes before it decides").toBeLessThan(update);
    expect(decide, "write_off reaches Stripe before it decides").toBeLessThan(stripe);
    expect(b, "a refusal is not answered as a conflict").toContain("status: 409");
  });

  it("writes bad_debt as a compare-and-set on updated_at, and voids the Stripe twin only once that landed", () => {
    const b = block();
    const update = at(b, ".update({", "write_off");
    expect([...b.matchAll(/\.update\(/g)].length, "write_off writes the invoice in more than one place").toBe(1);
    const { binding, statement } = statementAt(b, update);
    expect(binding).toMatch(/\berror\b/);
    expect(statement).toContain('.eq("updated_at", inv.updated_at)');
    expect(statement).toContain('.select("id")');
    expect(b.slice(update)).toMatch(/code: "changed"[\s\S]*status: 409/);
    expect(
      at(b, "stripe.invoices.retrieve(", "write_off"),
      "the Stripe twin is voided before the write-off is recorded",
    ).toBeGreaterThan(update);
    expect(bareSupabaseAwaits(b), "write_off throws a write's result away").toEqual([]);
  });
});

describe("a charge never takes a total edited after it was priced (IP-09 review)", () => {
  const issueBlock = () =>
    slice(read(MANAGE_INVOICES), "const issueDraftsForCharge = async", "return issued;", MANAGE_INVOICES);

  it("issuing reads the amounts back and gives the drafts back when they moved", () => {
    const b = issueBlock();
    const update = at(b, ".update(", "issueDraftsForCharge");
    const { statement } = statementAt(b, update);
    const returning = /\.select\("([^"]*)"\)/.exec(statement);
    expect(returning, "the issue does not return the rows it issued").not.toBeNull();
    expect(returning![1]).toContain("amount_due");
    expect(returning![1]).toContain("amount_paid");

    const message = at(b, "edited while the payment was being prepared", "issueDraftsForCharge");
    const thrown = b.lastIndexOf("throw new Error(", message);
    expect(thrown, "the edited-invoice refusal is not thrown").toBeGreaterThan(update);
    const release = b.lastIndexOf("releaseIssuedDrafts(", thrown);
    expect(release, "the drafts are not given back before the refusal").toBeGreaterThan(update);
    // The release belongs to this refusal, not the deleted-invoice one above it.
    expect(b.slice(release, thrown)).not.toContain("throw");
  });

  it("auto_charge and collect_payment pass the invoices as priced, not just their ids", () => {
    const auto = action("auto_charge", "collect_payment");
    at(auto, "issueDraftsForCharge([inv])", "auto_charge");
    expect(auto).not.toContain("issueDraftsForCharge([inv.id])");

    const collect = action("collect_payment", "create_subscription");
    const calls = [...collect.matchAll(/issueDraftsForCharge\((\w+)\)/g)];
    expect(calls.length, "collect_payment no longer issues drafts in both its Stripe branches").toBe(2);
    for (const c of calls) expect(c[1], "collect_payment still issues by id").not.toBe("draftIds");
    expect(collect).not.toContain("draftIds");
  });
});

describe("generate-recurring-invoices cleans up after itself and checks its writes (IP-15)", () => {
  it("removes the Stripe draft when the invoice or its line cannot be recorded", () => {
    const src = read(RECURRING);
    expect([...src.matchAll(/stripe\.invoices\.del\(/g)].length).toBeGreaterThanOrEqual(2);
    const lineErr = at(src, "if (lineItemError)", RECURRING);
    const afterLineErr = src.slice(lineErr, src.indexOf("// Finalize and send via Stripe", lineErr));
    expect(afterLineErr).toMatch(/\.from\("invoices"\)\s*\.delete\(\)/);
    expect(afterLineErr).toContain("stripe.invoices.del(");
    expect(bareSupabaseAwaits(src), "a recurring write's result is thrown away").toEqual([]);
  });
});

describe("InvoiceDetail shows the function's words, not the SDK's status line", () => {
  it("the email dialog and the Mark as Sent / Sync / Void actions read the refusal body", () => {
    const src = read(INVOICE_DETAIL);
    const handleAction = slice(src, "const handleAction = async", "const handleWriteOff = async", INVOICE_DETAIL);
    at(handleAction, "extractEdgeFunctionError(", "handleAction");
    const email = slice(src, "<InvoiceEmailDialog", "<InvoiceSmsDialog", INVOICE_DETAIL);
    at(email, "extractEdgeFunctionError(", "the email dialog");
    at(email, "data?.warning", "the email dialog");
    // A refused write-off (a draft, a payment that landed meanwhile) says why (IP-41).
    const writeOff = slice(src, "const handleWriteOff = async", "const formatCents =", INVOICE_DETAIL);
    at(writeOff, "extractEdgeFunctionError(", "handleWriteOff");
  });

  it("Sync reports what the sync did, on the invoice page and the customer's billing tab (IP-39)", () => {
    const src = read(INVOICE_DETAIL);
    const handleAction = slice(src, "const handleAction = async", "const handleWriteOff = async", INVOICE_DETAIL);
    at(handleAction, "syncResultToast(", "InvoiceDetail handleAction");
    expect(handleAction, "InvoiceDetail still says Status synced whatever the sync did").not.toContain(
      ': action === "sync" ? "Status synced"',
    );
    at(read(CUSTOMER_DETAIL), "syncResultToast(", CUSTOMER_DETAIL);

    const sync = action("sync", "void");
    const noLink = at(sync, "if (!inv.stripe_invoice_id) {", "sync");
    const noLinkBranch = sync.slice(noLink, at(sync, "stripe.invoices.retrieve(", "sync", noLink));
    expect(noLinkBranch, "an unlinked invoice's sync does not say nothing was synced").toContain("synced: false");
  });
});
