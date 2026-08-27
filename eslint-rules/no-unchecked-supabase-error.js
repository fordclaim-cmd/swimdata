/**
 * Destructuring a Supabase result without binding `error` is the single most
 * expensive bug shape in this codebase, and it is invisible to `tsc`: PostgREST
 * select strings are opaque strings to TypeScript, so a query naming a column
 * that does not exist typechecks cleanly and 400s only at runtime.
 *
 * When that happens and nobody bound `error`, `data` comes back `null`. The
 * usual `?? []` turns it into an empty array, and an empty array is
 * indistinguishable from "this tenant genuinely has no rows". Every measured
 * incident here has been the same three steps:
 *
 *     query fails -> error discarded -> empty set is SUBTRACTED FROM or
 *     DELETED BASED ON
 *
 * e.g. InvoiceCreate read invoice links with the wrong column and its save path
 * deletes every link row when the array is empty; archive-customer skipped its
 * entire mandatory cascade because a 400 on a >700-id `.in()` was discarded.
 *
 * The rule fires on `const { ... } = await supabase...` (and the `.then()`
 * form) whenever `error` is not among the destructured keys. A rest element
 * (`...rest`) or an `error:` alias counts as bound.
 *
 * ── 2026-08-26: THE RULE DID NOT SEE HOW THE DASHBOARDS READ ────────────────
 *
 * An AST pass measured 8 sites where 39 Supabase results were destructured with
 * no `error` bound and ZERO coverage from this rule, because they batch their
 * reads through Promise.all and the rule only understood the single-await form:
 *
 *     const [{ data: a }, { count: b }] = await Promise.all([
 *       supabase.from("invoices").select("..."),
 *       supabase.from("customers").select("*", { count: "exact" }),
 *     ]);
 *
 * HomeDashboard.tsx:53 alone was 16 of 16 results unchecked; Index.tsx:293 was
 * 11 of 11. `npx eslint src/pages/HomeDashboard.tsx` reported 0 ERRORS on it.
 * Every number the operator's home screen shows came from queries whose failure
 * mode is a silent zero -- a dashboard reading $0 outstanding because a select
 * string named a column that no longer exists looks exactly like a dashboard
 * reading $0 outstanding because everything is paid.
 *
 * So the rule now also walks `await Promise.all([...])` / `Promise.allSettled`
 * and pairs each ARRAY PATTERN element with the promise at the same index,
 * checking only the elements whose promise is a Supabase chain.
 *
 * FALSE POSITIVES ARE THE FAILURE MODE HERE. A guard with standing false
 * positives is disabled within a week and then protects nothing, so every
 * extension below bails out rather than guesses:
 *   * the argument must be an ARRAY LITERAL -- `Promise.all(updates)` and
 *     `Promise.all(xs.map(...))` cannot be mapped positionally, so they are
 *     skipped entirely;
 *   * a SpreadElement anywhere in that literal breaks the index correspondence,
 *     so the whole site is skipped (this is what LocationDetail.tsx:514 does,
 *     and it checks `defs.find((d) => d.error)` anyway);
 *   * an element whose promise is not a Supabase chain is skipped, which is why
 *     RouteDashboard.tsx:875 -- `Promise.allSettled([raceTimeout(...), ...])` --
 *     is not flagged, and why the `paginateAll(...)` element in
 *     reports/CustomerReportsTab.tsx:206 is not flagged while the two supabase
 *     elements beside it are;
 *   * for `Promise.allSettled` only the `{ value: { ... } }` shape is checked.
 *     A settled wrapper is `{status, value}`, so requiring `error` on the
 *     OUTER pattern would be wrong, and the narrowing shapes people use on
 *     `status` are too varied to judge;
 *   * for `const results = await Promise.all([...])` (whole array in one
 *     binding) the rule reports only when EVERY use of that binding is a plain
 *     `results[i]` index access and `.error` is never read off one. Anything
 *     else -- passing it somewhere, `.map`, `.find`, a spread -- is unprovable
 *     from here and is left alone.
 *
 * ── 2026-08-26 (III): STOP ENUMERATING HOW A CLIENT IS SPELLED ──────────────
 *
 * This is the THIRD time this guard reported a clean tree because it could not
 * SEE. First it was scoped to src/ and never executed on the money paths. Then
 * it missed `const admin = createClient(...)`. Then -- measured with a census
 * over every .ts/.tsx file in scope -- it missed TEN edge functions that take
 * their client off the shared tenant helper:
 *
 *     const caller = await requireTenant(req);
 *     const admin  = caller.supabase;          // <- a MemberExpression
 *
 * `resolveConstInit` resolved `admin` to a MemberExpression, `chainBuildsClient`
 * rejected it, the name list did not contain "admin", and the rule went silent
 * on 17 real unchecked destructures in 6 DEPLOYED functions.
 *
 * The census also found two more spellings that were equally invisible and only
 * happened to be error-checked already: `lock.supabase` in apply-route-changes
 * (a client parked on a `let` object) and `supabaseWritableViews` in src (the
 * shared client re-exported through a cast from another module). Four of the
 * ten distinct client spellings in this tree were outside the enumeration. The
 * enumeration was never going to converge.
 *
 * SO THE PRIMARY TEST IS NOW THE SHAPE OF THE QUERY, NOT THE NAME OF THE
 * CLIENT. What actually identifies a Supabase result is that a PostgREST chain
 * was awaited and destructured:
 *
 *     <anything>.from(...).select|insert|update|upsert|delete(...)
 *     <anything>.rpc("<literal>", ...)
 *     <anything>.storage.from(...)....
 *     <anything>.auth....
 *     <anything>.functions.invoke(...)
 *
 * and the destructuring pattern binds a PostgREST RESULT KEY (`data`, `count`,
 * `error`, `status`, `statusText`). That test does not care what the client is
 * called, where it came from, or whether this rule can resolve it -- which is
 * exactly the property the two previous fixes lacked.
 *
 * WHAT THE SHAPE TEST CANNOT DO WITHOUT TYPE INFORMATION is prove the receiver
 * really is a Supabase client. `db.from("x").select()` is the same AST whether
 * `db` is a Supabase client or a query builder somebody wrote. So the shape
 * test is paired with a NEGATIVE resolver -- `clientOriginRuledOut` -- which
 * silences the rule only when it can SEE that the receiver is not a client:
 * an object/array literal, a function, a `new`, or a `createClient` imported
 * from a package that is not supabase-js. Anything it cannot see (a parameter,
 * an import, a property off another object) is left to the shape test.
 *
 * THAT LEAVES ONE HONEST HOLE, AND IT IS DELIBERATE: a client produced by an
 * unrecognised factory call -- `const admin = getServiceClient()` -- is ruled
 * out, because accepting every unknown call would flag any home-grown query
 * builder in the tree and a rule that flags non-Supabase code gets disabled.
 * That hole is not left to be found by a fourth adversarial pass. The self-test
 * (`no-unchecked-supabase-error.test.mjs`) runs the SHAPE test over every file
 * in the rule's real scope and FAILS if any site the shape test recognises is
 * one this resolver silenced. A new client spelling therefore announces itself
 * as a red `npm run verify`, naming the file, the line and the spelling.
 *
 * The old name / `createClient` enumeration is KEPT below, but it is now purely
 * additive: it can only make the rule see more, never less. It still earns its
 * place for chains too weak for the shape test to classify.
 *
 * ── 2026-08-26 (IV): STOP IDENTIFYING THE CLIENT. IDENTIFY THE RESULT. ───────
 *
 * The fourth hole was not a new spelling of a client. It was a KEYWORD.
 * `resolveConstInit` required `def.parent?.kind === "const"`, so a builder
 * parked in a `let` was unresolvable. MEASURED through the real config:
 *
 *     const q = supabase.from("pools").select("id"); const { data } = await q;  // FLAGS
 *     let   q = supabase.from("pools").select("id"); const { data } = await q;  // SILENT
 *
 * — with the canonical `supabase` client name, on which every other test in this
 * file passes. `let` is the idiomatic spelling the moment a filter is
 * conditional (`if (companyId) q = q.eq(...)`), which is why BOTH live instances
 * used it: reset-tech-passwords/index.ts:82-87 (a failed read leaves the
 * `elevated` set empty and a bulk technician password reset stops excluding
 * admin/manager/hr/office/reporter accounts) and src/lib/equipment-scan.ts:225
 * (a failed read makes every scanned item miss its match and be CREATED instead
 * of UPDATED — duplicate equipment rows against the same pool).
 *
 * That is four blind spots from one wrong premise. Asking "is this receiver a
 * Supabase client?" by walking identifiers loses, because there are unlimited
 * ways to spell a receiver and enumeration never converges.
 *
 * SO THE PRIMARY TEST IS NOW THE TYPE OF THE RESULT. Every PostgREST call
 * resolves to PostgrestResponse / PostgrestSingleResponse /
 * PostgrestMaybeSingleResponse — a union of `{ data, error }` — and the auth,
 * storage and functions clients resolve to their own `{ data, error }` unions.
 * TypeScript already knows that type at every one of these sites;
 * typescript-eslint exposes it through `parserServices`. A type-aware test
 * cannot be defeated by a new spelling because it never asks what the receiver
 * was called, and it answers the standing FALSE POSITIVES for free: knex, a
 * hand-rolled object literal and a class with a static `from` do not have that
 * type. See `typeVerdict` below for the four possible answers and what each one
 * decides.
 *
 * WHAT TYPE INFORMATION CANNOT DO, AND WHY THE SYNTACTIC RULE IS STILL HERE:
 * an edge function that casts (`(supabase as any).rpc(...)` — Leads.tsx:820) or
 * a receiver TypeScript resolves to `any` produces NO type to test. Those sites
 * fall back to the syntactic tests below, which therefore cannot be deleted.
 * The verdict/fallback split is deliberate and is stated in one place, in
 * `isUncheckedSupabaseResult`.
 *
 * The `let` hole is ALSO closed syntactically (`resolveDeclaredInit`), so the
 * fallback path no longer depends on a keyword either.
 */

