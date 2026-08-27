// Schema audit: validate every PostgREST query in src/ and supabase/functions/
// against the generated database types.
//
// Why this exists, in one line: `npx tsc --noEmit` exits 0 on
// `.from("visits").select("location_id")` because a select string is just a
// string to the compiler -- so a clean typecheck has never been evidence that a
// query is valid. Every defect this guard targets shares one shape: a query
// 42703s or 22P02s, the error is discarded, the empty result reads as "no data",
// and something downstream subtracts from or deletes based on that empty set.
//
// Usage:  node scripts/schema-audit/audit.mjs [--json] [--update-baseline]

import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import ts from "typescript";
import { loadOracle, resolveEmbed } from "./oracle.mjs";
import { parseSelect, filterPath, orFilterColumns, bareColumn } from "./select-parser.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const TYPES = path.join(ROOT, "src", "integrations", "supabase", "types.ts");
const BASELINE = path.join(HERE, "baseline.json");
const ROOTS = [path.join(ROOT, "src"), path.join(ROOT, "supabase", "functions")];

// ── finding codes ────────────────────────────────────────────────────────────
// E_* are defects: the query is wrong and will fail at runtime.
// U_* are blind spots: the query could not be checked statically. They are
// findings too -- an unchecked query must not look like a passing one -- but
// they are baselined so that only NEW blindness breaks the build.
const CODES = {
  E_TABLE: "E_TABLE",
  E_COLUMN: "E_COLUMN",
  E_EMBED: "E_EMBED",
  E_FILTER_COLUMN: "E_FILTER_COLUMN",
  E_WRITE_KEY: "E_WRITE_KEY",
  E_ENUM_VALUE: "E_ENUM_VALUE",
  E_RPC: "E_RPC",
  E_SELECT_SYNTAX: "E_SELECT_SYNTAX",
  U_TABLE: "U_TABLE",
  U_SELECT: "U_SELECT",
  U_WRITE_PAYLOAD: "U_WRITE_PAYLOAD",
  U_FILTER_COLUMN: "U_FILTER_COLUMN",
};
const isError = (code) => code.startsWith("E_");

// Filter builders whose first string argument names a column.
const FILTER_METHODS = new Set([
  "eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "likeAllOf", "likeAnyOf",
  "is", "in", "contains", "containedBy", "overlaps", "textSearch",
  "rangeGt", "rangeGte", "rangeLt", "rangeLte", "rangeAdjacent",
]);
// Comparisons whose value can be checked against an enum's allowed values.
const ENUM_COMPARABLE = new Set(["eq", "neq", "in", "is"]);
const WRITE_METHODS = new Set(["insert", "update", "upsert"]);
// Methods that keep a PostgREST builder alive, so the chain walk should not stop.
const CHAIN_METHODS = new Set([
  ...FILTER_METHODS, ...WRITE_METHODS, "select", "order", "not", "filter", "match", "or",
  "limit", "range", "single", "maybeSingle", "delete", "returns", "abortSignal",
  "csv", "geojson", "explain", "throwOnError", "setHeader", "then", "rollback",
  "onConflict", "count", "head", "eqAny",
]);

// ── source discovery ─────────────────────────────────────────────────────────
function walkFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "dist" || e.name === ".git") continue;
      walkFiles(p, out);
    } else if (/\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) {
      if (path.resolve(p) === TYPES) continue; // the oracle audits nothing
      out.push(p);
    }
  }
  return out;
}

// ── per-file, per-scope constant resolution ──────────────────────────────────
// Scoped per file on purpose: a global map mis-attributes values, because many
// files in this repo declare their own `const cols = "..."`. Scoped per *block*
// as well, because a single file routinely declares `const payload = {...}` in
// several sibling handlers -- keeping only the last one made LocationDetail's
// equipment insert look like it was writing pool-guide columns. A name resolves
// only against a declaration that lexically encloses the use site.

/** Nearest enclosing lexical scope, for deciding which declaration a use sees. */
function scopeOf(node) {
  let n = node.parent;
  while (n) {
    if (
      ts.isSourceFile(n) ||
      ts.isBlock(n) ||
      ts.isModuleBlock(n) ||
      ts.isCaseBlock(n) ||
      ts.isForStatement(n) ||
      ts.isForOfStatement(n) ||
      ts.isForInStatement(n) ||
      (ts.isArrowFunction(n) && !ts.isBlock(n.body))
    )
      return n;
    n = n.parent;
  }
  return null;
}

/**
 * Pick the declaration of `name` that a use at `pos` actually sees: innermost
 * enclosing scope wins, and only declarations that appear before the use count.
 */
function lookup(bucket, name, pos) {
  const candidates = bucket.get(name);
  if (!candidates || !candidates.length) return undefined;
  let best;
  for (const c of candidates) {
    if (c.declStart > pos) continue;
    if (!c.scope) continue;
    if (pos < c.scope.getStart() || pos > c.scope.end) continue;
    if (!best) {
      best = c;
      continue;
    }
    // Innermost enclosing scope wins. Within a single scope the latest
    // declaration before the use wins, so a name that is declared once and then
    // reassigned resolves to the reassignment rather than to whichever entry
    // happened to be pushed first.
    const nesting = c.scope.getStart() - best.scope.getStart();
    if (nesting > 0 || (nesting === 0 && c.declStart > best.declStart)) best = c;
  }
  return best ? best.value : undefined;
}

