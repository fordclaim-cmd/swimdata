# Schema audit (GUARD 1)

`npx tsc --noEmit` exits 0 on `.from("visits").select("location_id")`. A
PostgREST select string is an opaque `string` to the compiler, so a query naming
a column that does not exist typechecks cleanly and 42703s only at runtime. A
clean typecheck has never been evidence that a query is valid.

Every defect this exists to catch is one bug wearing different clothes:

```
a query fails or truncates -> the error is discarded -> empty reads as "no data"
-> something downstream SUBTRACTS FROM or DELETES BASED ON that empty set
```

`eslint swimdata/no-unchecked-supabase-error` (GUARD 2) covers the middle link.
This covers the first one: it validates the query itself.

## Running it

```
npm run schema:audit            # what CI runs; exits 1 on any finding
npm run schema:audit:selftest   # proves the audit still works, on fixtures
npm run verify                  # selftest + audit + typecheck + lint
npm run schema:oracle:check     # asserts types.ts still matches the live DB
```

## What it checks

Across every `.ts`/`.tsx` under `src/` and `supabase/functions/`:

- `.select()` columns, including inside embedded resources, through aliases,
  `!inner`/`!left`, FK-constraint and FK-column embed spellings, `...spreads`,
  `::casts`, and `->>` JSON paths.
- Columns named in `.eq()`, `.in()`, `.order()`, `.not()`, `.filter()`,
  `.match()` and `.or()` — including dotted paths through embeds and
  `{ referencedTable }`. One real bug had an invalid column in both the select
  and the filter.
- `.insert()` / `.update()` / `.upsert()` payload keys and `onConflict` columns.
  A prior audit found 57 write-side divergences *after* the read side came back
  clean, so the write side is not optional.
- **Enum values**, not just columns. `.eq("status", "client")` on `customers`
  returns 22P02 because the enum is `(lead, active, archived)`. That is not a
  column error, so a column-only checker misses it — and it caused a real
  "0 customers" screen on a 1503-customer tenant.
- Table names, view names, and `.rpc()` function names.

It resolves the shapes that hide a query, because each of them concealed a real
bug: select strings held in a **constant**, built by **template literal**
(`` `id, ${FIELDS.join(", ")}` `` — the equipment defect was visible no other
way), assembled by **concatenation**, chosen by a **ternary** (both branches are
validated), and filters applied to a **builder variable** after the chain broke
(`let q = supabase.from(...); q = q.eq(...)`).

Constants resolve per file *and per lexical scope*. Resolving them globally
mis-attributes values — many files declare their own `const cols = "..."`, and a
single file routinely declares `const payload = {...}` in several sibling
handlers. Getting this wrong produced 34 phantom failures on the first run.

## Findings that are not errors

`U_*` findings mark queries the audit **could not check** — a dynamic table
name, a select string built from a function argument, an opaque write payload.
They are reported rather than skipped, because an unchecked query that prints
nothing is indistinguishable from a validated one.

The existing ones are recorded in `baseline.json` so that only *new* blindness
breaks the build. Shrink that file; never grow it. To re-record it after
deliberately removing entries:

```
npm run schema:audit -- --update-baseline
```

`--strict` ignores the baseline and fails on every unchecked query.

## The oracle, and why it has its own check

The audit reads `src/integrations/supabase/types.ts`. That file is committed and
needs no credentials, so it can gate every PR including from forks.

The cost is that it can drift. It was measured stale for two tables on
2026-08-25 and produced four phantom failures. A stale oracle weakens the guard
in *both* directions — it invents failures and it stops seeing real ones — so
`scripts/schema-oracle-freshness.mjs` makes staleness a failure of its own,
comparing the committed types against freshly generated ones relation by
relation, column by column, and enum value by enum value. It runs on a schedule
rather than on push, because drift arrives with a migration, not with a commit,
and it needs a secret, which a fork PR cannot have.
