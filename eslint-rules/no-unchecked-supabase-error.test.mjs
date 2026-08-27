// The rule's own self-test. Run with `npm run lint:rules:test`; it is part of
// `npm run verify`.
//
// WHY THIS FILE EXISTS. The failure mode of a lint rule is SILENCE. It keeps
// exiting 0 while a refactor quietly stops it matching anything, and nothing
// about a green run distinguishes "no violations" from "no longer looking".
// That was not hypothetical here: on 2026-08-26
// `npx eslint src/pages/HomeDashboard.tsx` reported 0 errors on a file with 16
// unchecked Supabase results, because the rule did not understand
// `await Promise.all([...])`.
//
// So every shape the rule claims to catch has an INVALID case here, and every
// shape it deliberately declines to judge has a VALID case. A change that
// narrows the rule fails this file instead of going unnoticed.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint, RuleTester } from "eslint";
// Via the declared `typescript-eslint` dependency rather than reaching into the
// hoisted `@typescript-eslint/parser` directly -- a self-test that breaks when
// npm changes its hoisting is a self-test that gets deleted.
import tseslint from "typescript-eslint";
import rule, {
  analyzePostgrestChain,
  asPromiseCombinator,
  bindsResultKey,
  isSupabaseExpression,
  settledValuePattern,
  typeIsUnresolved,
  typeServicesOf,
  typeVerdict,
} from "./no-unchecked-supabase-error.js";

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    ecmaVersion: 2022,
    sourceType: "module",
  },
});

const unchecked = { messageId: "unchecked" };