const push = (bucket, name, entry) => {
  if (!bucket.has(name)) bucket.set(name, []);
  bucket.get(name).push(entry);
};

function collectConstants(source) {
  const strings = new Map();
  const arrays = new Map();
  const objects = new Map();
  // `const cols = withAgentType ? A : B` -- one name, two select strings that
  // both ship. Kept apart from `strings` so both branches get validated.
  const variants = new Map();
  const pending = [];

  const unwrap = (n) => {
    while (n && (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression?.(n)))
      n = n.expression;
    return n;
  };

  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const name = node.name.text;
      const init = unwrap(node.initializer);
      const where = { scope: scopeOf(node), declStart: node.getStart(source) };
      if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
        push(strings, name, { ...where, value: init.text });
      } else if (ts.isArrayLiteralExpression(init)) {
        const vals = init.elements.map(unwrap);
        if (vals.length && vals.every((v) => ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v))) {
          push(arrays, name, { ...where, value: vals.map((v) => v.text) });
        } else {
          push(objects, name, { ...where, value: init });
        }
      } else if (ts.isObjectLiteralExpression(init)) {
        push(objects, name, { ...where, value: init });
      } else if (ts.isTemplateExpression(init) || ts.isConditionalExpression(init) || ts.isBinaryExpression(init)) {
        pending.push([name, init, where]);
      } else {
        // Anything else, recorded so resolvePayload can try. Until 2026-08-26
        // only literals were recorded, so the commonest bulk-write shape in this
        // codebase was a blind spot by construction:
        //
        //     const rows = items.map((i) => ({ ... }));
        //     await supabase.from("invoice_line_items").insert(rows);
        //
        // resolvePayload already understood `items.map((i) => ({...}))` INLINE;
        // it just could not follow the name. Six of the 55 baselined blind
        // spots were exactly that, two of them the manage-invoices line-item
        // writes. resolvePayload still returns `resolved: false` for anything it
        // cannot make sense of, so recording more names cannot make it guess --
        // it can only let it reach a shape it already knows how to read.
        push(objects, name, { ...where, value: init });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  const consts = { strings, arrays, objects, variants };

  // Computed constants can reference other constants declared later in the file,
  // so settle them iteratively rather than in one ordered pass.
  for (let pass = 0; pass < 3; pass++) {
    for (const [name, node, where] of pending) {
      if (lookup(variants, name, where.declStart) !== undefined) continue;
      const vs = resolveStringVariants(node, consts);
      if (vs === null) continue;
      push(variants, name, { ...where, value: vs });
      if (vs.length === 1) push(strings, name, { ...where, value: vs[0] });
    }
  }
  return consts;
}

/** `${A}` / `${ARR.join(", ")}` are the two spellings this repo uses. */
function resolveTemplate(node, consts) {
  let out = node.head.text;
  for (const span of node.templateSpans) {
    const v = resolveStringExpr(span.expression, consts);
    if (v === null) return null;
    out += v + span.literal.text;
  }
  return out;
}

function resolveStringExpr(expr, consts) {
  const { strings, arrays } = consts;
  let e = expr;
  while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;

  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isTemplateExpression(e)) return resolveTemplate(e, consts);
  if (ts.isIdentifier(e)) {
    const v = lookup(strings, e.text, e.getStart());
    return v === undefined ? null : v;
  }

  // `"id, name, " + LOCATION_EMBED` -- concatenation is as common here as
  // interpolation, and it hides the tail of the select just as completely.
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const l = resolveStringExpr(e.left, consts);
    if (l === null) return null;
    const r = resolveStringExpr(e.right, consts);
    if (r === null) return null;
    return l + r;
  }

  // `FIELDS.join(", ")` -- the shape that hid the equipment defect. The select
  // string never appears as a literal anywhere, so a literal-only scanner reads
  // that query as if it did not exist.
  if (
    ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    e.expression.name.text === "join"
  ) {
    const target = e.expression.expression;
    let list = null;
    if (ts.isIdentifier(target)) {
      const v = lookup(arrays, target.text, target.getStart());
      if (v !== undefined) list = v;
    } else if (ts.isArrayLiteralExpression(target)) {
      const vals = target.elements.filter((x) => ts.isStringLiteral(x));
      if (vals.length === target.elements.length) list = vals.map((v) => v.text);
    }
    if (!list) return null;
    const sepArg = e.arguments[0];
    const sep = sepArg && ts.isStringLiteral(sepArg) ? sepArg.text : ",";
    return list.join(sep);
  }
  return null;
}

/**
 * A select string is sometimes chosen at runtime (`withAgentType ? A : B`).
 * Both branches ship, so both get validated -- checking one and calling the
 * query covered would be exactly the blind spot this audit exists to close.
 * @returns {string[]|null}
 */
