/**
 * GUARD 5 -- a read or write against a SOFT-DELETED table that does not
 * constrain `deleted_at`.
 *
 * `public.jobs` is soft-deleted: "delete" writes a timestamp into `deleted_at`
 * and the row stays. Every query that does not say `.is("deleted_at", null)`
 * therefore sees trashed rows as if they were live, and TypeScript cannot help:
 * `.select("*")` on a soft-deleted table typechecks identically whether the
 * fence is there or not.
 *
 * MEASURED CONSEQUENCES, all of them already proven in this tree:
 *   * a deleted job is served as a stop on a technician's route and on the
 *     dispatcher board;
 *   * it can be clocked against, so a trashed job produces payroll;
 *   * it is written into the OFFLINE caches that MyRoutes and TechRouteDetail
 *     read back verbatim -- so deleting the job does not even remove it from a
 *     phone that has already synced;
 *   * an UPDATE with no fence rewrites a row the operator believes is gone.
 *
 * ── WHY THIS IS A RULE AND NOT A FOURTH ROUND OF PATCHES ────────────────────
 *
 * Three consecutive rounds of fixes each declared the trash fence complete and
 * each missed files. There are 89 `.from("<soft-deleted table>")` call sites
 * across src/ and supabase/functions/, spread over 30+ files, and a fence is
 * invisible by omission: nothing about a query that forgot it looks different
 * from one that never needed it. A checklist cannot converge on that. A guard
 * can, because it re-derives the answer from the source on every run.
 *
 * ── WHAT WAS LEARNED FROM eslint-rules/no-unchecked-supabase-error.js ───────
 *
 * That rule went through FIVE blind spots before it worked, and every one of
 * them came from the same wrong premise: identify the thing by NAME. It was
 * scoped to src/ and never ran on the money paths; it only knew the identifier
 * `supabase`; it could not see `const admin = createClient(...)`; it could not
 * see `const admin = caller.supabase`; and finally ONE KEYWORD -- `let` --
 * switched it off, because a builder whose filters are conditional is
 * idiomatically a `let`. It converged only when it stopped asking what the
 * receiver was called and started asking TypeScript what the value IS.
 *
 * This rule is built on that conclusion from line one:
 *
 *   1. IT FOLLOWS THE BUILDER, NOT THE RECEIVER'S NAME. The receiver of
 *      `.from("jobs")` is never matched against a name list. The rule anchors
 *      on the `.from(<literal>)` call, walks FORWARD through the whole chain,
 *      and -- when the chain is parked in a local -- through every reference to
 *      that local, including `let q = ...; if (x) q = q.not(...)` and aliasing
 *      into a second variable. See `collectBuilderCalls`. That is the exact
 *      shape of `fetchJobs` in src/pages/Jobs.tsx, which fences correctly and
 *      which a chain-local rule would report as a false positive on its first
 *      run.
 *
 *   2. THE TABLE LIST IS DERIVED, NEVER HARDCODED. It comes from
 *      src/integrations/supabase/types.ts -- parsed as a real TypeScript AST by
 *      the schema oracle this repo already ships (scripts/schema-audit/
 *      oracle.mjs) -- as "every public relation whose Row has a `deleted_at`
 *      column". Measured 2026-08-28, that is:
 *
 *          jobs            base table   the soft-delete this rule exists for
 *          visit_photos    base table
 *          location_photos view         over visit_photos, and it does expose
 *                                       `deleted_at`, so the fence works on it
 *
 *      and it agrees exactly with the deployed database (information_schema on
 *      project nehptsmfefgekpbjflqg, same date). The next table that gains a
 *      `deleted_at` is covered the day `types.ts` is regenerated -- nobody has
 *      to remember this file exists. If the oracle ever finds ZERO such
 *      relations the rule refuses to load rather than going quietly silent,
 *      because "found nothing" and "stopped looking" are the failure this whole
 *      exercise is about.
 *
 *   3. THE TYPE SERVICE IS THE PRIMARY TEST FOR "IS THIS A SUPABASE BUILDER".
 *      `db.from("jobs").select("*")` is the same AST whether `db` is a Supabase
 *      client or somebody's own query builder. Rather than enumerate names
 *      again, this rule asks TypeScript what `.from("jobs")` RETURNED: a type
 *      declared inside a @supabase package is a PostgREST builder however the
 *      receiver was spelled. Where TypeScript answers `any` (a cast, an
 *      unresolvable remote import) it falls back to the sibling rule's
 *      `clientOriginRuledOut` -- the same negative resolver, imported rather
 *      than reimplemented, so a sixth client spelling teaches BOTH guards at
 *      once instead of only the one somebody remembered to update.
 *
 *   4. WRITES ARE IN SCOPE. `.update(...)` on an unfenced chain rewrites a
 *      trashed row; `.upsert(...)` can resurrect one; `.delete()` hard-deletes
 *      live and trashed alike. `.insert(...)` is NOT in scope -- there is no
 *      existing row for it to touch.
 *
 * ── WHAT COUNTS AS FENCED ───────────────────────────────────────────────────
 *
 * Any constraint on `deleted_at` anywhere in the builder's life, in either
 * direction. Both of these are correct code and neither is reported:
 *
 *     .is("deleted_at", null)              the live fence
 *     .not("deleted_at", "is", null)       the TRASH VIEW, which must see them
 *
 * so are `.eq/.neq/.gt/.gte/.lt/.lte/.filter("deleted_at", ...)`,
 * `.match({ deleted_at: ... })`, and an `.or("deleted_at.is.null,...")` string.
 * `.select("id, deleted_at")` and `.order("deleted_at")` deliberately do NOT
 * count: reading or sorting by the column is not constraining it, and the trash
 * UI selects the column on purpose.
 *
 * A write whose PAYLOAD sets `deleted_at` -- `.update({ deleted_at: now })` to
 * trash, `.update({ deleted_at: null })` to restore -- is the soft-delete
 * mechanism itself and is never reported. That is why the restore path does not
 * need an opt-out comment: it is recognised structurally.
 *
 * ── THE OPT-OUT ─────────────────────────────────────────────────────────────
 *
 * A query that legitimately must see trashed rows and does not say so through a
 * `deleted_at` predicate -- an audit, a purge, a count of everything -- marks
 * itself with a comment carrying a REASON:
 *
 *     /* soft-delete-ok: retention purge deletes FROM the trash by design *\/
 *     const { error } = await supabase.from("jobs").delete().lt("deleted_at", cutoff);
 *
 * on the same line as the query, anywhere inside the statement, or on the line
 * immediately above it. A bare `soft-delete-ok` with no reason after the colon
 * is NOT accepted -- an unexplained exemption is how a fence quietly becomes
 * optional. The marker is deliberately its own word rather than a plain
 * `eslint-disable-next-line`, so that `grep -rn "soft-delete-ok" src/
 * supabase/functions/` lists every intentional trash read in the product in one
 * command. `eslint-disable` comments still work, because ESLint applies them
 * before any rule sees the node; they are just not the documented spelling.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { loadOracle } from "../scripts/schema-audit/oracle.mjs";
import { clientOriginRuledOut } from "./no-unchecked-supabase-error.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TYPES_PATH = path.join(HERE, "..", "src", "integrations", "supabase", "types.ts");

/** Type declarations from these paths are Supabase's own. */
const SUPABASE_TYPE_ORIGIN = /[\\/]@supabase[\\/]/;

