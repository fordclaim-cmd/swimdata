// The rule's own self-test. Run with `npm run lint:rules:test`; it is part of
// `npm run verify`.
//
// WHY THIS FILE EXISTS. The failure mode of a lint rule is SILENCE -- it keeps
// exiting 0 while a refactor quietly stops it matching anything, and nothing
// about a green run distinguishes "no violations" from "no longer looking".
// The sibling rule learned that the expensive way five times over.
//
// This rule has THREE things that can go silent independently, so all three are
// pinned here:
//
//   1. the DERIVED table set. If the schema oracle stops finding `deleted_at`
//      in the generated types, the rule looks at nothing at all and every test
//      below that uses `jobs` would still pass -- because there would be no
//      violations to find. Asserted directly, against the deployed database's
//      own answer.
//   2. the BUILDER WALK. Every shape the rule claims to follow -- a plain
//      chain, a `const`, a `let` reassigned in branches, an alias, a local
//      helper the builder is passed through -- has both a fenced (valid) and an
//      unfenced (invalid) case. A change that narrows the walk fails here.
//   3. the SCOPE. The rule can be perfect and protect nothing if
//      eslint.config.js does not point it at the files, which is exactly what
//      happened to the sibling rule on 2026-08-26. The real config is asked.
//
// And a CENSUS over the real tree, which is the only check that notices the
// rule going silent for a reason nobody thought to write a fixture for.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint, RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import rule, {
  builderTypeVerdict,
  callConstrainsDeletedAt,
  chainVerb,
  collectBuilderCalls,
  softDeletedRelations,
  typeServicesOf,
} from "./no-unfenced-soft-deleted-read.js";
import { clientOriginRuledOut } from "./no-unchecked-supabase-error.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const unfenced = { messageId: "unfenced" };

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE DERIVED TABLE SET
// ═══════════════════════════════════════════════════════════════════════════
//
// Hardcoding "jobs" was the thing this rule was explicitly not allowed to do,
// and the reason is that the NEXT soft-deleted table would arrive uncovered.
// The set below is what the oracle found in src/integrations/supabase/types.ts
// on 2026-08-28, and it is the same three relations that
// `select table_name from information_schema.columns where table_schema='public'
//  and column_name='deleted_at'` returns from the deployed database
// (project nehptsmfefgekpbjflqg).
//
// This is an EXACT match, not a subset check, in both directions:
//   * losing a relation means the rule silently stopped guarding one;
//   * GAINING one means a new soft-deleted table exists, the rule is already
//     covering it (good), and this list plus the census floors below need to be
//     updated deliberately rather than drifting.
const EXPECTED_RELATIONS = ["jobs", "location_photos", "visit_photos"];
const derived = [...softDeletedRelations()].sort();
if (derived.join(",") !== EXPECTED_RELATIONS.join(",")) {
  console.error(
    `no-unfenced-soft-deleted-read: DERIVATION FAILURE -- the schema oracle reports\n` +
      `  [${derived.join(", ")}]\n` +
      `as the public relations carrying \`deleted_at\`, but this test expects\n` +
      `  [${EXPECTED_RELATIONS.join(", ")}]\n\n` +
      `If a table GAINED a deleted_at column, that is fine and the rule already covers it: add it\n` +
      `here and re-run \`npm run lint:baseline -- --allow-growth\` so the new sites are visible.\n` +
      `If one DISAPPEARED, the rule has stopped guarding a soft-deleted table -- check that\n` +
      `src/integrations/supabase/types.ts is current (\`npm run schema:oracle:check\`) and that\n` +
      `scripts/schema-audit/oracle.mjs still parses it.`,
  );
  process.exit(1);
}
// Guarding a table that is NOT soft-deleted would be a standing false positive
// on every query in the product, so prove the derivation discriminates.
for (const notSoftDeleted of ["customers", "invoices", "visits", "locations"]) {
  if (softDeletedRelations().has(notSoftDeleted)) {
    console.error(
      `no-unfenced-soft-deleted-read: DERIVATION FAILURE -- \`${notSoftDeleted}\` is not soft-deleted but\n` +
        `the oracle put it in the guarded set. Every query against it would now be reported.`,
    );
    process.exit(1);
  }
}
console.log(`no-unfenced-soft-deleted-read: derived set OK -- [${derived.join(", ")}] from the generated types.`);