function resolveStringVariants(expr, consts, depth = 0) {
  let e = expr;
  while (e && (ts.isAsExpression(e) || ts.isParenthesizedExpression(e))) e = e.expression;
  if (!e || depth > 4) return null;
  if (ts.isIdentifier(e)) {
    const multi = lookup(consts.variants, e.text, e.getStart());
    if (multi !== undefined) return multi;
  }
  if (ts.isConditionalExpression(e)) {
    const a = resolveStringVariants(e.whenTrue, consts, depth + 1);
    const b = resolveStringVariants(e.whenFalse, consts, depth + 1);
    if (!a || !b) return null;
    return [...a, ...b];
  }
  const v = resolveStringExpr(e, consts);
  return v === null ? null : [v];
}

// ── payload key resolution ───────────────────────────────────────────────────
/** @returns {{keys: string[], values: Map<string, string>, resolved: boolean}} */
function resolvePayload(expr, consts, depth = 0) {
  const keys = new Set();
  const values = new Map();
  let resolved = true;
  if (depth > 4 || !expr) return { keys: [], values, resolved: false };

  let e = expr;
  while (
    ts.isAsExpression(e) ||
    ts.isParenthesizedExpression(e) ||
    ts.isNonNullExpression(e) ||
    // `await Promise.all(...)` is how the quote line-item writes are built.
    ts.isAwaitExpression(e)
  )
    e = e.expression;

  const merge = (r) => {
    for (const k of r.keys) keys.add(k);
    for (const [k, v] of r.values) values.set(k, v);
    if (!r.resolved) resolved = false;
  };

  if (ts.isObjectLiteralExpression(e)) {
    for (const p of e.properties) {
      if (ts.isSpreadAssignment(p)) {
        // A spread can carry any key; say so rather than pretend the object was read.
        const inner = resolvePayload(p.expression, consts, depth + 1);
        if (inner.resolved) merge(inner);
        else resolved = false;
        continue;
      }
      const n = p.name;
      if (!n) {
        resolved = false;
        continue;
      }
      if (ts.isComputedPropertyName(n)) {
        resolved = false;
        continue;
      }
      const key = ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : null;
      if (!key) {
        resolved = false;
        continue;
      }
      keys.add(key);
      if (ts.isPropertyAssignment(p)) {
        let v = p.initializer;
        while (ts.isAsExpression(v) || ts.isParenthesizedExpression(v)) v = v.expression;
        if (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) values.set(key, v.text);
      }
    }
    return { keys: [...keys], values, resolved };
  }

  if (ts.isArrayLiteralExpression(e)) {
    if (e.elements.length === 0) return { keys: [], values, resolved: true };
    for (const el of e.elements) merge(resolvePayload(el, consts, depth + 1));
    return { keys: [...keys], values, resolved };
  }

  if (ts.isConditionalExpression(e)) {
    merge(resolvePayload(e.whenTrue, consts, depth + 1));
    merge(resolvePayload(e.whenFalse, consts, depth + 1));
    return { keys: [...keys], values, resolved };
  }

  if (ts.isIdentifier(e)) {
    const decl = lookup(consts.objects, e.text, e.getStart());
    if (decl !== undefined) return resolvePayload(decl, consts, depth + 1);
  }

  if (ts.isCallExpression(e)) {
    // `Promise.all(<something that produces the rows>)` -- QuoteCreate and
    // QuoteDetail build their line items with an async .map inside Promise.all.
    if (
      ts.isPropertyAccessExpression(e.expression) &&
      ts.isIdentifier(e.expression.expression) &&
      e.expression.expression.text === "Promise" &&
      (e.expression.name.text === "all" || e.expression.name.text === "allSettled") &&
      e.arguments[0]
    ) {
      if (e.expression.name.text === "all") return resolvePayload(e.arguments[0], consts, depth + 1);
      return { keys: [], values, resolved: false }; // allSettled wraps each row
    }

    if (ts.isPropertyAccessExpression(e.expression)) {
      const method = e.expression.name.text;

      // `rows.map((r) => ({ ... }))` -- the usual shape for bulk inserts here.
      if (method === "map" || method === "flatMap") {
        const fn = e.arguments[0];
        if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
          const body = fn.body;
          if (body && !ts.isBlock(body)) return resolvePayload(body, consts, depth + 1);
          if (body && ts.isBlock(body)) {
            const ret = body.statements.find(ts.isReturnStatement);
            if (ret?.expression) return resolvePayload(ret.expression, consts, depth + 1);
          }
        }
        return { keys: [], values, resolved: false };
      }

      // ELEMENT-SHAPE-PRESERVING array methods. Every visits insert in this
      // codebase writes `free.filter(...)` or `batch.slice(i, i + 50)` -- the
      // rows are the same rows, a subset or a reordering of them, so whatever
      // the receiver resolves to is what gets written. This is not a guess: none
      // of these methods can introduce a key the receiver did not have.
      if (
        method === "filter" ||
        method === "slice" ||
        method === "sort" ||
        method === "reverse" ||
        method === "toSorted" ||
        method === "toReversed"
      ) {
        return resolvePayload(e.expression.expression, consts, depth + 1);
      }
    }
  }

  return { keys: [], values, resolved: false };
}