ruleTester.run("no-unchecked-supabase-error", rule, {
  valid: [
    // ── the original single-await form ──────────────────────────────────────
    `async function f() { const { data, error } = await supabase.from("visits").select("*"); }`,
    `async function f() { const { data, error: e } = await supabase.from("visits").select("*"); }`,
    `async function f() { const { data, ...rest } = await supabase.from("visits").select("*"); }`,
    // Not a Supabase chain at all.
    `async function f() { const { data } = await fetchSomething(); }`,
    `async function f() { const { data } = await axios.get("/x"); }`,

    // ── Promise.all: every element binds error ──────────────────────────────
    `async function f() {
       const [{ data: a, error: ae }, { data: b, error: be }] = await Promise.all([
         supabase.from("invoices").select("id"),
         supabase.from("customers").select("id"),
       ]);
     }`,
    // A rest element covers an unknown number of promises -- not judged.
    `async function f() {
       const [{ data: a, error: ae }, ...others] = await Promise.all([
         supabase.from("invoices").select("id"),
         supabase.from("customers").select("id"),
       ]);
     }`,
    // NOT a Supabase promise: must not be flagged. This is the shape that would
    // make the rule noisy enough to get disabled.
    `async function f() {
       const [{ data: a }, { data: b }] = await Promise.all([
         paginateAll((from, to) => load(from, to)),
         somethingElse(),
       ]);
     }`,
    // Mixed: the non-Supabase element beside Supabase ones is left alone --
    // see reports/CustomerReportsTab.tsx:206.
    `async function f() {
       const [{ data: s, error: se }, locs, { data: sends, error: sendsErr }] = await Promise.all([
         supabase.from("customer_report_settings").select("*"),
         paginateAll((from, to) => supabase.from("properties").select("*").range(from, to)),
         supabase.from("report_sends").select("*"),
       ]);
     }`,
    // A spread breaks index correspondence, so the site is skipped entirely --
    // and this shape (LocationDetail.tsx:514) checks its errors anyway.
    `async function f() {
       const defs = await Promise.all([
         ...codes.map((c) => supabase.rpc("reading_def", { p_code: c })),
       ]);
       const defError = defs.find((d) => d.error)?.error;
     }`,
    // Not an array literal: `Promise.all(updates)` cannot be paired by index.
    `async function f() {
       const results = await Promise.all(updates);
       const bad = results.filter((r) => r.error);
     }`,
    `async function f() {
       const results = await Promise.all(ids.map((id) => supabase.from("visits").update({}).eq("id", id)));
     }`,

    // ── Promise.allSettled ──────────────────────────────────────────────────
    // Elements are not Supabase chains (RouteDashboard.tsx:875).
    `async function f() {
       const [jobsResult, requestsResult] = await Promise.allSettled([
         raceTimeout(readJobs(), 4000),
         raceTimeout(readRequests(), 4000),
       ]);
       if (jobsResult.status === "fulfilled" && jobsResult.value.error) console.warn();
     }`,
    // The settled wrapper bound whole: narrowing on `status` is the author's
    // business and takes too many shapes to judge.
    `async function f() {
       const [a, b] = await Promise.allSettled([
         supabase.from("x").select("*"),
         supabase.from("y").select("*"),
       ]);
       if (a.status === "fulfilled" && a.value.error) throw a.value.error;
     }`,
    // Inner value pattern that DOES bind error.
    `async function f() {
       const [{ value: { data: d, error: e } }] = await Promise.allSettled([
         supabase.from("x").select("*"),
       ]);
     }`,

    // ── whole-array binding that is provably checked or unprovable ──────────
    `async function f() {
       const results = await Promise.all([
         supabase.from("x").select("*"),
         supabase.from("y").select("*"),
       ]);
       if (results[0].error) throw results[0].error;
       const rows = results[1].data;
     }`,
    // Handed somewhere whole -- unprovable, so silent.
    `async function f() {
       const results = await Promise.all([
         supabase.from("x").select("*"),
         supabase.from("y").select("*"),
       ]);
       report(results);
     }`,
    // A method call on the binding -- unprovable, so silent.
    `async function f() {
       const results = await Promise.all([
         supabase.from("x").select("*"),
         supabase.from("y").select("*"),
       ]);
       const firstError = results.find((r) => r.error);
     }`,

    // ── H2: a createClient-built client, correctly checked ──────────────────
    `import { createClient } from "npm:@supabase/supabase-js@2.57.2";
     async function f() {
       const admin = createClient(url, key);
       const { data, error } = await admin.from("invoices").select("id");
     }`,

    // THE FALSE POSITIVE THE CALL-BASED CHECK EXISTS TO AVOID. `admin` is a
    // plain object here, not a Supabase client. Before the rule keyed on the
    // createClient CALL, the only way to catch `const admin = createClient(...)`
    // would have been to add "admin" to CLIENT_NAME -- which would flag this.
    `async function f() {
       const admin = { id: 1, from: (t) => ({ select: async () => ({ data: [] }) }) };
       const { data } = await admin.from("users").select();
     }`,
    // Same for a name that reads even more like a client.
    `async function f() {
       const db = buildLocalCache();
       const { data } = await db.from("x").select();
     }`,
    // A DIFFERENT createClient. redis exports one too, and flagging it would be
    // a standing false positive in any file that caches.
    `import { createClient } from "npm:redis@4";
     async function f() {
       const cache = createClient({ url });
       const { data } = await cache.from("x").select();
     }`,

    // ── H3: the shape test must not become a blunt instrument ───────────────
    // A `.from()` with no PostgREST verb after it is not a query. Without this
    // the rule would start flagging every queue/collection helper in the tree.
    `async function f() {
       const { data } = await queue.from("inbox").take(3);
     }`,
    // The pattern binds no key a PostgREST response has, so nothing here is
    // reading a query result. (`supabase`-named roots are still judged by the
    // name fallback -- this case deliberately uses a root the shape test is the
    // only way in for.)
    `async function f() {
       const { rows, fields } = await pool.from("visits").select("*");
     }`,
    // The measured gap, correctly checked: recognising it must not mean
    // reporting it.
    `async function f() {
       const admin = caller.supabase;
       const { data, error } = await admin.from("visits").select("*");
     }`,
  ],

  invalid: [
    // ── the original single-await form still fires ──────────────────────────
    {
      code: `async function f() { const { data } = await supabase.from("visits").select("*"); }`,
      errors: [unchecked],
    },
    {
      code: `async function f() { supabase.from("visits").select("*").then(({ data }) => use(data)); }`,
      errors: [unchecked],
    },

    // ── THE MEASURED GAP: array destructuring of Promise.all ────────────────
    // HomeDashboard.tsx:53 in miniature -- 16 of 16 results were this shape and
    // the rule reported nothing.
    {
      code: `async function f() {
         const [{ data: invoicesAll }, { count: activeCustomers }] = await Promise.all([
           supabase.from("invoices").select("amount_due_cents"),
           supabase.from("customers").select("*", { count: "exact", head: true }),
         ]);
       }`,
      errors: [unchecked, unchecked],
    },
    // Only the unchecked element is reported; the checked one is not.
    {
      code: `async function f() {
         const [{ data: a, error: ae }, { data: b }] = await Promise.all([
           supabase.from("invoices").select("id"),
           supabase.from("customers").select("id"),
         ]);
       }`,
      errors: [unchecked],
    },
    // A hole must not shift the pairing: element 1 is the customers query.
    {
      code: `async function f() {
         const [, { data: b }] = await Promise.all([
           supabase.from("invoices").select("id"),
           supabase.from("customers").select("id"),
         ]);
       }`,
      errors: [unchecked],
    },
    // `(supabase as any).rpc(...)` -- Leads.tsx:820. The cast used to hide the
    // client from the rule completely.
    {
      code: `async function f() {
         const [{ data: contacts }, { data: stats }] = await Promise.all([
           (supabase as any).rpc("get_lead_last_contact"),
           (supabase as any).rpc("get_lead_comm_stats"),
         ]);
       }`,
      errors: [unchecked, unchecked],
    },
    // The client parked in a local const, inside a Promise.all.
    {
      code: `async function f() {
         const sb = supabase;
         const [{ data: a }] = await Promise.all([sb.from("x").select("*")]);
       }`,
      errors: [unchecked],
    },

    // ── Promise.allSettled, explicit value pattern ──────────────────────────
    {
      code: `async function f() {
         const [{ value: { data: d } }] = await Promise.allSettled([
           supabase.from("x").select("*"),
         ]);
       }`,
      errors: [unchecked],
    },

    // ── whole-array binding, indexed reads, no .error anywhere ──────────────
    {
      code: `async function f() {
         const results = await Promise.all([
           supabase.from("x").select("*"),
           supabase.from("y").select("*"),
         ]);
         const rows = results[0].data;
         const more = results[1].data;
       }`,
      errors: [unchecked],
    },

    // ── H2: THE SECOND MEASURED GAP -- a client built by createClient() ──────
    //
    // Every function under supabase/functions/ builds its client under a name
    // that was not in CLIENT_NAME. unwindChain reached `admin`, resolveConstInit
    // resolved it to a `createClient(...)` whose root identifier is
    // `createClient`, and the rule went silent on all four money paths.
    {
      code: `import { createClient } from "npm:@supabase/supabase-js@2.57.2";
         async function f() {
           const admin = createClient(url, key);
           const { data } = await admin.from("invoices").select("id");
         }`,
      errors: [unchecked],
    },
    // The other names actually in the tree: anon, userClient, db.
    {
      code: `import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
         async function f() {
           const anon = createClient(url, anonKey, { global: { headers: {} } });
           const userClient = createClient(url, anonKey);
           const { data: a } = await anon.from("x").select("*");
           const { data: b } = await userClient.rpc("f");
         }`,
      errors: [unchecked, unchecked],
    },
    // Inside Promise.all, behind a createClient-named client.
    {
      code: `import { createClient } from "npm:@supabase/supabase-js@2";
         async function f() {
           const db = createClient(url, key);
           const [{ data: a }, { data: b }] = await Promise.all([
             db.from("invoices").select("id"),
             db.from("customers").select("id"),
           ]);
         }`,
      errors: [unchecked, unchecked],
    },
    // Built and used in one expression -- no local const to resolve.
    {
      code: `import { createClient } from "npm:@supabase/supabase-js@2";
         async function f() {
           const { data } = await createClient(url, key).from("invoices").select("id");
         }`,
      errors: [unchecked],
    },
    // A createClient this rule cannot trace to any import is accepted on the
    // name: that is the only way to stay useful without type information, and
    // it is how a client built by a local factory still gets seen.
    {
      code: `async function f(createClient) {
           const admin = createClient(url, key);
           const { data } = await admin.from("invoices").select("id");
         }`,
      errors: [unchecked],
    },

    // ── H3: THE THIRD MEASURED GAP -- a client read off a helper object ──────
    //
    // Ten edge functions do exactly this. `resolveConstInit` resolved `admin`
    // to a MemberExpression, `chainBuildsClient` rejected it, "admin" was not in
    // CLIENT_NAME, and the rule went silent on 17 unchecked destructures in 6
    // DEPLOYED functions. The shape of the QUERY is what identifies it now.
    {
      code: `async function f() {
           const admin = caller.supabase;
           const { data } = await admin.from("visits").select("*");
         }`,
      errors: [unchecked],
    },
    // Same client, no local at all -- billing-portal and connect-onboarding
    // write it inline.
    {
      code: `async function f(req) {
           const caller = await requireTenant(req);
           const { data: company } = await caller.supabase
             .from("companies").select("id").eq("id", caller.companyId).maybeSingle();
         }`,
      errors: [unchecked],
    },
    // An RPC off a helper-object client (bootstrap-verified-users:38 shape).
    {
      code: `async function f() {
           const admin = caller.supabase;
           const { data: isAdmin } = await admin.rpc("has_role", { _role: "admin" });
         }`,
      errors: [unchecked],
    },
    // auth.admin.* off a helper-object client (bootstrap-verified-users:50).
    {
      code: `async function f() {
           const admin = caller.supabase;
           const { data: listData } = await admin.auth.admin.listUsers({ perPage: 1000 });
         }`,
      errors: [unchecked],
    },
    // The qa-pipeline-test:502 shape: Promise.all over a helper-object client.
    // The rule's Promise.all handling was already correct -- it had simply never
    // been REACHED in these files, because the client was invisible.
    {
      code: `async function f() {
           const admin = caller.supabase;
           const [{ data: job }, { data: inv }] = await Promise.all([
             admin.from("jobs").select("quote_id").eq("id", jobId).single(),
             admin.from("invoices").select("job_id").eq("id", invoiceId).single(),
           ]);
         }`,
      errors: [unchecked, unchecked],
    },
    // A client this rule can only see as a parameter, under a name nobody would
    // think to add to CLIENT_NAME. The whole point of keying on the query shape.
    {
      code: `async function sync(pg) {
           const { data } = await pg.from("visits").select("id");
         }`,
      errors: [unchecked],
    },
    // The shared client re-exported through a cast in another module
    // (src/integrations/supabase/writable-views.ts). An ImportBinding has no
    // initializer to resolve, so before the shape test this was invisible too.
    {
      code: `import { supabaseWritableViews } from "@/integrations/supabase/writable-views";
         async function f() {
           const { data } = await supabaseWritableViews.from("user_roles").upsert({});
         }`,
      errors: [unchecked],
    },
  ],
});