// ═══════════════════════════════════════════════════════════════════════════
// 2. BEHAVIOUR -- the syntactic path (no type service)
// ═══════════════════════════════════════════════════════════════════════════
//
// Every file in supabase/functions and src has a type service in the real
// config, but the rule must still work without one: a cast, an unresolvable
// remote import, or a future directory added to `files` before its tsconfig
// exists all land here. These cases are written against `supabase`, an
// unresolvable global, so the type verdict is "unknown" throughout.

const ruleTester = new RuleTester({
  languageOptions: { parser: tseslint.parser, ecmaVersion: 2022, sourceType: "module" },
});

ruleTester.run("no-unfenced-soft-deleted-read", rule, {
  valid: [
    // ── the fence, both directions ──────────────────────────────────────────
    `async function f() { const { data, error } = await supabase.from("jobs").select("*").is("deleted_at", null); }`,
    // The TRASH VIEW. Over-filtering this would be worse than the leak: the
    // operator would open the trash and find it empty.
    `async function f() { const { data, error } = await supabase.from("jobs").select("*").not("deleted_at", "is", null); }`,
    `async function f() { const { data, error } = await supabase.from("jobs").select("*").match({ deleted_at: null }); }`,
    `async function f() { const { data, error } = await supabase.from("jobs").select("*").or("deleted_at.is.null,status.eq.open"); }`,
    // A fence on a purge window: `.lt("deleted_at", cutoff)` constrains the
    // column, so it is a deliberate statement about trashed rows either way.
    `async function f() { const { error } = await supabase.from("jobs").delete().lt("deleted_at", cutoff); }`,

    // ── THE CONDITIONAL-APPEND SHAPE ────────────────────────────────────────
    // src/pages/Jobs.tsx `fetchJobs`, verbatim in structure. This is THE case
    // the sibling rule's fourth blind spot was made of, and a rule that only
    // read the initializer chain would report this file -- which already gets
    // the fence right -- on its very first run.
    `async function f(includeDeleted) {
       let q = supabase.from("jobs").select("*").order("created_at").range(0, 99);
       if (includeDeleted) q = q.not("deleted_at", "is", null);
       else q = q.is("deleted_at", null);
       return q;
     }`,
    // The same, parked in a const and only conditionally narrowed.
    `async function f(companyId) {
       const q = supabase.from("jobs").select("*").is("deleted_at", null);
       const { data, error } = await q.eq("company_id", companyId);
     }`,
    // ALIASED into a second local, which is where the fence lands.
    `async function f() {
       const base = supabase.from("jobs").select("*");
       const live = base.is("deleted_at", null);
       const { data, error } = await live;
     }`,

    // ── the write payload IS the soft-delete / the restore ──────────────────
    `async function trash(id) { const { error } = await supabase.from("jobs").update({ deleted_at: new Date().toISOString() }).eq("id", id); }`,
    `async function restore(id) { const { error } = await supabase.from("jobs").update({ deleted_at: null }).eq("id", id); }`,
    // An insert cannot touch an existing row, trashed or not.
    `async function f(row) { const { error } = await supabase.from("jobs").insert(row); }`,
    // ...INCLUDING one with a RETURNING clause. This shape was a MEASURED false
    // positive on the rule's first census: `.select("id")` after an `.insert()`
    // reads back the row just written, and both quote-to-job conversions
    // (src/pages/QuoteCreate.tsx:804, src/pages/QuoteDetail.tsx:420) were
    // reported as unfenced reads of `jobs` -- rows that did not exist a
    // millisecond earlier and cannot possibly be in the trash. The verb is now
    // the FIRST one in the chain, not the first that touches existing rows.
    `async function f(row) { const { data, error } = await supabase.from("jobs").insert(row).select("id").single(); }`,
    // A `.from()` handle nothing was done with.
    `function f() { const handle = supabase.from("jobs"); return handle; }`,

    // ── a table that is not soft-deleted ────────────────────────────────────
    `async function f() { const { data, error } = await supabase.from("customers").select("*"); }`,
    `async function f() { const { data, error } = await supabase.from("invoices").select("*").eq("id", id); }`,
    // A STORAGE BUCKET that happens to be named after a soft-deleted relation.
    `async function f() { const { data, error } = await supabase.storage.from("jobs").list(); }`,

    // ── a local helper that DOES apply the fence ────────────────────────────
    // The mirror image of the Reports.tsx case in the invalid list below: the
    // rule follows into the callee, so a helper that fences silences it.
    `async function f() {
       const live = (q) => q.is("deleted_at", null);
       const { data, error } = await live(supabase.from("jobs").select("*"));
     }`,

    // ── THE OPT-OUT, with a reason ──────────────────────────────────────────
    `async function purge(ids) {
       /* soft-delete-ok: emptying the trash deletes trashed rows by definition */
       const { error } = await supabase.from("jobs").delete().in("id", ids);
     }`,
    // On the query's own line rather than above it.
    `async function audit() {
       const { data, error } = await supabase.from("jobs").select("id"); /* soft-delete-ok: compliance export counts every row ever created */
     }`,

    // ── the builder left this rule's sight ──────────────────────────────────
    // `applyUnknownFilters` is an import here; the fence could be applied out
    // there and this rule cannot prove otherwise. Silence on an unprovable case
    // is deliberate -- a guard with standing false positives is switched off
    // inside a week and then protects nothing.
    `import { applyUnknownFilters } from "./helpers";
     async function f() { const { data, error } = await applyUnknownFilters(supabase.from("jobs").select("*")); }`,
  ],

  invalid: [
    // ── the plain leaks ─────────────────────────────────────────────────────
    {
      code: `async function f() { const { data, error } = await supabase.from("jobs").select("*"); }`,
      errors: [unfenced],
    },
    {
      code: `async function f(id) { const { error } = await supabase.from("jobs").update({ status: "complete" }).eq("id", id); }`,
      errors: [unfenced],
    },
    {
      code: `async function f(ids) { const { error } = await supabase.from("jobs").delete().in("id", ids); }`,
      errors: [unfenced],
    },
    {
      code: `async function f(row) { const { error } = await supabase.from("jobs").upsert(row, { onConflict: "id" }); }`,
      errors: [unfenced],
    },

    // ── THE DERIVED SET IS NOT "jobs" ───────────────────────────────────────
    // If either of these stops being reported, the rule has silently narrowed
    // to the one table everybody remembers.
    {
      code: `async function f() { const { data, error } = await supabase.from("location_photos").select("photo_url"); }`,
      errors: [unfenced],
    },
    {
      code: `async function f() { const { data, error } = await supabase.from("visit_photos").select("id"); }`,
      errors: [unfenced],
    },

    // ── READING the column is not CONSTRAINING it ───────────────────────────
    // The trash UI selects and sorts by `deleted_at` on purpose. If a select
    // counted as a fence, every real leak in a file that shows the column would
    // go quiet.
    {
      code: `async function f() { const { data, error } = await supabase.from("jobs").select("id, deleted_at"); }`,
      errors: [unfenced],
    },
    {
      code: `async function f() { const { data, error } = await supabase.from("jobs").select("*").order("deleted_at"); }`,
      errors: [unfenced],
    },
    // A filter that merely MENTIONS the column while constraining another one.
    {
      code: `async function f(row) { const { data, error } = await supabase.from("jobs").select("*").eq("id", row.deleted_at); }`,
      errors: [unfenced],
    },

    // ── THE CONDITIONAL-APPEND SHAPE, unfenced ──────────────────────────────
    {
      code: `async function f(companyId) {
         let q = supabase.from("jobs").select("*");
         if (companyId) q = q.eq("company_id", companyId);
         const { data, error } = await q;
       }`,
      errors: [unfenced],
    },
    // Aliased, and the alias does not fence either.
    {
      code: `async function f() {
         const base = supabase.from("jobs").select("*");
         const narrowed = base.eq("status", "scheduled");
         const { data, error } = await narrowed;
       }`,
      errors: [unfenced],
    },

    // ── THE Reports.tsx SHAPE ───────────────────────────────────────────────
    // A LOCAL helper the builder is passed through, which appends filters but
    // not the fence. The first version of this rule treated any builder passed
    // as an argument as unprovable and went silent on exactly this -- in the one
    // file the brief named as having no mention of `deleted_at` anywhere in it.
    {
      code: `async function f(start) {
         const applyDate = (q, col) => { if (start) q = q.gte(col, start); return q; };
         const { data, error } = await applyDate(supabase.from("jobs").select("id, created_at"), "created_at");
       }`,
      errors: [unfenced],
    },

    // ── AN OPT-OUT WITH NO REASON IS NOT AN OPT-OUT ─────────────────────────
    // An unexplained exemption is how a fence quietly becomes optional.
    {
      code: `async function f() {
         /* soft-delete-ok */
         const { data, error } = await supabase.from("jobs").select("*");
       }`,
      errors: [unfenced],
    },
    // ...and it does not carry to the NEXT statement either.
    {
      code: `async function f(ids) {
         /* soft-delete-ok: this purge really does want trashed rows */
         const { error } = await supabase.from("jobs").delete().in("id", ids);
         const { data, error: readErr } = await supabase.from("jobs").select("id");
       }`,
      errors: [unfenced],
    },
  ],
});