// Only ever used to read TypeFlags and to walk symbol declarations. The rule
// still loads and runs with no type service configured — every type test then
// answers "unknown" and the syntactic path below decides, exactly as before.
import ts from "typescript";

/**
 * Identifier names we treat as a Supabase client at the root of a chain.
 *
 * This is a FALLBACK, not the primary test -- see analyzePostgrestChain.
 * It still earns its place for a client this rule cannot see constructed:
 * `async function sync(supabase: SupabaseClient) { ... }` has no initializer to
 * resolve, so the name is all there is. Keep it SHORT. Every name added here is
 * a name that flags any variable that happens to be called that, and a guard
 * with standing false positives is switched off inside a week.
 */
const CLIENT_NAME = /^(supabase|supabaseAdmin|supabaseClient|sb)$/;

/**
 * Module specifiers whose `createClient` builds a Supabase client. Every edge
 * function in this repo imports it from one of
 *   npm:@supabase/supabase-js@2 | @2.57.2
 *   https://esm.sh/@supabase/supabase-js@2 | @2.45.0 | @2.98.0
 * so matching the package name covers all of them without pinning a version.
 */
const SUPABASE_MODULE = /@supabase\/supabase-js/;

/**
 * Module specifiers that could plausibly hand out a ready-made Supabase client,
 * as opposed to a query builder from some other library.
 *
 * MEASURED over every `import { … } from "…"` in src/** and
 * supabase/functions/** on 2026-08-26: the only specifiers that actually export
 * a client are `@supabase/supabase-js` (154 uses via `@/integrations/supabase/
 * client`, plus its `npm:` and `https://esm.sh/` forms) and
 * `@/integrations/supabase/writable-views`. All of them contain "supabase";
 * a bare `./client` is included because that is what the barrel would be called
 * if one were added next to it.
 *
 * Used ONLY negatively: an import from a specifier that does not match is ruled
 * out. That is what stops `import { knex } from "npm:knex@3"` being reported,
 * and it is the same test `isCreateClientCall` already applied to a
 * `createClient` import — applying it to one and not the other was an asymmetry
 * with nothing behind it.
 */