console.log("no-unchecked-supabase-error: RuleTester OK -- syntactic path, no type service.");

// ── 2026-08-26 (IV): THE TYPE-AWARE CASES ───────────────────────────────────
//
// Everything above runs with NO type service, on purpose: every receiver in it
// is an undeclared global, so TypeScript answers `any`, every type verdict is
// "unknown", and the rule falls back to the syntactic tests. That block is the
// proof the FALLBACK still works -- which matters, because a cast
// (`(supabase as any).rpc(...)`, Leads.tsx:820) produces exactly that.
//
// This block is the other half: the same rule with real types behind it. The
// cases here cannot be written without a type service, and none of them can be
// decided by any amount of identifier-walking:
//   * a builder parked in a `let` -- THE FOURTH HOLE, which one keyword hid;
//   * a client under a name no enumeration would contain;
//   * the four standing FALSE POSITIVES, each of which the syntactic rule
//     reported and each of which is now answered by the type instead of by
//     another special case.
//
// RuleTester code is a virtual file, so it is given a real path inside
// eslint-rules/fixtures/ whose tsconfig.json includes exactly that path. See
// the header of that file.
const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const FIXTURE_FILE = path.join(FIXTURE_DIR, "file.ts");

const typedRuleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    ecmaVersion: 2022,
    sourceType: "module",
    parserOptions: {
      project: ["./tsconfig.json"],
      tsconfigRootDir: FIXTURE_DIR,
    },
  },
});