console.log("no-unfenced-soft-deleted-read: RuleTester OK -- syntactic path (conditional append, alias, local helper, opt-out).");

// ═══════════════════════════════════════════════════════════════════════════
// 3. BEHAVIOUR -- the type-aware path
// ═══════════════════════════════════════════════════════════════════════════
//
// The type service is what makes "is this a Supabase builder?" answerable
// without another name enumeration -- the premise that failed the sibling rule
// four times. Two things are pinned: a REAL client is reported however the
// receiver is spelled, and a home-grown `.from()` is NOT, by construction.

const FIXTURE_DIR = path.join(ROOT, "eslint-rules", "fixtures");
const FIXTURE_FILE = path.join(FIXTURE_DIR, "file.ts");

const typedRuleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    ecmaVersion: 2022,
    sourceType: "module",
    parserOptions: { project: ["./tsconfig.json"], tsconfigRootDir: FIXTURE_DIR },
  },
});

const typed = (cases) =>
  cases.map((c) => (typeof c === "string" ? { code: c, filename: FIXTURE_FILE } : { ...c, filename: FIXTURE_FILE }));

const REAL_CLIENT = [
  'import { createClient } from "@supabase/supabase-js";',
  "const zz = createClient('https://x.supabase.co', 'k');",
].join("\n");