const CLIENT_MODULE = /supabase|(^|\/)client(\.[cm]?[jt]sx?)?$/i;

/** Type declarations from these paths are Supabase's own response types. */
const SUPABASE_TYPE_ORIGIN = /[\\/]@supabase[\\/]/;

/**
 * The PostgREST verbs that turn a `.from(...)` table handle into a request.
 * A `.from()` with none of these is not a query -- `Array.from(xs)` has no
 * `.select`, and neither does any of the date helpers in this tree.
 */
const POSTGREST_VERB = new Set(["select", "insert", "update", "upsert", "delete"]);

/**
 * The keys a PostgREST response actually has. Requiring the destructuring
 * pattern to bind one of these is the second half of the shape test: it is what
 * separates "consuming a query result" from any other object that happens to be
 * awaited off a chain, and it costs nothing -- a pattern that binds none of
 * these is not reading the result anyway.
 */
const RESULT_KEY = new Set(["data", "error", "count", "status", "statusText"]);

/**
 * Walk a call/member chain back to whatever it hangs off. `supabase.from("x")
 * .select("y").eq(...)` yields the `supabase` identifier.
 */
function unwindChain(node) {
  let current = node;
  // Bail out on pathological nesting rather than looping forever.
  for (let hops = 0; hops < 64; hops += 1) {
    if (current.type === "CallExpression") {
      current = current.callee;
    } else if (current.type === "MemberExpression") {
      current = current.object;
    } else if (
      current.type === "TSNonNullExpression" ||
      current.type === "ChainExpression" ||
      // `(supabase as any).rpc(...)` is the single most common way this codebase
      // reaches an RPC the generated types do not know about -- Leads.tsx:820 is
      // exactly that, inside a Promise.all. Without these the cast hid the
      // client from the rule completely.
      current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSInstantiationExpression"
    ) {
      current = current.expression;
    } else {
      return current;
    }
  }
  return current;
}

/** Peel casts/parens off an expression without walking into a chain. */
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

/**
 * Find the single declaration of an identifier, whatever kind it is.
 * @returns the eslint-scope `Variable`, or null when it is not resolvable here.
 */
function singleDefOf(scope, identifier) {
  let currentScope = scope;
  while (currentScope) {
    const variable = currentScope.variables.find((v) => v.name === identifier.name);
    if (variable) return variable.defs.length === 1 ? variable : null;
    currentScope = currentScope.upper;
  }
  return null;
}

/**
 * Follow an identifier back to the `x = <expr>` that produced it, so a builder
 * parked in a local (`const q = supabase.from(...); await q`) is recognised.
 *
 * ── 2026-08-26 (IV): `let` IS NOT A DIFFERENT LANGUAGE ──────────────────────
 *
 * This required `def.parent?.kind === "const"` and returned null for everything
 * else, so ONE KEYWORD switched the guard off. MEASURED through the real config:
 * `const q = supabase.from("pools").select("id"); const { data } = await q;`
 * flagged, and the identical code spelled `let q = ...` was silent. `let` is how
 * everybody writes a builder whose filters are conditional, which is exactly why
 * both live instances of the defect used it.
 *
 * `let`/`var` are now accepted. The honest caveat is that a `let` can be
 * REASSIGNED after its initializer, so the initializer is evidence about the
 * value, not proof of it. That cuts both ways and both ways are what we want:
 * it lets the rule SEE a Supabase builder parked in a `let`, and it lets
 * `clientOriginRuledOut` rule out a `let` holding an object literal. Neither
 * direction can be worse than the previous behaviour, which was to give up.
 */
function resolveDeclaredInit(scope, identifier) {
  const variable = singleDefOf(scope, identifier);
  if (!variable) return null;
  const def = variable.defs[0];
  if (def.type !== "Variable") return null;
  return def.node.init ?? null;
}

/**
 * The module specifier an identifier was imported from, or null if it is not an
 * import binding (a parameter, a local, a global).
 */
function importSourceOf(scope, identifier) {
  let currentScope = scope;
  while (currentScope) {
    const variable = currentScope.variables.find((v) => v.name === identifier.name);
    if (variable) {
      const def = variable.defs.find((d) => d.type === "ImportBinding");
      const source = def?.parent?.source;
      return typeof source?.value === "string" ? source.value : null;
    }
    currentScope = currentScope.upper;
  }
  return null;
}

/**
 * ── 2026-08-26: THE GUARD DID NOT RUN WHERE THE MONEY IS ────────────────────
 *
 * CLIENT_NAME was the ONLY way in. Every edge function builds its client under
 * a different name -- `const admin = createClient(...)`, `anon`, `userClient`,
 * `db` -- so unwindChain reached `admin`, resolveConstInit resolved it to a
 * `createClient(...)` call whose root identifier is `createClient`, which is not
 * in the name list, and the rule went SILENT. Measured with a three-case fixture
 * under supabase/functions on 2026-08-26: FLAGGED LINES = NONE, on code that had
 * an unchecked destructure on every one of them.
 *
 * Recognising the CALL is the durable fix, because it does not care what anybody
 * names the result. `const admin = createClient(url, key)` is a Supabase client
 * whether it is called `admin`, `db`, or `x`.
 *
 * THE FALSE POSITIVE THIS HAS TO AVOID is a variable called `admin` (or `db`)
 * that is not a Supabase client at all. Keying on the call rather than the name
 * disposes of that by construction: `const admin = { id, role }` has no
 * createClient call in it and is never considered.
 *
 * The remaining risk is a DIFFERENT `createClient` -- redis, and several others,
 * export one too. So when the callee traces back to an import, the module
 * specifier must be supabase-js. An import from anywhere else is rejected
 * outright; a callee that resolves to no import at all (a parameter, a local
 * factory, a namespace member) is accepted on the name, which is the only way to
 * stay useful without type information.
 */