// ESLint's core RuleTester has no default filename, and typescript-eslint cannot
// place a file it cannot name inside a project. Every case therefore carries the
// fixture path.
const typed = (cases) =>
  cases.map((c) => (typeof c === "string" ? { code: c, filename: FIXTURE_FILE } : { ...c, filename: FIXTURE_FILE }));

// A client with REAL supabase-js types behind it. `createClient` without a
// Database generic is what every edge function in this repo writes, and it still
// yields PostgrestResponse* -- MEASURED on supabase/functions/reset-tech-passwords
// via the deno shims, which re-export these same .d.ts files.
const REAL_CLIENT = [
  'import { createClient } from "@supabase/supabase-js";',
  "const pgx = createClient('https://x.supabase.co', 'k');",
].join("\n");

typedRuleTester.run("no-unchecked-supabase-error (type-aware)", rule, {
  valid: typed([
    // The type says Supabase, and `error` is bound. Nothing to report.
    `${REAL_CLIENT}
     export async function f() { const { data, error } = await pgx.from("pools").select("id"); }`,

    // ── THE FOUR STANDING FALSE POSITIVES ───────────────────────────────────
    // Each of these was REPORTED by the syntactic rule (measured 2026-08-26 with
    // the pre-rewrite rule over the same probes). None of them is a Supabase
    // read, and none is silenced by a new special case: the awaited type simply
    // has no `error` on it, so `typeVerdict` answers "not-a-result".

    // (a) a hand-rolled builder reached through a property called `supabase`.
    `const config = { supabase: { from: (t: string) => ({ select: async () => ({ data: [] as unknown[] }) }) } };
     export async function f() { const { data } = await config.supabase.from("x").select(); }`,
    // (b) the same, under the even more client-like name `client`.
    `const holder = { client: { from: (t: string) => ({ select: async () => ({ data: [] as unknown[] }) }) } };
     export async function f() { const { data } = await holder.client.from("x").select(); }`,
    // (c) a CLASS with a static `from`. A ClassName is not a Variable def, so the
    // syntactic resolver could not see it at all and called it unprovable.
    `class Fake { static from(x: string) { return { select: async () => ({ data: [] as unknown[] }) }; } }
     export async function f() { const { data } = await Fake.from("x").select(); }`,
    // (d) knex. Note the asymmetry this closes: a `createClient` imported from a
    // non-supabase package was ALREADY rejected, while a plain identifier
    // imported from one was not. `npm:knex@3` does not resolve here (exactly as
    // it does not in a Deno function under tsc), so this one is decided by the
    // import specifier, not by the type -- both routes are covered.
    `// @ts-expect-error knex is not a dependency; the specifier is the point.
     import { knex } from "npm:knex@3";
     export async function f() { const { data } = await knex.from("users").select("id"); }`,

    // Somebody else's `{ data, error }`. react-query's QueryObserverResult is
    // this shape -- MEASURED on HomeDashboard.tsx:392 and :399 -- so "has two
    // properties" is NOT taken as proof on its own; the verdict is
    // "result-shaped" and the syntactic tests decide, which here means silence.
    `async function load(): Promise<{ data: number[]; error: Error | null }> { return { data: [], error: null }; }
     export async function f() { const { data } = await load(); }`,
  ]),

  invalid: typed([
    // ── THE FOURTH HOLE ─────────────────────────────────────────────────────
    // A builder parked in a `let`, which is how everybody writes one whose
    // filters are conditional. MEASURED before this rewrite: the `const`
    // spelling of this exact code flagged and the `let` spelling was SILENT,
    // with the canonical `supabase` name. Both live instances used `let`.
    {
      code: `${REAL_CLIENT}
        declare const companyId: string | null;
        export async function f() {
          let q = pgx.from("user_roles").select("user_id, role");
          if (companyId) q = q.eq("company_id", companyId);
          const { data: roles } = await q;
        }`,
      errors: [unchecked],
    },
    // The same shape in a `const` -- the case that always worked, kept so a
    // regression in either direction is visible.
    {
      code: `${REAL_CLIENT}
        export async function f() {
          const q = pgx.from("pools").select("id");
          const { data } = await q;
        }`,
      errors: [unchecked],
    },
    // A client under a name no enumeration would ever contain, passed in as a
    // parameter so there is no initializer to resolve either. The type decides.
    {
      code: `import type { SupabaseClient } from "@supabase/supabase-js";
        export async function sync(zz: SupabaseClient) {
          const { data } = await zz.from("visits").select("id");
        }`,
      errors: [unchecked],
    },
    // ── THE `.then()` REGRESSION THE TYPE SERVICE ITSELF CAUSED ─────────────
    // Switching type information on SILENCED this shape, and only a test caught
    // it. The rule reads the handler's parameter pattern to get the resolved
    // value type, which is right when the receiver is typed -- but when it is
    // `any` there is no contextual type, so TypeScript synthesises one FROM THE
    // PATTERN: `{ data: any }`. That has `data`, has no `error`, and therefore
    // read as a confident "not-a-result" about a chain it knew nothing about.
    // Both halves are pinned here: typed receiver, and untyped receiver.
    {
      code: `${REAL_CLIENT}
        pgx.from("tasks").select("id").then(({ data }) => data ?? []);`,
      errors: [unchecked],
    },
    {
      code: `declare const supabase: any;
        supabase.from("tasks").select("id").then(({ data }) => data ?? []);`,
      errors: [unchecked],
    },
    // `const { data } = await api.from("pools").select("id")` -- the case the
    // vitest suite used to assert as VALID on the strength of the NAME `api`.
    // A name proves nothing either way; what the code does is determined by what
    // `api` actually is. Here it is a receiver whose result carries `data` and
    // `error`: verdict "result-shaped", the shape test recognises the chain, and
    // the receiver is not provably anything else -- so it is reported. The
    // mirror image (a receiver whose result has no `error`) is case (a) above.
    {
      code: `declare const api: { from(t: string): { select(c: string): PromiseLike<{ data: unknown[] | null; error: { message: string } | null }> } };
        export async function f() { const { data } = await api.from("pools").select("id"); }`,
      errors: [unchecked],
    },
  ]),
});