typedRuleTester.run("no-unfenced-soft-deleted-read (type-aware)", rule, {
  valid: typed([
    `${REAL_CLIENT}
     export async function f() { const { data, error } = await zz.from("jobs").select("*").is("deleted_at", null); }`,

    // THE FALSE POSITIVE THE TYPE TEST EXISTS TO ANSWER. A home-grown thing with
    // a `.from()` is the same AST as a Supabase client's. Nothing about the name
    // `jobsCache` says so; the TYPE does, because what it returns is not
    // declared in @supabase and carries neither `select` nor `update`.
    `const jobsCache = { from: (t: string) => ({ where: (k: string) => [] as unknown[] }) };
     export function f() { return jobsCache.from("jobs").where("id"); }`,
  ]),

  invalid: typed([
    // A client under a name no enumeration would contain, arriving as a
    // parameter so there is no initializer to resolve. The type decides.
    {
      code: `import type { SupabaseClient } from "@supabase/supabase-js";
        export async function sync(qq: SupabaseClient) {
          const { data, error } = await qq.from("jobs").select("id");
        }`,
      errors: [unfenced],
    },
    // The `let` conditional-append, with REAL types behind it -- the exact
    // combination that switched the sibling rule off.
    {
      code: `${REAL_CLIENT}
        declare const companyId: string | null;
        export async function f() {
          let q = zz.from("jobs").select("id, status");
          if (companyId) q = q.eq("company_id", companyId);
          const { data, error } = await q;
        }`,
      errors: [unfenced],
    },
  ]),
});

console.log("no-unfenced-soft-deleted-read: RuleTester OK -- type-aware path (unnamed client reported, home-grown builder not).");

