import path from "node:path";
import { fileURLToPath } from "node:url";
import { RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import rule from "../../eslint-rules/no-unchecked-supabase-error.js";

// The `invalid` cases below are the real defect shapes this guard exists for —
// InvoiceCreate's link read, archive-customer's invoke, poolie-ai's rpc. If one
// of them ever stops reporting, the guard has gone quiet without being removed,
// which is worse than not having it.
//
// ── WHY THIS FILE IS NOW IN `npm run verify` ────────────────────────────────
//
// It was not. `verify` ran schema:audit:selftest && schema:audit &&
// lint:rules:test && typecheck && typecheck:functions && lint:ci — six steps,
// none of them vitest. So on 2026-08-26 all six exited 0 while `npx vitest run`
// was RED at 1 failed / 102 passed, and the failing assertion was this file's:
// the guard's own contract test. A guard whose green signal does not include its
// own test suite is the same class of problem as the four blind spots the rule
// itself has had. `npm test` is now a step in `verify`.
//
// ── AND WHY IT IS TYPE-AWARE ────────────────────────────────────────────────
//
// The failing assertion was `const { data } = await api.from("pools").select("id")`
// asserted as VALID. That assertion was the thing that was wrong, and it was
// wrong in an instructive way: it judged the code by the NAME `api`. A name
// proves nothing in either direction — which is the whole reason the rule stopped
// identifying the client and started identifying the RESULT TYPE. So the case is
// split in two below, and each half is decided by what `api` actually is.
//
// RuleTester code is a virtual file and typescript-eslint cannot type a file it
// cannot place in a project, so every case is given the real fixture path
// eslint-rules/fixtures/file.ts, whose tsconfig.json includes exactly that path.
// ── AND WHY IT SETS TSESTREE_SINGLE_RUN ─────────────────────────────────────
//
// typescript-eslint decides whether it is doing a one-shot lint or serving an
// editor, and in one-shot mode it builds the program differently. It INFERS
// that mode, and one of the things it infers it from is `process.env.CI`. So
// on GitHub Actions, where CI=true is always set, the RuleTester's virtual
// file stopped being placed in a program at all: no type service, every
// type-aware case decided on syntax alone, and the `api`-with-no-`error` case
// below -- valid precisely BECAUSE its type says it is not a Supabase result
// -- was reported. The suite was green on every developer machine and red on
// every push, which is the worst shape a guard can have.
//
// TSESTREE_SINGLE_RUN is typescript-eslint's own switch for this. Setting it
// here rather than in the workflow keeps the requirement with the thing that
// requires it, so running the file any other way behaves the same.
//
// The two halves of the `api` case are already the check on this: if the type
// service is ever missing again, the valid half fails. Do not "fix" that by
// deleting the case.
process.env.TSESTREE_SINGLE_RUN = "false";

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "eslint-rules", "fixtures");
const FIXTURE_FILE = path.join(FIXTURE_DIR, "file.ts");

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: "module",
    parserOptions: { project: ["./tsconfig.json"], tsconfigRootDir: FIXTURE_DIR },
  },
});

const error = [{ messageId: "unchecked" }];

/** ESLint's core RuleTester has no default filename; the type service needs one. */
const at = (cases: unknown[]) =>
  cases.map((c) =>
    typeof c === "string" ? { code: c, filename: FIXTURE_FILE } : { ...(c as object), filename: FIXTURE_FILE },
  ) as never;

ruleTester.run("no-unchecked-supabase-error", rule as never, {
  valid: at([
    // `error` bound and actually inspected.
    `const { data, error } = await supabase.from("pools").select("id"); if (error) throw error;`,
    // Aliased error still counts as bound.
    `const { data, error: linkErr } = await supabase.from("invoice_locations").select("property_id");`,
    // A rest element captures `error`, so the caller can still see it.
    `const { data, ...rest } = await supabase.from("pools").select("id");`,
    // error-only destructure (writes) — nothing to mistake for "no rows".
    `const { error } = await supabase.from("pools").update({ active: false }).eq("id", id);`,
    // Not Supabase at all: the rule must stay off ordinary destructuring.
    `const { data } = await fetch("/x").then((r) => r.json());`,
    `const { data } = useQuery({ queryKey: ["x"] });`,
    `const { data } = { data: 1 };`,
    `const { length } = await Promise.all(items.map(async (n) => n));`,
    // HALF ONE of the old `api` case. `api` here yields a result with NO `error`
    // on it, so it cannot be a PostgREST/auth/storage/functions response however
    // much the chain looks like one. The type says "not-a-result" and that
    // OVERRIDES the syntactic tests — this is the shape (a hand-rolled builder)
    // that the pre-2026-08-26(IV) rule reported as a false positive.
    `declare const api: { from(t: string): { select(c: string): PromiseLike<{ data: unknown[] }> } };
     const { data } = await api.from("pools").select("id");`,
  ]),
  invalid: at([
    // InvoiceCreate: link read whose empty result drives a delete-all save path.
    {
      code: `const { data } = await supabase.from("invoice_locations").select("location_id").eq("invoice_id", id);`,
      errors: error,
    },
    // Aliased data binding hides the shape but not the bug.
    {
      code: `const { data: rows } = await supabase.from("visits").select("location_id");`,
      errors: error,
    },
    { code: `const { data } = await supabase.rpc("pools_uninvoiced_this_month");`, errors: error },
    // archive-customer: the cascade is skipped when this 400s unnoticed.
    {
      code: `const { data } = await supabase.functions.invoke("archive-customer", { body: { ids } });`,
      errors: error,
    },
    { code: `const { data } = await supabase.storage.from("photos").list("x");`, errors: error },
    { code: `const { data } = await supabase.auth.getUser();`, errors: error },
    { code: `const { data, count } = await supabase.from("pools").select("id", { count: "exact" });`, errors: error },
    // Builder parked in a local before the await.
    {
      code: `const q = supabase.from("tasks").select("location_id"); const { data } = await q;`,
      errors: error,
    },
    // THE FOURTH BLIND SPOT: the identical builder parked in a `let`. Measured on
    // 2026-08-26 with the pre-rewrite rule: the `const` line above FLAGGED and
    // this one was SILENT, on the canonical `supabase` name. One keyword turned
    // the guard off, and `let` is the idiomatic spelling whenever a filter is
    // conditional — which is why both live instances of the defect used it.
    {
      code: `let q = supabase.from("pools").select("id"); if (companyId) q = q.eq("company_id", companyId); const { data } = await q;`,
      errors: error,
    },
    // The .then() form of the same mistake.
    {
      code: `supabase.from("tasks").select("id").then(({ data }) => data ?? []);`,
      errors: error,
    },
    // Re-assignment rather than declaration.
    {
      code: `let data; ({ data } = await supabase.from("pools").select("id"));`,
      errors: error,
    },
    // HALF TWO of the old `api` case, and the reason the old assertion was wrong.
    // Same chain, same name, but this `api` really does hand back `{ data, error }`
    // — so discarding `error` here is exactly the defect the rule exists for. The
    // name `api` was never evidence either way; the result type is.
    {
      code: `declare const api: { from(t: string): { select(c: string): PromiseLike<{ data: unknown[] | null; error: { message: string } | null }> } };
     const { data } = await api.from("pools").select("id");`,
      errors: error,
    },
  ]),
});