console.log("no-unchecked-supabase-error: RuleTester OK -- type-aware path (4 false positives answered by type, `let` hole closed).");

// ── SCOPE, not just behaviour ────────────────────────────────────────────────
//
// Everything above proves the rule REPORTS the right things. None of it proves
// the rule is ever POINTED at the money paths, and on 2026-08-26 it was not:
// eslint.config.js scoped it to `files: ["src/**/*.{ts,tsx}"]`, so on
// stripe-webhook, manage-invoices, client-portal and collect-deposit it did not
// merely miss a syntactic form -- IT NEVER EXECUTED. A fixture with three
// unchecked destructures under supabase/functions reported FLAGGED LINES = NONE
// while every RuleTester case here passed.
//
// That is the failure this whole file exists to catch, and the cases above are
// structurally incapable of catching it: they feed source to the rule directly
// and never consult the config. So ask the real config which rules it would
// apply to a real path. Deleting the directory from the config's `files` now
// fails here instead of going quiet.
const REQUIRED_SCOPE = [
  "supabase/functions/manage-invoices/index.ts",
  "supabase/functions/stripe-webhook/index.ts",
  "supabase/functions/client-portal/index.ts",
  "supabase/functions/collect-deposit/index.ts",
  "src/pages/InvoiceCreate.tsx",
];
const RULE_ID = "swimdata/no-unchecked-supabase-error";