// ── chain extraction ─────────────────────────────────────────────────────────
const NON_POSTGREST_FROM = /(^|[.\s(])(Array|Object|Set|Map|Buffer|Uint8Array|Int32Array|Float64Array)$/;

/** Walk up `a.from("t")` through `.select().eq()...` collecting the applied methods. */
function collectChain(fromCall) {
  const calls = [];
  let node = fromCall;
  for (;;) {
    const parent = node.parent;
    if (!parent) break;
    if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isAwaitExpression(parent) || ts.isNonNullExpression(parent)) {
      node = parent;
      continue;
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
      const call = parent.parent;
      if (ts.isCallExpression(call) && call.expression === parent) {
        calls.push({ name: parent.name.text, call });
        node = call;
        continue;
      }
    }
    break;
  }
  return { calls, tail: node };
}

/**
 * If the chain's result lands in a variable, later `.eq()` on that variable is
 * still this table. Returns the binding node and how the name was bound, not
 * just the name: a declaration and an assignment to the same name are visible
 * over different ranges, and conflating them is what made one `let q` swallow
 * its siblings.
 */
function bindingFor(tailNode) {
  let n = tailNode;
  while (n.parent && (ts.isParenthesizedExpression(n.parent) || ts.isAsExpression(n.parent) || ts.isAwaitExpression(n.parent)))
    n = n.parent;
  const p = n.parent;
  if (!p) return null;
  if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer === n)
    return { name: p.name.text, node: p, kind: "declaration" };
  if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(p.left) && p.right === n)
    return { name: p.left.text, node: p, kind: "assignment" };
  return null;
}

/**
 * The range a `.from()` binding is visible over. A declaration binds to the
 * block it was written in -- that is the whole point, since sibling branches
 * routinely each declare their own `let q` for a different table. An assignment
 * creates no binding, so it inherits the scope of the declaration it overwrites:
 * scoping `if (x) q = supabase.from("b")` to that `if` block would hide it from
 * every use after the block, which is where such a query is actually run.
 */
function builderBinding(builders, binding) {
  const declStart = binding.node.getStart();
  if (binding.kind === "assignment") {
    const enclosing = (builders.get(binding.name) ?? []).filter(
      (c) =>
        c.kind === "declaration" &&
        c.scope &&
        declStart >= c.scope.getStart() &&
        declStart <= c.scope.end,
    );
    let owner;
    for (const c of enclosing) if (!owner || c.scope.getStart() > owner.scope.getStart()) owner = c;
    if (owner) return { scope: owner.scope, declStart, kind: binding.kind };
  }
  return { scope: scopeOf(binding.node), declStart, kind: binding.kind };
}

// ── validation ───────────────────────────────────────────────────────────────
function makeReporter(oracle, relFile, source, findings) {
  const at = (node) => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return { line: line + 1, col: character + 1 };
  };
  return (node, code, message, detail) => {
    const { line, col } = at(node);
    findings.push({ file: relFile, line, col, code, message, detail: detail ?? message });
  };
}

function validateSelectTree(oracle, table, tree, report, node, prefix = "") {
  const info = oracle.tables.get(table);
  if (!info) return;
  for (const col of tree.columns) {
    if (!info.row.has(col)) {
      report(
        node,
        CODES.E_COLUMN,
        `select: \`${table}\` has no column \`${prefix}${col}\``,
        `${table}.${col}`,
      );
    }
  }
  for (const emb of tree.embeds) {
    const { target, reason } = resolveEmbed(oracle, table, emb.name);
    if (!target) {
      report(node, CODES.E_EMBED, `select: ${reason}`, `${table}->${emb.name}`);
      continue;
    }
    validateSelectTree(oracle, target, emb.node, report, node, `${emb.name}.`);
  }
}

/** Walk a dotted filter reference through embeds; returns {table, column} or an error string. */
function resolveFilterRef(oracle, table, segments) {
  let cur = table;
  for (let i = 0; i < segments.length - 1; i++) {
    const { target } = resolveEmbed(oracle, cur, segments[i]);
    if (!target) return { error: `\`${segments[i]}\` is not a relation of \`${cur}\`` };
    cur = target;
  }
  const col = segments[segments.length - 1];
  const info = oracle.tables.get(cur);
  if (!info) return { error: `unknown table \`${cur}\`` };
  if (!info.row.has(col)) return { error: `\`${cur}\` has no column \`${col}\`` };
  return { table: cur, column: col };
}