/**
 * Every public relation whose Row carries `deleted_at`, DERIVED from the
 * generated types rather than listed here.
 *
 * The oracle parses types.ts as a TypeScript AST (not a regex), so a change in
 * the generator's output shape is a loud failure rather than an empty set. The
 * empty-set check below is the second half of that: this rule going silent
 * because it could not find its own table list would be indistinguishable from
 * a clean tree, which is precisely the failure mode being guarded against.
 *
 * @returns {Set<string>}
 */
function deriveSoftDeletedRelations() {
  if (!fs.existsSync(TYPES_PATH)) {
    throw new Error(
      `no-unfenced-soft-deleted-read: cannot find ${TYPES_PATH}. The soft-deleted table list is ` +
        `DERIVED from the generated Supabase types; without them this rule would silently protect nothing.`,
    );
  }
  const oracle = loadOracle(TYPES_PATH);
  const found = new Set();
  for (const [name, info] of oracle.tables) {
    if (info.row?.has("deleted_at")) found.add(name);
  }
  if (found.size === 0) {
    throw new Error(
      `no-unfenced-soft-deleted-read: the schema oracle found ${oracle.tables.size} relations and NOT ONE ` +
        `with a \`deleted_at\` column. public.jobs has had one since migration 20260325230623, so either ` +
        `types.ts is stale/empty or the oracle stopped parsing it. Refusing to load as a no-op guard.`,
    );
  }
  return found;
}