// fileURLToPath, not `url.pathname` -- the repo path contains a space, which
// pathname hands back percent-encoded, and ESLint then reports the flat config
// as missing rather than as out of scope. A self-test that fails for a reason
// unrelated to what it tests is a self-test that gets deleted.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const eslint = new ESLint({ cwd: ROOT });
const unscoped = [];
// ── 2026-08-26 (IV): scope now means TWO things ─────────────────────────────
// The rule being an error on a path is no longer enough. Its primary test is
// the TYPE of the awaited result, and with no type service configured for that
// path it silently falls back to the syntactic tests that four adversarial
// passes have already defeated -- with every fixture in this file still green,
// because they are all written against `any`-typed globals on purpose. So the
// real config is asked for BOTH: severity, and a type service (an explicit
// `project`, or `projectService`). Deleting the parserOptions blocks from
// eslint.config.js now fails HERE.
const untyped = [];
for (const file of REQUIRED_SCOPE) {
  const config = await eslint.calculateConfigForFile(file);
  const entry = config?.rules?.[RULE_ID];
  const severity = Array.isArray(entry) ? entry[0] : entry;
  if (severity !== 2 && severity !== "error") unscoped.push(`${file} -> ${JSON.stringify(entry ?? null)}`);
  const parserOptions = config?.languageOptions?.parserOptions ?? {};
  const project = parserOptions.project;
  const hasProject = Array.isArray(project) ? project.length > 0 : Boolean(project);
  if (!hasProject && !parserOptions.projectService) {
    untyped.push(`${file} -> parserOptions ${JSON.stringify(parserOptions)}`);
  }
}
if (untyped.length) {
  console.error(
    `no-unchecked-supabase-error: TYPE-SERVICE SCOPE FAILURE -- no tsconfig is wired up for\n` +
      `${untyped.length} path(s) the rule runs on:\n` +
      untyped.map((u) => `  ${u}`).join("\n") +
      `\n\nWithout a type service the rule cannot ask what the awaited value IS, and quietly reverts to\n` +
      `identifying the CLIENT by name -- the premise that has now failed four times. Restore the\n` +
      `parserOptions blocks in eslint.config.js (tsconfig.app.json for src, tsconfig.functions.json\n` +
      `for supabase/functions).`,
  );
  process.exit(1);
}
if (unscoped.length) {
  console.error(
    `no-unchecked-supabase-error: SCOPE FAILURE -- ${RULE_ID} is not an error on ${unscoped.length} path(s)\n` +
      unscoped.map((u) => `  ${u}`).join("\n") +
      `\n\nThe rule can be perfect and still protect nothing if eslint.config.js does not point it\n` +
      `at these files. Restore the directory in the GUARD 2 block's \`files\` list.`,
  );
  process.exit(1);
}
console.log(
  `no-unchecked-supabase-error: scope OK (${RULE_ID} = error, with a type service, on ${REQUIRED_SCOPE.length} money/app paths).`,
);

// ── THE CENSUS: can the rule still SEE every client in this tree? ────────────
//
// Scope and behaviour are now both covered. Neither catches the failure that
// has now happened THREE times: the rule runs, every fixture passes, and it
// reports nothing on real code because it cannot RESOLVE the client.
//   1. scoped to src/ only          -> never executed on the money paths
//   2. `const admin = createClient()` -> root identifier not in CLIENT_NAME
//   3. `const admin = caller.supabase` -> init is a MemberExpression
// Each was found by an adversarial pass, not by this file. Fixture-based tests
// structurally cannot find #2 or #3: a fixture only proves the rule sees a
// spelling somebody already thought of.
//
// So this block asks a question that does not depend on anybody thinking of the
// spelling first. It walks the rule's REAL scope with the SHAPE test alone --
// `<anything>.from(...).select|insert|update|upsert|delete(...)`, `.rpc("...")`,
// `.storage.from(...)`, `.auth....`, `.functions.invoke(...)`, destructured into
// a pattern that binds a PostgREST result key -- and fails if ANY such site is
// one the rule's client resolver silenced.
//
// The shape test needs no names, no imports and no type information, so a new
// way of spelling a client cannot hide from it. When somebody writes
// `const admin = getServiceClient()` next month, `npm run verify` goes red HERE,
// naming the file, the line and the receiver -- instead of the gap waiting for a
// fourth adversarial pass.
//
// Measured 2026-08-26: 976 shape-recognised Supabase call sites across src/** and
// supabase/functions/**, 0 of them invisible to the client resolver. Proven to
// fail: a probe file holding `const admin = getServiceClient(); const { data } =
// await admin.from("invoices").select("id")` turned this red with
// "supabase/functions/_census_probe.ts:4  table chain on `admin`".
//
// IF THIS FAILS, the fix is to teach the resolver the new spelling
// (clientOriginRuledOut / CLIENT_NAME / isCreateClientCall in the rule). If the
// site genuinely is NOT a Supabase client, add it to KNOWN_NOT_SUPABASE below
// with a reason. That list is a statement about four or five lines of code, not
// a baseline of violations: it must never be used to absorb a client the rule
// stopped resolving.
const KNOWN_NOT_SUPABASE = [
  // e.g. "src/lib/queryBuilder.ts:42" -- a home-grown builder that happens to
  // spell .from(...).select(...). EMPTY TODAY; keep it that way if you can.
];