function checkEnumValue(oracle, tableName, column, value, node, report) {
  const info = oracle.tables.get(tableName);
  const enumName = info?.enumOf.get(column);
  if (!enumName) return;
  const allowed = oracle.enums.get(enumName);
  if (!allowed || allowed.size === 0) return;
  if (!allowed.has(value)) {
    report(
      node,
      CODES.E_ENUM_VALUE,
      `\`${tableName}.${column}\` is enum ${enumName}; \`${value}\` is not one of (${[...allowed].join(", ")}) -- Postgres answers 22P02, not an empty set`,
      `${tableName}.${column}=${value}`,
    );
  }
}

/**
 * `.not("status", "in", "(closed,cancelled)")` hands PostgREST the raw list
 * syntax, not one value. Reading that string as a single enum literal reported
 * seven phantom failures on the first run of this audit.
 */
function inListLiteral(text) {
  const t = text.trim();
  if (!t.startsWith("(") || !t.endsWith(")")) return null;
  const body = t.slice(1, -1);
  if (!body.trim()) return [];
  return body.split(",").map((v) => v.trim().replace(/^["']|["']$/g, ""));
}

function literalStrings(expr, consts, op) {
  let e = expr;
  while (e && (ts.isAsExpression(e) || ts.isParenthesizedExpression(e))) e = e.expression;
  if (!e) return null;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) {
    if (op === "in") {
      const list = inListLiteral(e.text);
      return list ?? [e.text];
    }
    return [e.text];
  }
  if (ts.isIdentifier(e)) {
    const v = lookup(consts.arrays, e.text, e.getStart());
    if (v !== undefined) return v;
    return null;
  }
  if (ts.isArrayLiteralExpression(e)) {
    const vals = [];
    for (let el of e.elements) {
      while (ts.isAsExpression(el) || ts.isParenthesizedExpression(el)) el = el.expression;
      if (ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el)) vals.push(el.text);
      else return null;
    }
    return vals;
  }
  return null;
}

function validateCall(oracle, table, name, call, consts, report) {
  const args = call.arguments;

  if (name === "select") {
    const arg = args[0];
    if (!arg) return; // `.select()` is `*`
    const variants = resolveStringVariants(arg, consts);
    if (variants === null) {
      report(
        call,
        CODES.U_SELECT,
        `select string on \`${table}\` is not statically resolvable -- this query is NOT checked`,
        `${table}:select-unresolved`,
      );
      return;
    }
    const seenSel = new Set();
    for (const sel of variants) {
      if (sel.trim() === "" || seenSel.has(sel)) continue;
      seenSel.add(sel);
      const open = (sel.match(/\(/g) || []).length;
      const close = (sel.match(/\)/g) || []).length;
      if (open !== close) {
        report(call, CODES.E_SELECT_SYNTAX, `select string on \`${table}\` has unbalanced parentheses`, `${table}:select-syntax`);
        continue;
      }
      validateSelectTree(oracle, table, parseSelect(sel), report, call);
    }
    return;
  }

  if (FILTER_METHODS.has(name) || name === "not" || name === "filter" || name === "order") {
    const arg = args[0];
    const ref = arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
      ? arg.text
      : arg
        ? resolveStringExpr(arg, consts)
        : null;
    if (ref === null) {
      if (name === "order" && !arg) return;
      report(call, CODES.U_FILTER_COLUMN, `.${name}() column on \`${table}\` is not a literal -- not checked`, `${table}:${name}-unresolved`);
      return;
    }

    // `.order("x", { referencedTable: "customers" })` orders inside an embed.
    let base = table;
    const opts = name === "order" ? args[1] : null;
    if (opts && ts.isObjectLiteralExpression(opts)) {
      for (const p of opts.properties) {
        if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) continue;
        if (p.name.text !== "referencedTable" && p.name.text !== "foreignTable") continue;
        let v = p.initializer;
        while (ts.isAsExpression(v)) v = v.expression;
        if (ts.isStringLiteral(v)) {
          const { target } = resolveEmbed(oracle, table, v.text);
          if (target) base = target;
        }
      }
    }

    const segs = filterPath(ref);
    if (!segs) {
      report(call, CODES.U_FILTER_COLUMN, `.${name}() column \`${ref}\` on \`${table}\` is not a plain reference -- not checked`, `${table}:${name}:${ref}`);
      return;
    }
    const res = resolveFilterRef(oracle, base, segs);
    if (res.error) {
      report(call, CODES.E_FILTER_COLUMN, `.${name}(): ${res.error}`, `${base}.${segs.join(".")}`);
      return;
    }

    // Enum values: a column-only checker misses these, and `.eq("status","client")`
    // on a 1503-customer tenant returned 22P02 and rendered as "0 customers".
    const valueArg = name === "not" || name === "filter" ? args[2] : args[1];
    const opArg = name === "not" || name === "filter" ? args[1] : null;
    const op = opArg && ts.isStringLiteral(opArg) ? opArg.text : name;
    if (ENUM_COMPARABLE.has(op) && valueArg) {
      const vals = literalStrings(valueArg, consts, op);
      if (vals) for (const v of vals) checkEnumValue(oracle, res.table, res.column, v, call, report);
    }
    return;
  }

  if (name === "match") {
    const arg = args[0];
    if (!arg || !ts.isObjectLiteralExpression(arg)) {
      if (arg) report(call, CODES.U_FILTER_COLUMN, `.match() on \`${table}\` is not an object literal -- not checked`, `${table}:match-unresolved`);
      return;
    }
    for (const p of arg.properties) {
      if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) continue;
      const n = p.name;
      const key = ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : null;
      if (!key) continue;
      const segs = filterPath(key);
      const res = segs ? resolveFilterRef(oracle, table, segs) : { error: `\`${key}\` is not a plain reference` };
      if (res.error) report(call, CODES.E_FILTER_COLUMN, `.match(): ${res.error}`, `${table}.${key}`);
    }
    return;
  }

  if (name === "or") {
    const arg = args[0];
    const s = arg ? resolveStringExpr(arg, consts) : null;
    if (s === null) {
      if (arg) report(call, CODES.U_FILTER_COLUMN, `.or() filter on \`${table}\` is not statically resolvable -- not checked`, `${table}:or-unresolved`);
      return;
    }
    for (const ref of orFilterColumns(s)) {
      const segs = filterPath(ref);
      if (!segs) continue;
      const res = resolveFilterRef(oracle, table, segs);
      if (res.error) report(call, CODES.E_FILTER_COLUMN, `.or(): ${res.error}`, `${table}.${ref}`);
    }
    return;
  }

  if (WRITE_METHODS.has(name)) {
    const info = oracle.tables.get(table);
    if (!info) return;
    const allowed = name === "update" ? info.update : info.insert;
    const { keys, values, resolved } = resolvePayload(args[0], consts);
    if (!resolved && keys.length === 0) {
      report(call, CODES.U_WRITE_PAYLOAD, `.${name}() payload for \`${table}\` is not statically resolvable -- write keys NOT checked`, `${table}:${name}-unresolved`);
    }
    for (const k of keys) {
      if (!allowed.has(k)) {
        report(call, CODES.E_WRITE_KEY, `.${name}(): \`${table}\` has no writable column \`${k}\``, `${table}.${k}`);
      }
    }
    for (const [k, v] of values) {
      if (allowed.has(k)) checkEnumValue(oracle, table, k, v, call, report);
    }

    // `.upsert(x, { onConflict: "a,b" })` names columns too.
    const opts = args[1];
    if (opts && ts.isObjectLiteralExpression(opts)) {
      for (const p of opts.properties) {
        if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name) || p.name.text !== "onConflict") continue;
        let v = p.initializer;
        while (ts.isAsExpression(v)) v = v.expression;
        if (!ts.isStringLiteral(v)) continue;
        for (const raw of v.text.split(",")) {
          const c = bareColumn(raw);
          if (c && !info.row.has(c)) {
            report(call, CODES.E_COLUMN, `.upsert onConflict: \`${table}\` has no column \`${c}\``, `${table}.${c}`);
          }
        }
      }
    }
  }
}