/** Parsed once per ESLint process; types.ts is 8.5k lines and does not change mid-run. */
let softDeletedCache = null;
function softDeletedRelations() {
  if (!softDeletedCache) softDeletedCache = deriveSoftDeletedRelations();
  return softDeletedCache;
}

/**
 * PostgREST verbs that can touch an EXISTING row, and are therefore capable of
 * reading or rewriting a trashed one.
 *
 * `insert` is absent on purpose: it creates a row and cannot hit a trashed one,
 * so requiring a fence there would be noise, and noise is what gets a guard
 * switched off.
 */
const TOUCHES_EXISTING_ROWS = new Set(["select", "update", "upsert", "delete"]);

/**
 * The verbs that decide what a chain IS. The FIRST one in chain order wins, and
 * that ordering is load-bearing.
 *
 * ── MEASURED FALSE POSITIVE, caught on the rule's first census ──────────────
 *
 * `supabase.from("jobs").insert({...}).select("id").single()` is PostgREST's
 * RETURNING clause -- it reads back the row just written, not existing rows.
 * Picking "the first call that touches existing rows" saw the `.select` and
 * reported both quote-to-job conversions (src/pages/QuoteCreate.tsx:804 and
 * src/pages/QuoteDetail.tsx:420) as unfenced reads of `jobs`. Neither can
 * possibly see a trashed row: the row did not exist a millisecond earlier.
 *
 * Two false positives on an insert path would have been the whole rule's
 * credibility, because the fix a reader would infer -- "add .is('deleted_at',
 * null) to an insert" -- does not even parse as a sensible thing to do.
 */
const CHAIN_VERB = new Set(["select", "insert", "update", "upsert", "delete"]);

/**
 * Filter methods whose FIRST argument is the column name. A fence is one of
 * these naming `deleted_at`.
 *
 * `order` and `select` are deliberately NOT here -- see the header. The trash
 * view legitimately selects and sorts by `deleted_at` while filtering on it
 * with `.not(...)`, and treating a select as a fence would silence every real
 * leak in a file that happens to select the column.
 */
const COLUMN_FIRST_FILTER = new Set([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "like",
  "likeAllOf",
  "likeAnyOf",
  "ilike",
  "ilikeAllOf",
  "ilikeAnyOf",
  "is",
  "in",
  "contains",
  "containedBy",
  "rangeGt",
  "rangeGte",
  "rangeLt",
  "rangeLte",
  "rangeAdjacent",
  "overlaps",
  "textSearch",
  "not",
  "filter",
]);

/** Writes whose PAYLOAD may itself be the soft-delete or the restore. */
const PAYLOAD_WRITE = new Set(["update", "upsert", "insert"]);

/** `/* soft-delete-ok: <reason> *\/` -- the reason after the colon is required. */
const OPT_OUT = /soft-delete-ok\s*:\s*\S/;

/** Peel casts and parens without walking into the chain. */
function stripWrappers(node) {
  let current = node;
  for (let hops = 0; hops < 32 && current; hops += 1) {
    if (
      current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TSInstantiationExpression" ||
      current.type === "ChainExpression"
    ) {
      current = current.expression;
    } else {
      return current;
    }
  }
  return current;
}

/** The string a node spells, if it spells one statically. */
function staticString(node) {
  const target = stripWrappers(node);
  if (!target) return null;
  if (target.type === "Literal" && typeof target.value === "string") return target.value;
  if (target.type === "TemplateLiteral" && target.expressions.length === 0 && target.quasis.length === 1) {
    return target.quasis[0].value.cooked ?? null;
  }
  return null;
}

/** Does this object literal have a `deleted_at` key? */
function objectMentionsDeletedAt(node) {
  const target = stripWrappers(node);
  if (!target || target.type !== "ObjectExpression") return false;
  return target.properties.some((prop) => {
    // A spread could carry `deleted_at` and we cannot see inside it. Treat that
    // as "mentions" -- for a payload write this means "this might be the
    // soft-delete itself", and staying quiet about an unprovable case is the
    // right direction for a rule whose false positives would get it disabled.
    if (prop.type !== "Property") return true;
    if (prop.computed) return true;
    const key = prop.key;
    const name = key?.type === "Identifier" ? key.name : key?.type === "Literal" ? String(key.value) : null;
    return name === "deleted_at";
  });
}