// ═══════════════════════════════════════════════════════════════════════════
// 4. SCOPE -- is the rule actually POINTED at these files?
// ═══════════════════════════════════════════════════════════════════════════
//
// Everything above proves the rule reports the right things and none of it
// proves eslint.config.js runs it anywhere. On 2026-08-26 the sibling rule was
// scoped to src/ only and did not merely miss a form on the money paths -- IT
// NEVER EXECUTED. Both severity AND a type service are required, because
// without a type service the rule silently reverts to the syntactic path.
const REQUIRED_SCOPE = [
  "src/pages/TechRouteDetail.tsx",
  "src/pages/RouteMap.tsx",
  "src/pages/Reports.tsx",
  "src/lib/week-route-prefetch.ts",
  "src/lib/archive-customer.ts",
  "supabase/functions/manage-invoices/index.ts",
  "supabase/functions/get-visit-report/index.ts",
];
const RULE_ID = "swimdata/no-unfenced-soft-deleted-read";
const eslint = new ESLint({ cwd: ROOT });
const unscoped = [];
const untyped = [];
for (const file of REQUIRED_SCOPE) {
  const config = await eslint.calculateConfigForFile(file);
  const entry = config?.rules?.[RULE_ID];
  const severity = Array.isArray(entry) ? entry[0] : entry;
  if (severity !== 2 && severity !== "error") unscoped.push(`${file} -> ${JSON.stringify(entry ?? null)}`);
  const parserOptions = config?.languageOptions?.parserOptions ?? {};
  const project = parserOptions.project;
  const hasProject = Array.isArray(project) ? project.length > 0 : Boolean(project);
  if (!hasProject && !parserOptions.projectService) untyped.push(`${file}`);
}
if (unscoped.length || untyped.length) {
  console.error(
    `no-unfenced-soft-deleted-read: SCOPE FAILURE\n` +
      (unscoped.length ? `  not an error on:\n${unscoped.map((u) => `    ${u}`).join("\n")}\n` : "") +
      (untyped.length ? `  no type service on:\n${untyped.map((u) => `    ${u}`).join("\n")}\n` : "") +
      `\nThe rule can be perfect and still protect nothing if eslint.config.js does not point it at\n` +
      `these files. Restore the two GUARD blocks (tsconfig.app.json for src, tsconfig.functions.json\n` +
      `for supabase/functions).`,
  );
  process.exit(1);
}
console.log(`no-unfenced-soft-deleted-read: scope OK (error, with a type service, on ${REQUIRED_SCOPE.length} paths).`);

// ═══════════════════════════════════════════════════════════════════════════
// 5. THE CENSUS
// ═══════════════════════════════════════════════════════════════════════════
//
// Fixtures only prove the rule sees a shape somebody already thought of. This
// pass walks the REAL tree, finds every `.from(<soft-deleted relation>)` call
// site with no assumptions at all, and classifies what the rule decided about
// each one. It is the only check that notices the rule going quiet for a reason
// nobody wrote a fixture for.
//
// MEASURED 2026-08-28: 93 sites -- 27 fenced, 61 reported, 1 escaped
// (src/lib/upload-location-photo.ts, whose builder goes through
// `Promise.resolve(...)` to an imported `withTimeout`), and 4 inserts.
//
// ESCAPED is the number to watch. Each one is a site the rule is SILENT on
// because the builder was handed to something it cannot resolve, so a leak
// there is invisible. They are printed by name every run, and the ceiling below
// fails if they multiply -- which is what would happen if somebody "cleaned up"
// these queries behind a shared helper in another module and turned the guard
// off for the whole product without touching this file.
const relations = softDeletedRelations();

const censusRule = {
  meta: { type: "problem", schema: [], messages: { d: "{{detail}}" } },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const typedServices = typeServicesOf(context);
    const scopeOf = (node) => (sourceCode.getScope ? sourceCode.getScope(node) : context.getScope());
    const pending = [];
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee?.type !== "MemberExpression" || callee.computed) return;
        if (callee.property.type !== "Identifier" || callee.property.name !== "from") return;
        const arg = node.arguments[0];
        const table = arg?.type === "Literal" && typeof arg.value === "string" ? arg.value : null;
        if (!table || !relations.has(table)) return;
        pending.push({ node, table, receiver: callee.object });
      },
      "Program:exit"() {
        for (const { node, table, receiver } of pending) {
          const verdict = builderTypeVerdict(typedServices, node);
          let disposition;
          if (verdict === "not-a-builder") disposition = "NOT-A-BUILDER";
          else if (verdict !== "supabase" && clientOriginRuledOut(receiver, scopeOf(node))) disposition = "NOT-A-BUILDER";
          else {
            const { calls, escaped } = collectBuilderCalls(node, sourceCode, scopeOf);
            const verb = chainVerb(calls);
            if (escaped) disposition = "ESCAPED";
            else if (!verb || !verb.touchesExistingRows) disposition = "NO-VERB";
            else if (calls.some((c) => callConstrainsDeletedAt(c.name, c.args))) disposition = "FENCED";
            else disposition = "REPORTED";
          }
          context.report({ node, messageId: "d", data: { detail: `${disposition} ${table}` } });
        }
      },
    };
  },
};