// ── per-file audit ───────────────────────────────────────────────────────────
function auditFile(oracle, file, findings) {
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  const text = fs.readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /* tsx */ ts.ScriptKind.TSX);
  const report = makeReporter(oracle, rel, source, findings);
  const consts = collectConstants(source);

  const seen = new Set();
  // identifier -> table, for the `let q = supabase.from("x"); q = q.eq(...)`
  // pattern. Scoped per declaration, not per name: RouteMap and Schedule each
  // give three different tables a builder called `q`, and keeping only the last
  // one made every filter in the earlier branches resolve against the wrong
  // table -- reporting `visits has no column assigned_agent_id` for a query
  // that reads `.from("jobs")`.
  const builders = new Map();

  const pass1 = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "from"
    ) {
      const objText = node.expression.expression.getText(source).trim();
      // `Array.from`, `supabase.storage.from(bucket)` -- same method name, different world.
      if (NON_POSTGREST_FROM.test(objText) || /\.storage$/.test(objText) || /storage$/.test(objText)) {
        ts.forEachChild(node, pass1);
        return;
      }
      let arg = node.arguments[0];
      while (arg && (ts.isAsExpression(arg) || ts.isParenthesizedExpression(arg))) arg = arg.expression;

      const { calls, tail } = collectChain(node);
      const binding = bindingFor(tail);

      if (!arg || !(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
        const resolvedName = arg ? resolveStringExpr(arg, consts) : null;
        if (resolvedName === null) {
          report(node, CODES.U_TABLE, `.from() table name is dynamic -- this query and its columns are NOT checked`, "from-dynamic");
          for (const c of calls) seen.add(c.call);
          ts.forEachChild(node, pass1);
          return;
        }
        arg = { text: resolvedName };
      }

      const table = arg.text;
      if (!oracle.tables.has(table)) {
        report(node, CODES.E_TABLE, `no table or view named \`${table}\` in the public schema`, table);
        for (const c of calls) seen.add(c.call);
        ts.forEachChild(node, pass1);
        return;
      }
      if (binding) push(builders, binding.name, { ...builderBinding(builders, binding), value: table });
      for (const { name, call } of calls) {
        seen.add(call);
        validateCall(oracle, table, name, call, consts, report);
      }
    }

    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "rpc"
    ) {
      let arg = node.arguments[0];
      while (arg && (ts.isAsExpression(arg) || ts.isParenthesizedExpression(arg))) arg = arg.expression;
      if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
        if (oracle.functions.size > 0 && !oracle.functions.has(arg.text)) {
          report(node, CODES.E_RPC, `no database function named \`${arg.text}\``, `rpc:${arg.text}`);
        }
      }
    }

    ts.forEachChild(node, pass1);
  };
  pass1(source);

  // Second pass: filters applied to a builder variable after the chain broke.
  const pass2 = (node) => {
    if (
      ts.isCallExpression(node) &&
      !seen.has(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      CHAIN_METHODS.has(node.expression.name.text)
    ) {
      let target = node.expression.expression;
      while (ts.isAsExpression(target) || ts.isParenthesizedExpression(target) || ts.isNonNullExpression(target))
        target = target.expression;
      const table = ts.isIdentifier(target) ? lookup(builders, target.text, node.getStart()) : undefined;
      if (table !== undefined) {
        seen.add(node);
        validateCall(oracle, table, node.expression.name.text, node, consts, report);
        // `q = q.eq(...)` keeps the same table on the same name; chained
        // `.select().eq()` off that call is the same builder too.
        const { calls } = collectChain(node);
        for (const { name, call } of calls) {
          if (seen.has(call)) continue;
          seen.add(call);
          validateCall(oracle, table, name, call, consts, report);
        }
      }
    }
    ts.forEachChild(node, pass2);
  };
  pass2(source);
}