/**
 * Does one call in the builder chain CONSTRAIN `deleted_at`?
 *
 * Precise rather than textual on purpose. A textual "does any argument mention
 * deleted_at" test would count `.eq("id", row.deleted_at)` as a fence and
 * silence a real leak, and a silenced leak is the whole defect class here.
 */
function callConstrainsDeletedAt(name, args) {
  if (!args.length) return false;

  // `.match({ deleted_at: null })`
  if (name === "match") return objectMentionsDeletedAt(args[0]);

  // `.or("deleted_at.is.null,status.eq.x")` -- PostgREST's boolean string. The
  // column is embedded in it, so a substring test is the only option, and it is
  // safe here because the whole argument IS a filter expression.
  if (name === "or") {
    const text = staticString(args[0]);
    return typeof text === "string" && text.includes("deleted_at");
  }

  // A write whose payload sets `deleted_at` IS the soft-delete or the restore.
  if (PAYLOAD_WRITE.has(name)) return objectMentionsDeletedAt(args[0]);

  // Column-first filters, plus any method we do not recognise whose first
  // argument is literally the column -- so a PostgREST verb added upstream
  // still counts as a fence instead of silently not counting.
  if (COLUMN_FIRST_FILTER.has(name) || !TOUCHES_EXISTING_ROWS.has(name)) {
    if (name === "order" || name === "select") return false;
    return staticString(args[0]) === "deleted_at";
  }
  return false;
}

/**
 * Walk FORWARD from a node through the syntactic call chain hanging off it,
 * collecting every method call applied.
 *
 * `supabase.from("jobs").select("*").eq("id", x)` starting at the `.from(...)`
 * call yields [select, eq] and a tail of the outermost call. `q` in
 * `q = q.is("deleted_at", null)` yields [is].
 *
 * @returns {{ calls: Array<{name:string, args:Array}>, tail: object }}
 */
function walkChainForward(startNode) {
  const calls = [];
  let node = startNode;
  for (let hops = 0; hops < 128; hops += 1) {
    const parent = node.parent;
    if (!parent) break;
    if (
      parent.type === "TSAsExpression" ||
      parent.type === "TSSatisfiesExpression" ||
      parent.type === "TSTypeAssertion" ||
      parent.type === "TSNonNullExpression" ||
      parent.type === "TSInstantiationExpression" ||
      parent.type === "ChainExpression"
    ) {
      node = parent;
      continue;
    }
    if (parent.type === "MemberExpression" && parent.object === node && !parent.computed) {
      const grand = parent.parent;
      if (grand && grand.type === "CallExpression" && grand.callee === parent && parent.property.type === "Identifier") {
        calls.push({ name: parent.property.name, args: grand.arguments });
        node = grand;
        continue;
      }
      // A property read that is not a call (`.url`, or a `.then` handed around).
      node = parent;
      continue;
    }
    break;
  }
  return { calls, tail: node };
}

/**
 * Where a chain expression comes to rest, so the builder can be followed
 * through the local it is parked in.
 *
 * ── THE `let` LESSON, APPLIED UP FRONT ──────────────────────────────────────
 * The sibling rule's fourth blind spot was that `let` made a builder
 * unresolvable, and `let` is exactly how everybody writes a builder whose
 * filters are conditional. `fetchJobs` in src/pages/Jobs.tsx is that shape and
 * fences correctly:
 *
 *     let q = supabase.from("jobs").select("*")...;
 *     if (includeDeleted) q = q.not("deleted_at", "is", null);
 *     else                q = q.is("deleted_at", null);
 *
 * A rule that only read the initializer chain would report it -- a false
 * positive on the one file that already got this right, on day one.
 *
 * @returns {{ kind: "declarator"|"assign"|"none", id: object|null, node: object|null }}
 */
function restingPlace(tail) {
  const parent = tail?.parent;
  if (!parent) return { kind: "none", id: null, node: null };
  if (parent.type === "VariableDeclarator" && parent.init === tail && parent.id.type === "Identifier") {
    return { kind: "declarator", id: parent.id, node: parent };
  }
  if (parent.type === "AssignmentExpression" && parent.right === tail && parent.left.type === "Identifier") {
    return { kind: "assign", id: parent.left, node: parent };
  }
  return { kind: "none", id: null, node: null };
}