function isCreateClientCall(node, scope) {
  const call = stripWrappers(node);
  if (!call || call.type !== "CallExpression") return false;
  const callee = stripWrappers(call.callee);
  if (!callee) return false;

  // `createClient(...)` or `supabaseJs.createClient(...)`.
  let named = null;
  /** The identifier to trace back to an import: the callee, or the namespace. */
  let traceable = null;
  if (callee.type === "Identifier") {
    named = callee.name;
    traceable = callee;
  } else if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
    named = callee.property.name;
    traceable = callee.object.type === "Identifier" ? callee.object : null;
  }
  if (named !== "createClient") return false;

  const source = traceable && scope ? importSourceOf(scope, traceable) : null;
  // Resolved to an import from something that is not supabase-js -> not ours.
  // Resolved to nothing -> accept on the name (see the header above).
  if (source !== null && !SUPABASE_MODULE.test(source)) return false;
  return true;
}

/**
 * `createClient(url, key).from("x").select("*")` -- built and used in one
 * expression, so there is no local const for resolveConstInit to follow. Walk
 * the chain and test every call along it.
 */
function chainBuildsClient(node, scope) {
  let current = stripWrappers(node);
  for (let hops = 0; hops < 64 && current; hops += 1) {
    if (current.type === "CallExpression") {
      if (isCreateClientCall(current, scope)) return true;
      current = stripWrappers(current.callee);
    } else if (current.type === "MemberExpression") {
      current = stripWrappers(current.object);
    } else {
      return false;
    }
  }
  return false;
}

/**
 * THE PRIMARY TEST. Structural, name-free: is this expression a PostgREST /
 * Supabase call chain?
 *
 * Walks the chain from the outside in, notes the entry points it recognises,
 * and remembers the receiver of the INNERMOST one -- that receiver is the thing
 * playing the part of a Supabase client, whatever it is spelled.
 *
 * @returns {{ kind: string, clientNode: object|null } | null}
 */
function analyzePostgrestChain(node) {
  let current = stripWrappers(node);
  let sawFrom = false;
  let sawVerb = false;
  let sawRpc = false;
  let sawStorage = false;
  let sawAuth = false;
  let sawFunctions = false;
  let sawInvoke = false;
  /** Receiver of the innermost recognised entry point. */
  let clientNode = null;

  for (let hops = 0; hops < 64 && current; hops += 1) {
    if (current.type === "CallExpression") {
      const callee = stripWrappers(current.callee);
      if (callee && callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
        const name = callee.property.name;
        if (POSTGREST_VERB.has(name)) sawVerb = true;
        if (name === "invoke") sawInvoke = true;
        if (name === "from") {
          sawFrom = true;
          clientNode = stripWrappers(callee.object);
        } else if (name === "rpc") {
          // A literal RPC name. `x.rpc(someVariable)` is not distinctive enough
          // to key on, and this repo never writes one.
          const first = current.arguments.length ? stripWrappers(current.arguments[0]) : null;
          if (first && first.type === "Literal" && typeof first.value === "string") {
            sawRpc = true;
            clientNode = stripWrappers(callee.object);
          }
        }
      }
      current = callee;
    } else if (current.type === "MemberExpression") {
      if (!current.computed && current.property.type === "Identifier") {
        const name = current.property.name;
        if (name === "storage" || name === "auth" || name === "functions") {
          if (name === "storage") sawStorage = true;
          if (name === "auth") sawAuth = true;
          if (name === "functions") sawFunctions = true;
          clientNode = stripWrappers(current.object);
        }
      }
      current = stripWrappers(current.object);
    } else {
      break;
    }
  }

  // `.from(...)` reached through `.storage` is a bucket, not a table, so the
  // storage test is checked before the table test would misclassify it.
  if (sawStorage && sawFrom) return { kind: "storage", clientNode };
  if (sawFrom && sawVerb) return { kind: "table", clientNode };
  if (sawRpc) return { kind: "rpc", clientNode };
  if (sawAuth) return { kind: "auth", clientNode };
  if (sawFunctions && sawInvoke) return { kind: "functions", clientNode };
  return null;
}

/**
 * THE NEGATIVE RESOLVER. Returns true only when the receiver of a PostgREST
 * chain can be SEEN to be something that is not a Supabase client.
 *
 * Everything it cannot see -- a parameter, an import binding, a `let`, a
 * property off another object (`caller.supabase`, `lock.supabase`) -- returns
 * false, i.e. "unprovable", and the shape test is allowed to stand. That is the
 * whole point of the 2026-08-26 (III) rewrite: not seeing something must no
 * longer mean staying quiet about it.
 *
 * The one case where "cannot see" still means "stay quiet" is an unrecognised
 * FACTORY CALL. `const q = buildQueryBuilder()` and `const admin =
 * getServiceClient()` are the same AST, and flagging the first is how this rule
 * gets switched off. The self-test's census closes that gap from the outside by
 * failing whenever a shape-recognised site is silenced here.
 */
