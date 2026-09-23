import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * WHICH PHOTOS A CUSTOMER'S VISIT REPORT MAY SHOW.
 *
 * Both visit reports -- the hosted page (get-visit-report) and the email
 * (send-visit-report) -- read the visit's own photos first. When there are
 * none they fall back to every photo at the same property on the visit's date.
 *
 * Until WO-01 a photo taken on a work order was stored with no property, so
 * that fallback could never pick one up. It now carries the work order's pool,
 * and without a fence a same-day repair or assessment photo would be published
 * in the hosted report and emailed to the homeowner as the record of a routine
 * service visit. VisitDetail's isThisVisit already leaves those photos out of
 * the in-app fallback, so the fence also keeps what the customer sees equal to
 * what staff see. `request_id` is the compat view's name for
 * visit_photos.work_order_id.
 *
 * No e2e test can reach this: the specs never open a real report, and the code
 * runs only once the functions are deployed. So this file is what notices the
 * fence going missing.
 *
 * It reads each function's syntax tree with the TypeScript compiler, so a
 * comment that mentions `.is('request_id', null)` never counts. For each file:
 *
 *   1. there are exactly two reads chained from .from('location_photos');
 *   2. exactly one of them is the same-day fallback, the one with
 *      .gte('created_at', ...), and it carries .is('request_id', null) and
 *      .is('deleted_at', null);
 *   3. the other is still scoped to the visit with .eq('visit_id', visit.id).
 *
 * The self-checks at the bottom run the rules against small inline sources to
 * prove they bite.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const FILES = ["supabase/functions/get-visit-report/index.ts", "supabase/functions/send-visit-report/index.ts"];

interface Link {
  method: string;
  args: readonly ts.Expression[];
}

function stringArg(node: ts.Expression | undefined): string | undefined {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
}

/**
 * Every query chain that starts at .from('location_photos'), as the list of
 * calls from `from` outward: `a.from(x).select(y).eq(z)` gives from, select, eq.
 */
function photoChains(fileName: string, text: string): { chains: Link[][]; sourceFile: ts.SourceFile } {
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const chains: Link[][] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "from" &&
      stringArg(node.arguments[0]) === "location_photos"
    ) {
      const chain: Link[] = [{ method: "from", args: node.arguments }];
      let current: ts.Node = node;
      while (
        ts.isPropertyAccessExpression(current.parent) &&
        current.parent.expression === current &&
        ts.isCallExpression(current.parent.parent) &&
        current.parent.parent.expression === current.parent
      ) {
        const call: ts.CallExpression = current.parent.parent;
        chain.push({ method: current.parent.name.text, args: call.arguments });
        current = call;
      }
      chains.push(chain);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { chains, sourceFile };
}

const hasCall = (chain: Link[], method: string, test: (args: readonly ts.Expression[]) => boolean): boolean =>
  chain.some((link) => link.method === method && test(link.args));

const isNullFilter = (column: string) => (args: readonly ts.Expression[]): boolean =>
  args.length === 2 && stringArg(args[0]) === column && args[1].kind === ts.SyntaxKind.NullKeyword;

function violations(fileName: string, text: string): string[] {
  const { chains, sourceFile } = photoChains(fileName, text);
  const found: string[] = [];
  if (chains.length !== 2) {
    found.push(`expected 2 location_photos reads (the visit's own and the same-day fallback), found ${chains.length}`);
  }
  const sameDay = chains.filter((c) => hasCall(c, "gte", (args) => stringArg(args[0]) === "created_at"));
  if (sameDay.length !== 1) {
    found.push(`expected exactly 1 same-day fallback (.gte('created_at', ...)), found ${sameDay.length}`);
  }
  for (const chain of sameDay) {
    if (!hasCall(chain, "is", isNullFilter("request_id"))) {
      found.push("the same-day fallback has no .is('request_id', null): a work order photo at this pool that day reaches the customer's report");
    }
    if (!hasCall(chain, "is", isNullFilter("deleted_at"))) {
      found.push("the same-day fallback has no .is('deleted_at', null): a trashed photo reaches the customer's report");
    }
  }
  for (const chain of chains.filter((c) => !sameDay.includes(c))) {
    const scoped = hasCall(
      chain,
      "eq",
      (args) => stringArg(args[0]) === "visit_id" && args[1]?.getText(sourceFile).replace(/\s+/g, "") === "visit.id",
    );
    if (!scoped) found.push("the visit's own photo read is no longer scoped with .eq('visit_id', visit.id)");
  }
  return found;
}

describe("visit reports keep work order photos out of the same-day fallback", () => {
  for (const rel of FILES) {
    it(rel, () => {
      expect(violations(rel, readFileSync(path.join(ROOT, rel), "utf8"))).toEqual([]);
    });
  }
});

describe("self-checks: the rules bite", () => {
  const visitRead = `
    await admin.from('location_photos').select('id').eq('property_id', visit.property_id).eq('visit_id', visit.id).is('deleted_at', null)
  `;
  const fenced = `
    ${visitRead}
    await admin.from('location_photos').select('id').eq('property_id', visit.property_id)
      .is('request_id', null).is('deleted_at', null).gte('created_at', dayStart).lte('created_at', dayEnd)
  `;

  it("passes a fenced fallback", () => {
    expect(violations("fixture.ts", fenced)).toEqual([]);
  });

  it("fails a fallback without the work order fence, even when a comment names it", () => {
    const source = `
      ${visitRead}
      // .is('request_id', null)
      await admin.from('location_photos').select('id').eq('property_id', visit.property_id)
        .is('deleted_at', null).gte('created_at', dayStart)
    `;
    expect(violations("fixture.ts", source)).toEqual([
      "the same-day fallback has no .is('request_id', null): a work order photo at this pool that day reaches the customer's report",
    ]);
  });

  it("fails a fence on the wrong value", () => {
    const source = fenced.replace(".is('request_id', null)", ".is('request_id', requestId)");
    expect(violations("fixture.ts", source)).toHaveLength(1);
  });

  it("fails when the visit's own read loses its visit scope", () => {
    const source = fenced.replace(".eq('visit_id', visit.id)", "");
    expect(violations("fixture.ts", source)).toEqual([
      "the visit's own photo read is no longer scoped with .eq('visit_id', visit.id)",
    ]);
  });

  it("fails when a third read appears", () => {
    expect(violations("fixture.ts", `${fenced}\n${visitRead}`)).toHaveLength(1);
  });
});