// ── 2026-08-26 (IV): the census now measures the TYPE verdict too ───────────
//
// The rule's primary test is no longer syntactic, so a census that only asked
// the syntactic question would go green while the type test quietly stopped
// covering anything -- the same shape of failure, one layer up. Three numbers
// are collected now, over the same sites:
//
//   shapeSites   sites the query-shape test recognises. Floor below.
//   typedSites   of those, the ones where TypeScript gave a DECIDABLE answer
//                ("supabase" / "result-shaped" / "not-a-result", i.e. not
//                "unknown"). The floor on this is what fails if the
//                parserOptions wiring in eslint.config.js is deleted, if a
//                tsconfig stops covering a directory, or if the Deno shims
//                stop resolving supabase-js -- every one of which would
//                silently turn the type-aware rule back into the syntactic one
//                while every fixture above still passed.
//   silenced     sites the shape test recognises but the TYPE verdict calls
//                "not-a-result". That verdict OVERRIDES the syntactic tests in
//                the rule, so each one is a site the rule can never report on.
//                It is the NEW way coverage can be lost, and it is named here
//                by file and line instead of waiting for a fifth adversarial
//                pass.
let shapeSites = 0;
let typedSites = 0;
const invisible = [];
const silenced = [];

/** Mirrors the rule's own visitor set, so the census sees the same sites. */
const censusRule = {
  meta: { type: "problem", schema: [], messages: { invisible: "{{detail}}" } },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const scopeOf = (node) => (sourceCode.getScope ? sourceCode.getScope(node) : context.getScope());
    const typed = typeServicesOf(context);

    // typeNode defaults to the pattern (which types as the value being
    // destructured). Passing null instead means "TypeScript cannot see this" --
    // see the .then() visitor below and typeIsUnresolved in the rule.
    function inspect(pattern, expression, node, typeNode = pattern) {
      if (!pattern || pattern.type !== "ObjectPattern") return;
      const shape = analyzePostgrestChain(expression);
      if (!shape || !bindsResultKey(pattern)) return;
      shapeSites += 1;
      const receiver = shape.clientNode ? sourceCode.getText(shape.clientNode).slice(0, 80) : "<unknown>";
      const verdict = typeVerdict(typed, typeNode);
      if (verdict !== "unknown") typedSites += 1;
      if (verdict === "not-a-result") {
        context.report({
          node,
          messageId: "invisible",
          data: { detail: `TYPE SILENCED: ${shape.kind} chain on \`${receiver}\`` },
        });
        return;
      }
      // Either resolver seeing it is enough: the type test covers spellings the
      // syntactic resolver cannot see, which is the entire point of it.
      if (verdict === "supabase") return;
      if (isSupabaseExpression(expression, scopeOf(node))) return;
      context.report({
        node,
        messageId: "invisible",
        data: { detail: `${shape.kind} chain on \`${receiver}\`` },
      });
    }

    return {
      VariableDeclarator(node) {
        if (!node.init || node.init.type !== "AwaitExpression") return;
        inspect(node.id, node.init.argument, node.id);
        const combinator = asPromiseCombinator(node.init.argument);
        if (!combinator || node.id.type !== "ArrayPattern") return;
        node.id.elements.forEach((element, index) => {
          if (!element || element.type === "RestElement") return;
          const promise = combinator.elements[index];
          if (!promise) return;
          if (combinator.method === "allSettled") {
            const inner = settledValuePattern(element);
            if (inner) inspect(inner, promise, inner);
            return;
          }
          inspect(element, promise, element);
        });
      },
      AssignmentExpression(node) {
        if (node.right?.type !== "AwaitExpression") return;
        // The AwaitExpression, not the pattern: `({ data } = ...)` is an
        // ObjectLiteralExpression to TypeScript and would type as itself.
        inspect(node.left, node.right.argument, node.left, node.right);
      },
      "CallExpression > MemberExpression[property.name='then']"(node) {
        const handler = node.parent.arguments[0];
        if (!handler) return;
        if (handler.type !== "ArrowFunctionExpression" && handler.type !== "FunctionExpression") return;
        // A handler parameter only has a trustworthy type when the RECEIVER has
        // one; otherwise TypeScript synthesises `{ data: any }` from the pattern
        // itself and the type test would rule out a chain it knows nothing about.
        const seen = typeIsUnresolved(typed, node.object) ? null : handler.params[0];
        inspect(handler.params[0], node.object, handler.params[0], seen);
      },
    };
  },
};

// The source files carry `eslint-disable` comments naming rules this one-rule
// config does not load; without reportUnusedDisableDirectives off, ESLint
// reports each of them and the census drowns in unrelated messages.
const censusBlock = (files, project) => ({
  files,
  linterOptions: { reportUnusedDisableDirectives: "off" },
  languageOptions: {
    parser: tseslint.parser,
    ecmaVersion: 2022,
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true }, project: [project], tsconfigRootDir: ROOT },
  },
  plugins: { census: { rules: { visible: censusRule } } },
  rules: { "census/visible": "error" },
});

const censusEslint = new ESLint({
  cwd: ROOT,
  // Deliberately NOT the project config: this pass runs one rule over the same
  // paths, so it cannot be slowed down or silenced by anything else in there.
  // It DOES mirror the real config's two type-service projects, because the
  // type verdict is the rule's primary test now and a census running without
  // one would be measuring a different rule than the one that ships.
  overrideConfigFile: true,
  overrideConfig: [
    censusBlock(["src/**/*.ts", "src/**/*.tsx"], "./tsconfig.app.json"),
    censusBlock(["supabase/functions/**/*.ts", "supabase/functions/**/*.tsx"], "./tsconfig.functions.json"),
  ],
});