// ── baseline ─────────────────────────────────────────────────────────────────
//
// THE BASELINE USED TO ABSORB NEW BLIND SPOTS. Until 2026-08-26 `accepted` was a
// flat ARRAY of `file::CODE::detail` strings -- no line number, no occurrence
// count -- so every unresolvable write of the same kind in the same file
// collapsed onto ONE key. Measured: 47 entries covered 55 findings, meaning 8
// unresolved sites were already invisible.
//
// PROVEN, not inferred: a brand-new unresolvable write inserted into
// src/pages/Index.tsx (which already carried a `visits:insert-unresolved` entry)
// exited 0 with new-unchecked=0 while baselined-unchecked went 55 -> 56. The
// same insert in CollectDeposit.tsx, which had no entry, correctly exited 1. So
// the audit's protection depended on whether a file happened to be listed --
// and the files most likely to be listed are the busiest ones, which are the
// money paths.
//
// The key now carries a COUNT. A second unresolvable write in an already-listed
// file takes the count past what is baselined and the extra occurrences are
// reported as new, with their real line numbers. Line numbers are deliberately
// NOT part of the key: keying on lines would make every edit above a site look
// like a new finding, and a guard that cries wolf on every diff gets ignored.
const fingerprint = (f) => `${f.file}::${f.code}::${f.detail}`;

/** @returns {Record<string, number>} fingerprint -> how many are accepted */
function loadBaseline() {
  if (!fs.existsSync(BASELINE)) return {};
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
  } catch (e) {
    console.error(`schema-audit: baseline.json is unreadable (${e.message}); treating it as empty.`);
    return {};
  }
  const accepted = raw.accepted;
  if (Array.isArray(accepted)) {
    // Refuse rather than degrade. Running against the old array shape would
    // report OK while a second unresolved site in a listed file hid behind the
    // first -- which is the exact defect this format change exists to close.
    console.error(
      `schema-audit: baseline.json is in the OLD array format, which CANNOT see a second\n` +
        `unresolved site in an already-listed file (measured: 47 entries covering 55 findings).\n` +
        `Regenerate it with \`npm run schema:baseline\` and commit the result.`,
    );
    process.exit(2);
  }
  return accepted && typeof accepted === "object" ? accepted : {};
}

/**
 * Same file, but tolerant of the old array shape -- used only by --update-baseline,
 * where the point is to REPLACE it. An old-format file has no counts to compare
 * against, so every key reads as growth and the update refuses without
 * --allow-growth. That is the correct one-time cost of the format change: the
 * person converting it has to look at the list.
 */
function loadBaselineRaw() {
  try {
    const raw = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
    if (Array.isArray(raw.accepted)) return Object.fromEntries(raw.accepted.map((k) => [k, 1]));
    return raw.accepted && typeof raw.accepted === "object" ? raw.accepted : {};
  } catch {
    return {};
  }
}

/**
 * Split current unresolved findings into "covered by the baseline" and "new",
 * counting occurrences per fingerprint. Findings arrive sorted by file/line/col,
 * so which occurrences count as new is deterministic across machines.
 */
function partitionUnresolved(unresolved, baseline) {
  const used = new Map();
  const fresh = [];
  for (const f of unresolved) {
    const key = fingerprint(f);
    const seen = used.get(key) ?? 0;
    used.set(key, seen + 1);
    if (seen >= (baseline[key] ?? 0)) fresh.push(f);
  }
  return fresh;
}