/**
 * Every method call applied to this builder over its whole life: the chain
 * itself, plus -- when it is parked in a local -- every chain hung off every
 * reference to that local, transitively through aliases.
 *
 * `escaped` is the honest caveat. The moment the builder is handed to a
 * function this rule cannot see into, the fence could be applied out there.
 * That is UNPROVABLE, and an unprovable case must be silent: a guard with
 * standing false positives is switched off within a week and then protects
 * nothing. Note that `paginateAll((from, to) => { let q = ...; return q; })` is
 * NOT this case -- the builder is BUILT inside the callback, so the whole chain
 * is visible right here.
 *
 * ── WHAT "CANNOT SEE INTO" HAD TO STOP MEANING ──────────────────────────────
 *
 * The first version of this treated ANY builder passed as a call argument as
 * escaped, and that silenced two of the leaks this rule was written for.
 * MEASURED on src/pages/Reports.tsx: the CSV export runs every table through a
 * LOCAL helper, `applyDate(q, col)`, which appends `.gte`/`.lte` and returns
 * the builder. Both the `jobs` export (:266) and the `location_photos` export
 * (:280) went through it, so the guard said nothing about the one file the
 * brief named as having zero mentions of `deleted_at` anywhere in it.
 *
 * "Passed to a function" is not the same as "invisible". When the callee
 * resolves to a function DECLARED IN THIS FILE, the builder is followed into
 * the matching parameter and its body is walked with exactly the same
 * machinery -- so a helper that DOES apply the fence silences the rule and one
 * that does not, does not. Only a callee that cannot be resolved (an import, a
 * method, a parameter) is still escape.
 *
 * @returns {{ calls: Array, escaped: boolean }}
 */
function collectBuilderCalls(startNode, sourceCode, scopeOf, seen = new Set(), depth = 0) {
  const { calls, tail } = walkChainForward(startNode);
  const out = [...calls];
  let escaped = false;
  if (depth >= 6) return { calls: out, escaped: true };

  // The chain ended as an argument to something. `await <chain>` and
  // `return <chain>` merely consume the result; a call might filter it further.
  const parent = tail?.parent;
  if (parent && parent.type === "CallExpression" && parent.arguments.includes(tail)) {
    const followed = followIntoCallee(parent, tail, sourceCode, scopeOf, seen, depth);
    if (!followed) return { calls: out, escaped: true };
    out.push(...followed.calls);
    if (followed.escaped) escaped = true;
  }

  const rest = restingPlace(tail);
  if (rest.kind === "none") return { calls: out, escaped };

  const variable = findVariable(scopeOf(rest.id), rest.id);
  if (!variable) return { calls: out, escaped: true };
  if (seen.has(variable)) return { calls: out, escaped };
  seen.add(variable);

  for (const ref of variable.references) {
    const identifier = ref.identifier;
    if (identifier === rest.id) continue;
    // A pure write (`q = <something else>`) starts a different builder; if that
    // something else is another `.from(<soft-deleted>)` it is its own call site
    // and gets its own report.
    if (ref.isWrite() && !ref.isRead()) continue;
    const nested = collectBuilderCalls(identifier, sourceCode, scopeOf, seen, depth + 1);
    out.push(...nested.calls);
    if (nested.escaped) escaped = true;
  }
  return { calls: out, escaped };
}

/**
 * The builder was passed as argument `i` of `callee(...)`. Resolve the callee to
 * a function declared in this file and keep walking inside it, from parameter
 * `i` -- and from the call's own result, which is where a helper like
 * `applyDate` puts the builder back.
 *
 * @returns {{calls: Array, escaped: boolean} | null} null when the callee cannot
 *   be resolved, i.e. the builder really has left this rule's sight.
 */