// The same two globs eslint.config.js scopes the rule to. If they drift apart
// the count floor below is what notices.
const censusResults = await censusEslint.lintFiles([
  "src/**/*.ts",
  "src/**/*.tsx",
  "supabase/functions/**/*.ts",
  "supabase/functions/**/*.tsx",
]);
for (const result of censusResults) {
  const rel = path.relative(ROOT, result.filePath).split(path.sep).join("/");
  for (const message of result.messages) {
    // Only this pass's own findings. Anything else ESLint has to say about
    // these files (unknown rule names in disable comments, and so on) is not
    // what the census is measuring.
    if (message.ruleId !== "census/visible") continue;
    const site = `${rel}:${message.line}`;
    if (KNOWN_NOT_SUPABASE.includes(site)) continue;
    if (message.message.startsWith("TYPE SILENCED")) silenced.push(`${site}  ${message.message}`);
    else invisible.push(`${site}  ${message.message}`);
  }
}

// A census that finds nothing to census is a census that stopped running --
// exactly the shape of failure this file exists to catch. Nearly a thousand sites were
// measured on 2026-08-26 (976); the floor is set well below that so ordinary churn
// does not trip it, and well above zero so a broken glob does.
const SHAPE_SITE_FLOOR = 400;
if (shapeSites < SHAPE_SITE_FLOOR) {
  console.error(
    `no-unchecked-supabase-error: CENSUS FAILURE -- only ${shapeSites} Supabase call sites found in\n` +
      `src/** and supabase/functions/** (expected at least ${SHAPE_SITE_FLOOR}). The census is not\n` +
      `looking at the codebase any more: check the globs above and that ESLint still parses these files.`,
  );
  process.exit(1);
}
// TYPE-SERVICE LIVENESS. Everything above still passes with the type service
// switched off -- the rule degrades to the syntactic path BY DESIGN, so no
// fixture can notice. That is exactly why this floor exists: it is the only
// check that fails when the parserOptions blocks in eslint.config.js are
// deleted, when a tsconfig stops covering a directory, or when
// scripts/typecheck/deno-shims.d.ts stops resolving supabase-js and every edge
// function's client silently becomes `any`. The live number is printed on the
// OK line below; the floor sits well under it so churn does not trip it, and
// far enough above zero that losing either project does.
const TYPED_SITE_FLOOR = 600;
if (typedSites < TYPED_SITE_FLOOR) {
  console.error(
    `no-unchecked-supabase-error: TYPE-SERVICE FAILURE -- TypeScript could only decide ${typedSites}` +
      ` of ${shapeSites} Supabase call sites (expected at least ${TYPED_SITE_FLOOR}).\n` +
      `The rule's PRIMARY test is the TYPE of the awaited result. With no type information it falls\n` +
      `back to the syntactic tests -- the guard four adversarial passes have already defeated.\n\n` +
      `Check, in this order: the two parserOptions blocks in eslint.config.js; that tsconfig.app.json\n` +
      `still includes src and tsconfig.functions.json still includes supabase/functions; and that\n` +
      `scripts/typecheck/deno-shims.d.ts still declares the npm:/esm.sh supabase-js specifiers.`,
  );
  process.exit(1);
}
if (silenced.length) {
  console.error(
    `no-unchecked-supabase-error: CENSUS FAILURE -- ${silenced.length} Supabase-SHAPED call site(s)\n` +
      `whose TYPE says they are not a result, out of ${shapeSites} found:\n` +
      silenced.map((i) => `  ${i}`).join("\n") +
      `\n\nA not-a-result verdict OVERRIDES the syntactic tests, so the rule can never report these\n` +
      `however they destructure. Either the type genuinely is not a Supabase response -- in which\n` +
      `case list the site in KNOWN_NOT_SUPABASE above WITH A REASON -- or the type test has stopped\n` +
      `recognising a response shape, which is coverage loss and belongs in verdictOfType.`,
  );
  process.exit(1);
}
if (invisible.length) {
  console.error(
    `no-unchecked-supabase-error: CENSUS FAILURE -- ${invisible.length} Supabase call site(s) the rule\n` +
      `cannot resolve a client for, out of ${shapeSites} found:\n` +
      invisible.map((i) => `  ${i}`).join("\n") +
      `\n\nThe query shape says these ARE Supabase reads; the rule's client resolver disagrees, so it is\n` +
      `SILENT on them however they destructure. That is the same failure as 2026-08-26 I/II/III.\n` +
      `Teach the resolver the new spelling -- do NOT let it stay invisible.`,
  );
  process.exit(1);
}
console.log(
  `no-unchecked-supabase-error: census OK (${shapeSites} Supabase call sites in scope, ${typedSites}` +
    ` of them decided by TypeScript, 0 invisible to the client resolver, 0 silenced by a type verdict).`,
);