const censusBlock = (files, project) => ({
  files,
  linterOptions: { reportUnusedDisableDirectives: "off" },
  languageOptions: {
    parser: tseslint.parser,
    ecmaVersion: 2022,
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true }, project: [project], tsconfigRootDir: ROOT },
  },
  plugins: { census: { rules: { sites: censusRule } } },
  rules: { "census/sites": "error" },
});

const censusEslint = new ESLint({
  cwd: ROOT,
  overrideConfigFile: true,
  overrideConfig: [
    censusBlock(["src/**/*.ts", "src/**/*.tsx"], "./tsconfig.app.json"),
    censusBlock(["supabase/functions/**/*.ts", "supabase/functions/**/*.tsx"], "./tsconfig.functions.json"),
  ],
});

const censusResults = await censusEslint.lintFiles([
  "src/**/*.ts",
  "src/**/*.tsx",
  "supabase/functions/**/*.ts",
  "supabase/functions/**/*.tsx",
]);

let sites = 0;
const tally = { FENCED: 0, REPORTED: 0, ESCAPED: 0, "NO-VERB": 0, "NOT-A-BUILDER": 0 };
const escapedSites = [];
for (const result of censusResults) {
  const rel = path.relative(ROOT, result.filePath).split(path.sep).join("/");
  for (const message of result.messages) {
    if (message.ruleId !== "census/sites") continue;
    sites += 1;
    const [disposition] = message.message.split(" ");
    tally[disposition] = (tally[disposition] ?? 0) + 1;
    if (disposition === "ESCAPED") escapedSites.push(`  ${rel}:${message.line}  ${message.message}`);
  }
}

// A census that finds nothing to census is a census that stopped running.
const SITE_FLOOR = 60;
if (sites < SITE_FLOOR) {
  console.error(
    `no-unfenced-soft-deleted-read: CENSUS FAILURE -- only ${sites} call sites against a soft-deleted\n` +
      `relation found in src/** and supabase/functions/** (expected at least ${SITE_FLOOR}; 93 on 2026-08-28).\n` +
      `The census is not looking at the codebase any more: check the globs and that ESLint still parses\n` +
      `these files.`,
  );
  process.exit(1);
}
// Every site the rule can never speak about, named. Silence is correct on an
// unprovable case; silence SPREADING is how the guard gets hollowed out.
const ESCAPE_CEILING = 3;
if (tally.ESCAPED > ESCAPE_CEILING) {
  console.error(
    `no-unfenced-soft-deleted-read: CENSUS FAILURE -- ${tally.ESCAPED} call site(s) hand their builder to\n` +
      `something this rule cannot resolve, so it is SILENT on them (ceiling ${ESCAPE_CEILING}; 1 on 2026-08-28):\n` +
      escapedSites.join("\n") +
      `\n\nEither the helper is local and the rule should follow into it (see followIntoCallee), or the\n` +
      `queries moved behind a shared module -- in which case the fence belongs INSIDE that module and\n` +
      `this rule needs to be pointed at it. Do NOT raise the ceiling to make this green.`,
  );
  process.exit(1);
}
if (escapedSites.length) {
  console.log(`no-unfenced-soft-deleted-read: ${escapedSites.length} unprovable site(s) the rule is silent on:\n${escapedSites.join("\n")}`);
}
console.log(
  `no-unfenced-soft-deleted-read: census OK -- ${sites} sites against [${derived.join(", ")}]: ` +
    `${tally.FENCED} fenced, ${tally.REPORTED} reported, ${tally.ESCAPED} unprovable, ` +
    `${tally["NO-VERB"]} insert-only, ${tally["NOT-A-BUILDER"]} not a Supabase builder.`,
);