function followIntoCallee(call, argument, sourceCode, scopeOf, seen, depth) {
  const callee = stripWrappers(call.callee);
  if (!callee || callee.type !== "Identifier") return null;
  const variable = findVariable(scopeOf(callee), callee);
  const def = variable?.defs.length === 1 ? variable.defs[0] : null;
  if (!def) return null;

  let fn = null;
  if (def.type === "FunctionName") fn = def.node;
  else if (def.type === "Variable") {
    const init = stripWrappers(def.node.init);
    if (init && (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression")) fn = init;
  }
  if (!fn) return null;
  if (seen.has(fn)) return { calls: [], escaped: false };
  seen.add(fn);

  const index = call.arguments.indexOf(argument);
  const param = fn.params[index];
  // A rest/destructured parameter, or more arguments than parameters: the
  // builder is in there somewhere but not somewhere this can point at.
  if (!param || param.type !== "Identifier") return null;

  const out = [];
  let escaped = false;
  const paramVariable = findVariable(scopeOf(param), param);
  if (!paramVariable) return null;
  for (const ref of paramVariable.references) {
    if (ref.identifier === param) continue;
    if (ref.isWrite() && !ref.isRead()) continue;
    const nested = collectBuilderCalls(ref.identifier, sourceCode, scopeOf, seen, depth + 1);
    out.push(...nested.calls);
    if (nested.escaped) escaped = true;
  }
  // …and out the other side: `const q2 = applyDate(q, "created_at")`.
  const after = collectBuilderCalls(call, sourceCode, scopeOf, seen, depth + 1);
  out.push(...after.calls);
  if (after.escaped) escaped = true;
  return { calls: out, escaped };
}

/** The eslint-scope Variable an identifier resolves to, or null. */
function findVariable(scope, identifier) {
  let current = scope;
  while (current) {
    const variable = current.variables.find((v) => v.name === identifier.name);
    if (variable) return variable;
    current = current.upper;
  }
  return null;
}

/**
 * Is this `.from(...)` call a real PostgREST builder?
 *
 * TYPE FIRST -- the conclusion the sibling rule reached only after four failed
 * enumerations. What `.from("jobs")` RETURNS is a `PostgrestQueryBuilder`
 * declared inside @supabase, whatever the receiver was called, wherever it came
 * from, and whether it sat in a `const`, a `let`, a parameter or a property.
 *
 *   "supabase"       the returned type is declared in a @supabase package.
 *                    Definitive; nothing syntactic can override it.
 *   "not-a-builder"  the returned type has no `select` AND no `update`, so this
 *                    is somebody else's `.from()`. Silence, overriding the
 *                    syntactic test -- this is what keeps a home-grown query
 *                    builder from becoming a standing false positive.
 *   "unknown"        no type service, `any`, or an unresolvable import. Fall
 *                    back to the sibling rule's negative resolver.
 */
function builderTypeVerdict(typed, fromCall) {
  if (!typed) return "unknown";
  const tsNode = typed.services.esTreeNodeToTSNodeMap.get(fromCall);
  if (!tsNode) return "unknown";
  let type;
  try {
    type = typed.checker.getTypeAtLocation(tsNode);
  } catch {
    return "unknown";
  }
  if (!type) return "unknown";
  const parts = typeof type.isUnion === "function" && type.isUnion() ? type.types : [type];
  let sawObject = false;
  for (const part of parts) {
    if (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Never | ts.TypeFlags.Void)) continue;
    if (part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return "unknown";
    sawObject = true;
    if (declaredInSupabasePackage(part)) return "supabase";
    if (!part.getProperty?.("select") && !part.getProperty?.("update")) return "not-a-builder";
  }
  return sawObject ? "builder-shaped" : "unknown";
}

/** Does this type come out of a @supabase package? */
function declaredInSupabasePackage(type) {
  const declarations = [];
  const push = (symbol) => {
    for (const decl of symbol?.declarations ?? []) declarations.push(decl);
  };
  push(type.aliasSymbol);
  push(type.getSymbol?.());
  push(type.getProperty?.("select"));
  push(type.getProperty?.("update"));
  for (const decl of declarations) {
    const file = decl?.getSourceFile?.()?.fileName;
    if (typeof file === "string" && SUPABASE_TYPE_ORIGIN.test(file)) return true;
  }
  return false;
}

/** typescript-eslint's parser services, or null when no type service is on. */
function typeServicesOf(context) {
  const sourceCode = context.sourceCode ?? context.getSourceCode?.();
  const services = sourceCode?.parserServices ?? context.parserServices;
  if (!services?.program || !services.esTreeNodeToTSNodeMap) return null;
  let checker;
  try {
    checker = services.program.getTypeChecker();
  } catch {
    return null;
  }
  return checker ? { services, checker } : null;
}

/** The statement a node sits inside, for locating the opt-out comment. */
function enclosingStatement(node) {
  let current = node;
  for (let hops = 0; hops < 64 && current; hops += 1) {
    if (current.type.endsWith("Statement") || current.type.endsWith("Declaration")) return current;
    current = current.parent;
  }
  return node;
}

/**
 * `/* soft-delete-ok: <reason> *\/` on the query's own line, anywhere inside the
 * enclosing statement, or on the line immediately above it.
 */
function hasOptOut(sourceCode, node) {
  const statement = enclosingStatement(node);
  const first = Math.min(statement.loc.start.line, node.loc.start.line) - 1;
  const last = Math.max(statement.loc.end.line, node.loc.end.line);
  return sourceCode
    .getAllComments()
    .some((comment) => comment.loc.start.line >= first && comment.loc.start.line <= last && OPT_OUT.test(comment.value));
}

/**
 * What this builder DOES, and whether that can touch a row that already exists.
 * The single definition, shared with the self-test's census so the two cannot
 * drift into measuring different things.
 *
 * @returns {{ name: string, touchesExistingRows: boolean } | null}
 */
function chainVerb(calls) {
  const verb = calls.find((c) => CHAIN_VERB.has(c.name));
  return verb ? { name: verb.name, touchesExistingRows: TOUCHES_EXISTING_ROWS.has(verb.name) } : null;
}

export {
  builderTypeVerdict,
  callConstrainsDeletedAt,
  chainVerb,
  collectBuilderCalls,
  softDeletedRelations,
  typeServicesOf,
  walkChainForward,
};

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a `deleted_at` constraint on any query against a soft-deleted table, so trashed rows cannot be served, clocked against, cached offline, or rewritten.",
    },
    schema: [],
    messages: {
      unfenced:
        "This `{{verb}}` on `{{table}}` does not constrain `deleted_at`, and `{{table}}` is SOFT-DELETED: rows the operator has trashed are still there and this query will treat them as live. Add `.is(\"deleted_at\", null)` (or `.not(\"deleted_at\", \"is\", null)` if this is the trash view). If it genuinely must see trashed rows -- an audit, a purge, a restore -- say so with a `/* soft-delete-ok: <reason> */` comment on this statement.",
    },
  },

  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const typed = typeServicesOf(context);
    const relations = softDeletedRelations();
    const scopeOf = (node) => (sourceCode.getScope ? sourceCode.getScope(node) : context.getScope());

    /**
     * Deferred to Program:exit. `node.parent` is only populated for nodes ESLint
     * has already entered, and this rule walks FORWARD -- every call it needs to
     * see is further down the tree than the `.from()` it anchors on. Reading
     * parents during the visit would see `undefined` and the rule would report
     * every fenced query in the repo on its first run.
     */
    const pending = [];

    return {
      CallExpression(node) {
        const callee = stripWrappers(node.callee);
        if (!callee || callee.type !== "MemberExpression" || callee.computed) return;
        if (callee.property.type !== "Identifier" || callee.property.name !== "from") return;
        const table = node.arguments.length ? staticString(node.arguments[0]) : null;
        if (!table || !relations.has(table)) return;
        // `.storage.from("bucket")` is a bucket, not a relation. A bucket named
        // after a soft-deleted table would otherwise be reported forever.
        const receiver = stripWrappers(callee.object);
        if (
          receiver &&
          receiver.type === "MemberExpression" &&
          !receiver.computed &&
          receiver.property.type === "Identifier" &&
          receiver.property.name === "storage"
        ) {
          return;
        }
        pending.push({ node, table, receiver });
      },

      "Program:exit"() {
        for (const { node, table, receiver } of pending) {
          const verdict = builderTypeVerdict(typed, node);
          if (verdict === "not-a-builder") continue;
          if (verdict !== "supabase" && clientOriginRuledOut(receiver, scopeOf(node))) continue;

          const { calls, escaped } = collectBuilderCalls(node, sourceCode, scopeOf);
          if (escaped) continue; // the builder left this file's sight -- unprovable

          const verb = chainVerb(calls);
          if (!verb || !verb.touchesExistingRows) continue;
          if (calls.some((c) => callConstrainsDeletedAt(c.name, c.args))) continue;
          if (hasOptOut(sourceCode, node)) continue;

          context.report({ node, messageId: "unfenced", data: { table, verb: verb.name } });
        }
      },
    };
  },
};
