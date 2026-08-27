# The guards — what each one actually checks

`npm run verify` is the gate. It is six steps, and this file says **precisely
what each one can and cannot see**, because the expensive failure in this
repository has never been a red build — it has been a green one.

Two green-but-blind states were measured and fixed on **2026-08-26**:

- `npm run verify` passed while **16** violations of
  `swimdata/no-unchecked-supabase-error` stood in the tree, because the lint
  baseline was two bare totals and a fixed `any` could pay for a new unchecked
  Supabase result.
- `npm run typecheck` covered **zero** files under `supabase/functions/`.
  A `const DELIBERATE_TYPE_ERROR: number = "not a number";` inserted into
  `send-visit-report/index.ts` exited 0. The same line in `src/` exited 2.

```
npm run verify
  1. schema:audit:selftest    fixtures prove the audit still matches
  2. schema:audit             columns/tables/enums inside PostgREST strings
  3. lint:rules:test          fixtures prove the custom eslint rule still matches
  4. typecheck                tsc -b   →  src/ and vite.config.ts ONLY
  5. typecheck:functions      tsc -p tsconfig.functions.json  →  supabase/functions/
  6. lint:ci                  the lint ratchet, per file per rule
```

---

## 1 & 2. `schema:audit` — the only thing that reads inside a select string

`tsc` sees a PostgREST select string as an opaque `string`. A query naming a
column that does not exist typechecks cleanly and 42703s at runtime. This audit
parses the strings and checks them against the generated types.

**Baseline: `scripts/schema-audit/baseline.json`.** Keys are
`file::CODE::detail` mapped to **a count**. The count is load-bearing. Until
2026-08-26 the file was a flat array with no count, so a second unresolvable
site in an already-listed file hid behind the first — **47 entries covering 55
findings, 8 invisible.** Proven at the time: a new unresolvable write added to
`Index.tsx` (already listed) exited 0 while the baselined total quietly went
55 → 56; the same insert in `CollectDeposit.tsx` (not listed) correctly exited 1.

Regenerate with `npm run schema:baseline`. It is **shrink-only**: it refuses to
write a baseline where any key grew, and names the keys. `--allow-growth` pins
them and prints what it pinned. An unresolvable site is a place this audit is
**blind**, and several of the 55 are money paths — `manage-invoices`
`invoice_line_items` inserts, `QuoteCreate`/`QuoteDetail` `quote_line_items`,
several `visits` inserts. Shrink this file; do not grow it.

**Cannot see:** anything at runtime, RLS, whether the data is right.

## 3 & 6. `lint:ci` — the ratchet, and the one rule with a floor

`swimdata/no-unchecked-supabase-error` is the money rule. A Supabase result
destructured without `error` turns a failed query into `data: null`; `?? []`
turns that into an empty array; an empty array is indistinguishable from "this
tenant has no rows" — and then something subtracts from it, deletes based on it,
or prices from it.

That rule has a **hard floor of zero** (`ZERO_TOLERANCE` in
`scripts/lint-ratchet.mjs`). It is never written to the baseline, so there is
nothing a baseline rewrite can absorb and no amount of unrelated cleanup buys a
single violation of it.

Every other rule is ratcheted **per file, per rule, with a count**
(`scripts/lint-baseline.json`):

- a key going **up** fails, and the message names the file and the rule;
- a key going **down never fails**, so nobody is forced to rewrite the baseline
  — each rewrite of the old totals-only baseline re-pinned whatever mix existed
  at that instant and could absorb a live defect;
- counts are **not fungible between rules**: fixing an `any` can never pay for a
  new unchecked Supabase result;
- keys carry **no line numbers**, on purpose. Line keys would flag every edit
  above a violation as a regression, and a guard that cries wolf on every diff
  gets switched off within a week.

`npm run lint:baseline` is shrink-only; `-- --allow-growth` pins new violations
and prints them. A file **rename** shows up as new keys, and is the one
legitimate reason to use it.

The rule itself understands four shapes, and `npm run lint:rules:test`
(`eslint-rules/no-unchecked-supabase-error.test.mjs`) has a fixture for each:

```
const { data, error } = await supabase.from(...)             single await
supabase.from(...).then(({ data, error }) => ...)            then form
const [{ data, error }] = await Promise.all([supabase...])   array destructuring   ← added 2026-08-26
const [{ value: { data, error } }] = await Promise.allSettled([...])
```

The `Promise.all` shape is how the dashboards batch their reads and the rule saw
**none** of it: an AST pass measured 8 sites and 39 unchecked results, and
`npx eslint src/pages/HomeDashboard.tsx` reported **0 errors** on a file with 16.

It deliberately stays silent where it cannot prove anything — a `Promise.all` of
non-Supabase promises, an argument that is not an array literal
(`Promise.all(updates)`), a spread inside the literal, a result array passed
somewhere whole. **False positives are the failure mode for a lint rule**: one
that flags correct code gets disabled within a week and then protects nothing.

**Cannot see:** whether a query names a real column (that is `schema:audit`), or
whether a type is honest (that is `typecheck`).

## 4. `typecheck` — `src/` and `vite.config.ts`, and nothing else

`tsc -b` builds `tsconfig.app.json` (`include: ["src"]`) and
`tsconfig.node.json` (`include: ["vite.config.ts"]`). That is the whole scope.
If you ever see this step pass in under a couple of seconds, suspect the script
has been reverted to `tsc -p tsconfig.json`, which compiles **zero** files
against a `"files": []` config and exits 0 unconditionally. `.github/workflows/ci.yml`
asserts the `tsc -b` flag for exactly that reason.

**"typecheck errors=0" is a weaker statement than it sounds.**
`tsconfig.app.json` sets `strict: false`, `strictNullChecks: false`,
`noImplicitAny: false`. The `data: null` half of the Supabase bug class is
therefore **not type-detectable even inside `src/`** — that is what the eslint
rule is for.

Measured 2026-08-26: turning `strictNullChecks` on for `src/` produces **90
errors across 23 files**, not thousands, and 24 of the 90 are in one file
(`src/pages/settings/BusinessProfilesTab.tsx`). That is a realistic flip. See
`scripts/typecheck/README.md`.

## 5. `typecheck:functions` — `supabase/functions/`

New on 2026-08-26; before it, this directory had **no type coverage of any
kind** and `schema:audit` was the only guard that reached it. Deno is not
installed here and is not a dependency, so this runs plain `tsc` against
`tsconfig.functions.json` with the Deno global and the remote `https://` / `npm:`
specifiers declared in `scripts/typecheck/deno-shims.d.ts`.

Its first run found four uses of a bare `stripe` identifier that does not exist
in `supabase/functions/stripe-webhook/index.ts`.

Read `scripts/typecheck/README.md` for exactly what it types for real (the
Supabase client, React, zod) and what it does not (Stripe, deno.land std).