function clientOriginRuledOut(node, scope, depth = 0) {
  const target = stripWrappers(node);
  if (!target || depth >= 4 || !scope) return false;

  // ── 2026-08-26 (IV): a receiver read off an object we can SEE ──────────────
  // `const config = { supabase: { from: () => ... } }; await config.supabase
  // .from("x").select()` was reported, because the resolver stopped at the
  // MemberExpression and called it unprovable — while the object literal it
  // provably came from was two lines up. Walk into it. Only a NON-computed
  // property off a resolvable object literal is followed; `obj[k]` is still
  // unprovable and still left to the shape test.
  if (target.type === "MemberExpression" && !target.computed && target.property.type === "Identifier") {
    const owner = stripWrappers(target.object);
    if (!owner || owner.type !== "Identifier") return false;
    const ownerInit = stripWrappers(resolveDeclaredInit(scope, owner));
    if (!ownerInit || ownerInit.type !== "ObjectExpression") return false; // unprovable
    const wanted = target.property.name;
    for (const prop of ownerInit.properties) {
      if (prop.type !== "Property" || prop.computed) continue;
      const key = prop.key;
      const name = key?.type === "Identifier" ? key.name : key?.type === "Literal" ? String(key.value) : null;
      if (name !== wanted) continue;
      // Found the exact value that receiver holds. Judge it directly.
      return valueRulesOutClient(stripWrappers(prop.value), scope, depth + 1);
    }
    // Named a property the literal does not have: not a client, and not code
    // that works either. Say nothing rather than guess.
    return false;
  }

  if (target.type !== "Identifier") return false; // unprovable
  if (CLIENT_NAME.test(target.name)) return false;

  // ── 2026-08-26 (IV): definition KINDS that are not a client ────────────────
  // `class Fake { static from(t) {...} }` then `await Fake.from("x").select()`
  // was reported: a ClassName def is not a Variable def, so resolveConstInit
  // returned null and the site read as unprovable. A class or function
  // DECLARATION is provably not a Supabase client instance.
  const variable = singleDefOf(scope, target);
  const defType = variable?.defs[0]?.type ?? null;
  if (defType === "ClassName" || defType === "FunctionName") return true;

  // An IMPORT BINDING whose module cannot plausibly hand out a Supabase client.
  // `import { knex } from "npm:knex@3"; await knex.from("users").select("id")`
  // was reported, while the same import feeding `createClient` was correctly
  // rejected — an asymmetry with no justification behind it. The specifiers that
  // really do export a client in this tree are, measured over src/** and
  // supabase/functions/**: `@supabase/supabase-js` and its npm:/esm.sh forms,
  // `@/integrations/supabase/client`, `@/integrations/supabase/writable-views`,
  // and relative `./client`. Everything else is ruled out.
  if (defType === "ImportBinding") {
    const source = importSourceOf(scope, target);
    if (typeof source === "string" && !CLIENT_MODULE.test(source)) return true;
    return false; // a supabase-ish module: unprovable, shape test stands
  }

  const init = resolveDeclaredInit(scope, target);
  if (!init) return false; // parameter / global / no initializer -- unprovable
  return valueRulesOutClient(stripWrappers(init), scope, depth);
}

/** The value half of clientOriginRuledOut, shared with the object-literal walk. */
function valueRulesOutClient(value, scope, depth) {
  if (!value) return false;

  switch (value.type) {
    // Values a Supabase client provably is not.
    case "ObjectExpression":
    case "ArrayExpression":
    case "Literal":
    case "TemplateLiteral":
    case "TaggedTemplateExpression":
    case "ArrowFunctionExpression":
    case "FunctionExpression":
    case "ClassExpression":
    case "NewExpression":
      return true;
    // A call: ours if it is createClient from supabase-js, otherwise an
    // unrecognised factory -- see the header note above.
    case "CallExpression":
      return !isCreateClientCall(value, scope);
    case "Identifier":
    // `const client = config.supabase` -- one more hop through the object walk
    // above. `caller.supabase`, whose owner is not a literal, comes back
    // unprovable from there, which is the answer we want.
    case "MemberExpression":
      return clientOriginRuledOut(value, scope, depth + 1);
    // AwaitExpression, conditionals -- unprovable, so the shape test stands.
    default:
      return false;
  }
}

/** The FALLBACK: a client recognised by construction call or by name. */
function isNamedOrConstructedClient(node, scope, depth = 0) {
  if (!node) return false;
  if (chainBuildsClient(node, scope)) return true;
  const root = unwindChain(node);
  if (root.type !== "Identifier") return false;
  if (CLIENT_NAME.test(root.name)) return true;
  // Only chase a local a couple of hops; deeper than that and the reader can't
  // see it either, which is its own problem. Resolution is the filter here —
  // anything that isn't a local `const` off the client resolves to null.
  if (depth >= 3) return false;
  const init = scope ? resolveDeclaredInit(scope, root) : null;
  return init ? isNamedOrConstructedClient(init, scope, depth + 1) : false;
}

/**
 * Is this awaited expression a Supabase query result?
 *
 * Shape first (name-free, and the reason ten edge functions stopped being
 * invisible), name/createClient second (purely additive).
 */
function isSupabaseExpression(node, scope) {
  if (!node) return false;
  if (isNamedOrConstructedClient(node, scope)) return true;
  const shape = analyzePostgrestChain(node);
  if (!shape) return false;
  return !clientOriginRuledOut(shape.clientNode, scope);
}

/** `const { data, error }` / `{ data, error: err }` / `{ data, ...rest }`. */
function bindsError(objectPattern) {
  return objectPattern.properties.some((prop) => {
    if (prop.type === "RestElement") return true;
    if (prop.computed) return true; // can't prove it isn't `error`; don't guess
    const key = prop.key;
    if (!key) return false;
    if (key.type === "Identifier") return key.name === "error";
    if (key.type === "Literal") return key.value === "error";
    return false;
  });
}

/**
 * Does this pattern bind any key a PostgREST response actually has? The second
 * half of the shape test -- see RESULT_KEY.
 */
function bindsResultKey(objectPattern) {
  if (!objectPattern || objectPattern.type !== "ObjectPattern") return false;
  return objectPattern.properties.some((prop) => {
    if (prop.type === "RestElement") return true;
    if (prop.computed) return true;
    const key = prop.key;
    if (!key) return false;
    if (key.type === "Identifier") return RESULT_KEY.has(key.name);
    if (key.type === "Literal") return RESULT_KEY.has(String(key.value));
    return false;
  });
}

/**
 * `await Promise.all([...])` / `Promise.allSettled([...])`, but ONLY when the
 * argument is an array literal with no spread -- anything else cannot be paired
 * with a destructuring pattern by index, and guessing is how a guard earns the
 * false positives that get it switched off.
 * @returns {{ method: "all"|"allSettled", elements: Array } | null}
 */