/**
 * Run the audit over arbitrary roots. Exported so selftest.mjs can point it at
 * fixtures: a guard that has never been shown to fail is theatre.
 * @returns {{files: number, findings: Array, oracle: any}}
 */
export function runAudit(roots = ROOTS, typesPath = TYPES) {
  const oracle = loadOracle(typesPath);
  const files = roots.flatMap((r) => walkFiles(r));
  const findings = [];
  for (const f of files) auditFile(oracle, f, findings);
  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
  return { files: files.length, findings, oracle };
}

// ── main ─────────────────────────────────────────────────────────────────────
function main() {
  const argv = process.argv.slice(2);
  const asJson = argv.includes("--json");
  const updateBaseline = argv.includes("--update-baseline");
  const strict = argv.includes("--strict"); // fail on every U_* too, baseline ignored

  const { files: fileCount, findings, oracle } = runAudit();
  const files = { length: fileCount };

  const errors = findings.filter((f) => isError(f.code));
  const unresolved = findings.filter((f) => !isError(f.code));

  if (updateBaseline) {
    const allowGrowth = argv.includes("--allow-growth");
    const counts = {};
    for (const f of unresolved) {
      const k = fingerprint(f);
      counts[k] = (counts[k] ?? 0) + 1;
    }
    const accepted = {};
    for (const k of Object.keys(counts).sort()) accepted[k] = counts[k];

    // Shrink-only by default, for the same reason the lint ratchet is: a
    // rewrite run on a branch that has just introduced an unresolvable write
    // pins it permanently, and nobody ever looks at that line again.
    const previous = fs.existsSync(BASELINE) ? loadBaselineRaw() : {};
    const grown = Object.keys(accepted).filter((k) => accepted[k] > (previous[k] ?? 0));
    if (grown.length && !allowGrowth) {
      console.error(
        `schema-audit: REFUSING to update the baseline -- ${grown.length} key(s) would GROW:\n` +
          grown.map((k) => `  ${previous[k] ?? 0} -> ${accepted[k]}   ${k}`).join("\n") +
          `\n\nAn unresolvable site is a place this audit is BLIND, and several of the ones already\n` +
          `in here are money paths. Make the call site resolvable (a literal table name, a literal\n` +
          `select string, an inline object literal for the write payload) instead of pinning it.\n` +
          `If pinning really is the decision, re-run with --allow-growth so it is on the record.`,
      );
      return 2;
    }
    fs.writeFileSync(
      BASELINE,
      JSON.stringify(
        {
          _comment:
            "Query sites the schema audit cannot check statically (dynamic table names, computed select strings, opaque write payloads). Each key is `file::CODE::detail` mapped to HOW MANY occurrences are accepted -- the count is load-bearing: without it a second unresolvable site in an already-listed file hid behind the first (measured 2026-08-26: 47 array entries covering 55 findings, so 8 were invisible). These are recorded, not forgiven: a NEW unresolved site fails CI. Shrink this file, never grow it. Regenerate with `npm run schema:baseline` (shrink-only; --allow-growth to pin new blindness, loudly).",
          accepted,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    const total = Object.values(accepted).reduce((a, b) => a + b, 0);
    console.log(
      `schema-audit: baseline updated -- ${Object.keys(accepted).length} key(s) covering ` +
        `${total} accepted unresolved site(s).`,
    );
    if (grown.length) {
      console.log(`schema-audit: --allow-growth PINNED ${grown.length} newly-blind key(s):\n` + grown.map((k) => `  ${k}`).join("\n"));
    }
  }

  const baseline = updateBaseline ? {} : loadBaseline();
  const newUnresolved = strict ? unresolved : partitionUnresolved(unresolved, baseline);

  if (asJson) {
    console.log(JSON.stringify({ files: files.length, errors, unresolved: newUnresolved }, null, 2));
  } else {
    const print = (list, heading) => {
      if (!list.length) return;
      console.log(`\n${heading}`);
      for (const f of list) console.log(`  ${f.file}:${f.line}:${f.col}  ${f.code}  ${f.message}`);
    };
    print(errors, `SCHEMA ERRORS (${errors.length}) -- these queries fail at runtime:`);
    print(
      newUnresolved,
      `UNCHECKED QUERIES (${newUnresolved.length}) -- not statically resolvable, so not validated:`,
    );
    console.log(
      `\nschema-audit: scanned ${files.length} files against ${oracle.tables.size} relations / ` +
        `${oracle.enums.size} enums.  errors=${errors.length}  new-unchecked=${newUnresolved.length}  ` +
        `baselined-unchecked=${unresolved.length - newUnresolved.length}`,
    );
    if (!errors.length && !newUnresolved.length) console.log("schema-audit: OK");
  }

  if (updateBaseline) return 0;
  return errors.length || newUnresolved.length ? 1 : 0;
}

// Only run as a CLI; selftest.mjs imports runAudit from here.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(url.fileURLToPath(import.meta.url))) {
  process.exit(main());
}