function asPromiseCombinator(expression) {
  const call = stripWrappers(expression);
  if (!call || call.type !== "CallExpression") return null;
  const callee = stripWrappers(call.callee);
  if (!callee || callee.type !== "MemberExpression" || callee.computed) return null;
  if (callee.object.type !== "Identifier" || callee.object.name !== "Promise") return null;
  if (callee.property.type !== "Identifier") return null;
  const method = callee.property.name;
  if (method !== "all" && method !== "allSettled") return null;
  const arg = stripWrappers(call.arguments[0]);
  if (!arg || arg.type !== "ArrayExpression") return null;
  // A spread destroys the index correspondence between promises and pattern
  // elements. LocationDetail.tsx:514 is this shape and DOES check its errors.
  if (arg.elements.some((el) => el && el.type === "SpreadElement")) return null;
  return { method, elements: arg.elements };
}

/**
 * For `Promise.allSettled`, the destructured element is the settled WRAPPER
 * (`{status, value}`), not the Supabase result. Requiring `error` on the outer
 * pattern would be flatly wrong. Only the explicit `{ value: { ... } }` shape is
 * judged; every other narrowing is left to the author.
 * @returns the inner ObjectPattern bound to `value`, or null.
 */
function settledValuePattern(objectPattern) {
  if (!objectPattern || objectPattern.type !== "ObjectPattern") return null;
  for (const prop of objectPattern.properties) {
    if (prop.type !== "Property" || prop.computed) continue;
    const key = prop.key;
    const name = key?.type === "Identifier" ? key.name : key?.type === "Literal" ? key.value : null;
    if (name !== "value") continue;
    return prop.value?.type === "ObjectPattern" ? prop.value : null;
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE TYPE TEST — 2026-08-26 (IV)
// ═══════════════════════════════════════════════════════════════════════════

const ANY_LIKE = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
const NULLISH = ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Never | ts.TypeFlags.Void;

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

/**
 * Does this type come out of a @supabase package? Checks the type's own symbol
 * and alias first, then — for the ANONYMOUS unions the auth and storage clients
 * return, e.g. `{ data: { user: User }; error: null }`, whose symbol is
 * `__type` — the declaration site of its own `error` member.
 */
function declaredInSupabasePackage(type) {
  const seen = [];
  const push = (symbol) => {
    for (const decl of symbol?.declarations ?? []) seen.push(decl);
  };
  push(type.aliasSymbol);
  push(type.getSymbol?.());
  push(type.getProperty?.("error"));
  push(type.getProperty?.("data"));
  for (const decl of seen) {
    const file = decl?.getSourceFile?.()?.fileName;
    if (typeof file === "string" && SUPABASE_TYPE_ORIGIN.test(file)) return true;
  }
  return false;
}

/**
 * THE PRIMARY TEST. What does TypeScript say this destructured value IS?
 *
 * Four answers, and each decides something different — see
 * `isUncheckedSupabaseResult` for the single place they are acted on:
 *
 *   "supabase"      every constituent has `data` AND `error`, and at least one
 *                   of them is declared inside a @supabase package. This is a
 *                   Supabase result however the receiver was spelled, whether
 *                   the builder sat in a `const`, a `let`, a parameter, a
 *                   property off a helper object, or nothing at all. REPORT.
 *   "result-shaped" every constituent has `data` AND `error`, but the type is
 *                   somebody else's. react-query's QueryObserverResult is
 *                   exactly this (MEASURED: HomeDashboard.tsx:392 and :399 both
 *                   carry `data` and `error`). Fall back to the syntactic tests
 *                   rather than treat "has two properties" as proof.
 *   "not-a-result"  some constituent lacks `data` or `error`, so awaiting this
 *                   cannot be reading a PostgREST/auth/storage/functions
 *                   response. SILENCE, overriding the syntactic tests — this is
 *                   what makes a hand-rolled builder, a class with a static
 *                   `from`, and knex stop being false positives BY
 *                   CONSTRUCTION rather than by another enumeration.
 *   "unknown"       no type service, no mapped node, or the type is `any` /
 *                   `unknown` / TypeScript's error type. `(supabase as any)
 *                   .rpc(...)` (Leads.tsx:820) and every unresolvable remote
 *                   import land here. Fall back to the syntactic tests, which
 *                   is why they are still in this file.
 *
 * @param typeNode the ESTree node whose type IS the response: the destructuring
 *   pattern itself where there is one (that resolves correctly for a bare
 *   `await`, for element i of a `Promise.all` tuple, and for a `.then()`
 *   parameter alike), or the AwaitExpression for an assignment pattern, whose
 *   TS counterpart is an ObjectLiteralExpression and would type as itself.
 */
function typeVerdict(typed, typeNode) {
  if (!typed || !typeNode) return "unknown";
  const tsNode = typed.services.esTreeNodeToTSNodeMap.get(typeNode);
  if (!tsNode) return "unknown";
  let type;
  try {
    type = typed.checker.getTypeAtLocation(tsNode);
  } catch {
    return "unknown";
  }
  if (!type) return "unknown";
  return verdictOfType(type);
}

/**
 * Is TypeScript unable to say anything about this expression -- `any`, `unknown`,
 * or its error type?
 *
 * ── WHY THIS VETO EXISTS (found by a test, 2026-08-26) ──────────────────────
 *
 * `supabase.from("tasks").select("id").then(({ data }) => data ?? [])` STOPPED
 * BEING REPORTED the moment the type service was switched on. The rule reads the
 * `.then()` handler's parameter pattern to get the resolved value type, and that
 * is right whenever the receiver is typed. But when the receiver is `any` there
 * is NO contextual type for the parameter, so TypeScript synthesises one FROM THE
 * DESTRUCTURING PATTERN ITSELF: `{ data: any }`. That has `data` and no `error`,
 * which is precisely the "not-a-result" shape -- so the type test confidently
 * ruled out a chain it actually knew nothing about, and silenced a case that had
 * been caught since the rule was written.
 *
 * A type inferred from the question is not an answer. So before trusting a
 * parameter pattern, the RECEIVER is checked: if TypeScript cannot type the
 * receiver, the verdict is "unknown" and the syntactic tests decide, which is the
 * correct behaviour for an untyped chain.
 */
function typeIsUnresolved(typed, node) {
  if (!typed || !node) return true;
  const tsNode = typed.services.esTreeNodeToTSNodeMap.get(node);
  if (!tsNode) return true;
  let type;
  try {
    type = typed.checker.getTypeAtLocation(tsNode);
  } catch {
    return true;
  }
  if (!type) return true;
  const parts = typeof type.isUnion === "function" && type.isUnion() ? type.types : [type];
  return parts.some((part) => (part.flags & ANY_LIKE) !== 0);
}

/** The type of element `index` of an awaited `Promise.all([...])` tuple. */
function tupleElementVerdict(typed, awaitNode, index) {
  if (!typed || !awaitNode) return "unknown";
  const tsNode = typed.services.esTreeNodeToTSNodeMap.get(awaitNode);
  if (!tsNode) return "unknown";
  let tuple;
  try {
    tuple = typed.checker.getTypeAtLocation(tsNode);
  } catch {
    return "unknown";
  }
  const symbol = tuple?.getProperty?.(String(index));
  if (!symbol) return "unknown";
  let element;
  try {
    element = typed.checker.getTypeOfSymbolAtLocation(symbol, tsNode);
  } catch {
    return "unknown";
  }
  if (!element) return "unknown";
  return verdictOfType(element);
}

/**
 * typeVerdict's judgement, applied to an already-resolved type. See typeVerdict
 * for what each of the four answers means and what it decides.
 */
function verdictOfType(type) {
  const parts = typeof type.isUnion === "function" && type.isUnion() ? type.types : [type];
  let sawObject = false;
  let fromSupabase = false;
  for (const part of parts) {
    if (part.flags & NULLISH) continue;
    if (part.flags & ANY_LIKE) return "unknown";
    sawObject = true;
    if (!part.getProperty?.("data") || !part.getProperty?.("error")) return "not-a-result";
    if (declaredInSupabasePackage(part)) fromSupabase = true;
  }
  if (!sawObject) return "unknown";
  return fromSupabase ? "supabase" : "result-shaped";
}

/**
 * Exported for the self-test's CENSUS, which walks the rule's real scope and
 * fails when a shape-recognised site is one the rule silenced -- now for either
 * reason: a client the syntactic resolver could not see (2026-08-26 III), or a
 * TYPE VERDICT of "not-a-result" on a site the shape test recognised
 * (2026-08-26 IV). Both are coverage loss and both must announce themselves in
 * `npm run verify` rather than wait for a fifth adversarial pass.
 */
export {
  analyzePostgrestChain,
  asPromiseCombinator,
  bindsResultKey,
  clientOriginRuledOut,
  isSupabaseExpression,
  settledValuePattern,
  typeIsUnresolved,
  typeServicesOf,
  typeVerdict,
};

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require binding `error` when destructuring a Supabase result, so a failed query cannot masquerade as an empty result set.",
    },
    schema: [],
    messages: {
      unchecked:
        "Bind `error` here. This Supabase result is destructured without it, so a failed query (a 400 on a column that does not exist typechecks fine and only fails at runtime) returns data: null, which `?? []` turns into an empty array that is indistinguishable from 'no rows'. Anything downstream that subtracts from, deletes based on, or gates on that empty set will do the wrong thing silently.",
    },
  },

  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    /** null when no type service is configured for this file -- see below. */
    const typed = typeServicesOf(context);

    function scopeFor(node) {
      return sourceCode.getScope ? sourceCode.getScope(node) : context.getScope();
    }

    /** See checkPromiseCombinator: these need a fully-parented AST. */
    const pendingWholeArray = [];

    /**
     * THE SINGLE DECISION EVERY CALL SITE FUNNELS THROUGH, and the one place
     * the type test and the syntactic tests are combined.
     *
     *   TYPE SAYS "supabase"       -> report. Nothing about how the receiver was
     *                                 spelled can change this, which is the
     *                                 whole point of 2026-08-26 (IV).
     *   TYPE SAYS "not-a-result"   -> silent, OVERRIDING the syntactic tests.
     *                                 The four standing false positives die
     *                                 here, by construction.
     *   TYPE SAYS "result-shaped"
     *      or "unknown"            -> fall through to the syntactic tests
     *                                 (name / createClient / query shape), which
     *                                 is exactly the pre-existing behaviour and
     *                                 is what still covers `(supabase as any)`
     *                                 and every file with no type service.
     *
     * @param verdict pass a precomputed verdict when the caller already had to
     *   resolve the type by a different route (a Promise.all tuple element).
     */
    function isUncheckedSupabaseResult(objectPattern, valueExpression, scope, typeNode, verdict) {
      if (!objectPattern || objectPattern.type !== "ObjectPattern") return false;
      if (bindsError(objectPattern)) return false;

      const answer = verdict ?? typeVerdict(typed, typeNode);
      if (answer === "not-a-result") return false;
      if (answer === "supabase") {
        // The type already proved this is a response; an empty pattern binds
        // nothing and reads nothing, so there is no discarded error to report.
        return objectPattern.properties.length > 0;
      }

      if (isNamedOrConstructedClient(valueExpression, scope)) return true;
      const shape = analyzePostgrestChain(valueExpression);
      if (!shape) return false;
      if (!bindsResultKey(objectPattern)) return false;
      return !clientOriginRuledOut(shape.clientNode, scope);
    }

    function checkPattern(objectPattern, valueExpression, reportNode, typeNode) {
      if (!objectPattern || objectPattern.type !== "ObjectPattern") return;
      if (!isUncheckedSupabaseResult(objectPattern, valueExpression, scopeFor(objectPattern), typeNode)) return;
      context.report({ node: reportNode ?? objectPattern, messageId: "unchecked" });
    }

    /**
     * `const results = await Promise.all([supabase…, supabase…])` -- the whole
     * array lands in one binding and elements are read as `results[0].data`.
     *
     * Reported ONLY when every single use of the binding is a bare `results[i]`
     * index access and not one of them reads `.error`. The moment the binding is
     * passed anywhere, spread, or has a method called on it (`.map`, `.find`,
     * `.some(r => r.error)`), the error could be checked in a way this rule
     * cannot follow, so it says nothing. Silence on an unprovable case is
     * correct; a false positive here would cost the whole rule.
     */
    function checkWholeArrayBinding(declarator, elements) {
      const id = declarator.id;
      if (id.type !== "Identifier") return;
      const scope = scopeFor(declarator);
      // getDeclaredVariables is exact; scanning scope.variables by name picks up
      // shadowed bindings from elsewhere and would judge the wrong references.
      const [variable] = sourceCode.getDeclaredVariables(declarator);
      if (!variable) return;

      let sawIndexedDataRead = false;
      for (const ref of variable.references) {
        const node = ref.identifier;
        if (node === id) continue;
        const parent = node.parent;
        // Must be `results[<something>]` with `results` as the object.
        if (!parent || parent.type !== "MemberExpression" || parent.object !== node || !parent.computed) {
          return; // unprovable -- say nothing
        }
        const grand = parent.parent;
        if (!grand || grand.type !== "MemberExpression" || grand.object !== parent || grand.computed) {
          return; // `results[i]` handed to something whole -- unprovable
        }
        const prop = grand.property;
        if (prop.type !== "Identifier") return;
        if (prop.name === "error") return; // checked; nothing to report
        sawIndexedDataRead = true;
      }
      if (!sawIndexedDataRead) return;
      // Type first here too: element i of the awaited tuple. There is no
      // destructuring pattern to read the type off, so the tuple is indexed.
      const verdicts = elements.map((_, i) => tupleElementVerdict(typed, declarator.init, i));
      const anySupabase = verdicts.some((v) => v === "supabase");
      const anyRuledOut = verdicts.some((v) => v === "not-a-result");
      if (!anySupabase) {
        if (anyRuledOut && !verdicts.some((v) => v === "unknown" || v === "result-shaped")) return;
        if (!elements.some((el) => el && isSupabaseExpression(el, scope))) return;
      }
      context.report({ node: id, messageId: "unchecked" });
    }

    /**
     * The measured gap: array destructuring of `await Promise.all([...])`.
     * Pattern element i is paired with promise element i; only the elements
     * whose promise is a Supabase chain are judged.
     */
    function checkPromiseCombinator(declarator) {
      const combinator = asPromiseCombinator(declarator.init.argument);
      if (!combinator) return;
      const { method, elements } = combinator;
      const scope = scopeFor(declarator);

      if (declarator.id.type === "Identifier") {
        // Deferred to Program:exit. `node.parent` is only populated for nodes
        // ESLint has already entered, and the references to this binding are all
        // FURTHER DOWN the tree -- reading their parents now would see undefined
        // and the rule would silently never fire. That is precisely the failure
        // shape this file exists to prevent, so it is worth the extra pass.
        if (method === "all") pendingWholeArray.push({ declarator, elements });
        return;
      }
      if (declarator.id.type !== "ArrayPattern") return;

      declarator.id.elements.forEach((element, index) => {
        if (!element) return; // a hole: `const [, b] = ...`
        if (element.type === "RestElement") return; // rest covers many promises
        const promise = elements[index];
        if (!promise) return;

        if (method === "allSettled") {
          // The element's own type is the settled WRAPPER; the inner pattern's
          // type is the response, and getTypeAtLocation on a binding pattern
          // resolves it directly -- no unwrapping of PromiseSettledResult here.
          const inner = settledValuePattern(element);
          if (inner && isUncheckedSupabaseResult(inner, promise, scope, inner)) {
            context.report({ node: inner, messageId: "unchecked" });
          }
          return;
        }
        if (element.type !== "ObjectPattern") return;
        // The pattern node types as tuple element i of the awaited Promise.all,
        // which is exactly the response -- MEASURED on HomeDashboard.tsx:79-94,
        // all 16 of them resolving to PostgrestResponse*.
        if (!isUncheckedSupabaseResult(element, promise, scope, element)) return;
        context.report({ node: element, messageId: "unchecked" });
      });
    }

    return {
      // const { data } = await supabase.from(...)...
      // const [{ data }, { data }] = await Promise.all([supabase..., ...])
      VariableDeclarator(node) {
        if (!node.init || node.init.type !== "AwaitExpression") return;
        // The pattern node, not the awaited expression: a binding pattern types
        // as the value being destructured, which is the response itself.
        checkPattern(node.id, node.init.argument, node.id, node.id);
        checkPromiseCombinator(node);
      },

      // ({ data } = await supabase...) as a bare assignment
      AssignmentExpression(node) {
        if (node.right?.type !== "AwaitExpression") return;
        // NOT the pattern here: `({ data } = ...)` is an ObjectLiteralExpression
        // to TypeScript and would type as itself. The AwaitExpression types as
        // the awaited value, which is what we need.
        checkPattern(node.left, node.right.argument, node.left, node.right);
      },

      // supabase.from(...).then(({ data }) => ...)
      "CallExpression > MemberExpression[property.name='then']"(node) {
        const call = node.parent;
        const handler = call.arguments[0];
        if (!handler) return;
        if (handler.type !== "ArrowFunctionExpression" && handler.type !== "FunctionExpression") return;
        const param = handler.params[0];
        if (!param || param.type !== "ObjectPattern") return;
        // The handler's parameter pattern types as the resolved value -- but ONLY
        // when the receiver itself is typed. See typeIsUnresolved.
        const thenType = typeIsUnresolved(typed, node.object) ? null : param;
        const thenVerdict = thenType ? undefined : "unknown";
        if (!isUncheckedSupabaseResult(param, node.object, scopeFor(node), thenType, thenVerdict)) return;
        context.report({ node: param, messageId: "unchecked" });
      },

      "Program:exit"() {
        for (const { declarator, elements } of pendingWholeArray) {
          checkWholeArrayBinding(declarator, elements);
        }
      },
    };
  },
};
