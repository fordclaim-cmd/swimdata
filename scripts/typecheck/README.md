# `npm run typecheck:functions` — the real scope

## The hole this closes

`npm run typecheck` is `tsc -b`. It builds `tsconfig.app.json`
(`include: ["src"]`) and `tsconfig.node.json` (`include: ["vite.config.ts"]`).
Neither names `supabase/functions`. **Proven, 2026-08-26:**

| where | line inserted | `npm run typecheck` |
|---|---|---|
| `supabase/functions/send-visit-report/index.ts` | `const DELIBERATE_TYPE_ERROR: number = "not a number";` | **exit 0, no diagnostic** |
| `src/lib/route-changes.ts` | identical line | exit 2 |

So `stripe-webhook`, `manage-invoices`, `client-portal` and `collect-deposit` —
every money path in this product — had zero type coverage, and `npm run
schema:audit` was the only guard reaching them at all.

## Why `tsc` and not `deno check`

Deno is not installed on this machine and is not a dependency of this repository.
A guard that only runs where a particular binary happens to exist is a guard
nobody runs before pushing, the numbers diverge between laptop and runner, and
then somebody deletes the job. This uses the TypeScript already in
`node_modules`, so it runs identically everywhere.

The cost is that `tsc` cannot fetch a URL import and does not know the `Deno`
global. `deno-shims.d.ts` supplies both.

## What it checks for real

- **Every function's own code.** Wrong argument counts, arithmetic on a string,
  a misspelled local, an object literal that does not match a declared type, a
  branch whose return type is wrong. This is what found the four uses of a bare
  `stripe` identifier that does not exist in `stripe-webhook/index.ts`.
- **The Supabase client, genuinely.** The `https://esm.sh/@supabase/supabase-js@…`
  and `npm:@supabase/supabase-js@…` specifiers re-export the real `.d.ts` from
  `node_modules`, so `.from().select()` chains are checked exactly as in `src/`.
- **React and zod**, same trick.

## What it does NOT check — do not read "typecheck passed" as more than this

- **Stripe is `any`.** The server-side `stripe` package is not a dependency of
  this repo (only `@stripe/stripe-js` and `@stripe/react-stripe-js`, the browser
  halves), so there is nothing to borrow. `deno-shims.d.ts` declares exactly the
  `Stripe.*` type names the functions reference, all aliased to `any`. Every
  Stripe API call in every money path is therefore **unchecked**.
  *Fix available:* add `stripe` as a devDependency and replace that block with
  `export * from "stripe"`. One line of `package.json` plus a lockfile update,
  and every money path gets real Stripe types. Not done here because adding a
  dependency is the owner's call.
- **`deno.land/std` is loosely declared** — `serve` and the assert helpers have
  hand-written signatures, not the real ones.
- **PostgREST select strings.** Nothing `tsc` does will ever see inside one.
  That is `npm run schema:audit`, and it is the only guard that can.
- **Null-ness.** `strict` and `strictNullChecks` are `false` here, matched to
  `tsconfig.app.json` deliberately: turning strictness *up* only in the edge
  functions would make this job red on day one for reasons unrelated to the
  defects it exists to catch, and a job that is red for unrelated reasons is a
  job nobody reads.

## Adding a new remote import

There is deliberately **no** wildcard `declare module "https://*"`. A wildcard
would make every future remote import silently `any` — a guard reporting success
without having checked, which is the exact shape of failure this repository keeps
paying for. A new specifier fails with `TS2307` naming it; add four lines to
`deno-shims.d.ts`. The friction is the feature.

## The standing error list

The edge functions do not typecheck clean. `scripts/typecheck-functions-baseline.json`
pins the standing errors **per file per TS code with a count**, and the runner
**prints the whole list on every run, pass or fail** — a pinned defect that is
only visible when it breaks is a defect nobody reads again.

At the time of writing that list is 14 errors in 5 files, and they are real, not
accepted noise. The worst of them:

> `supabase/functions/stripe-webhook/index.ts` lines **253, 577, 580, 753** —
> `Cannot find name 'stripe'`. The module constructs its client lazily as
> `_stripe` behind `getStripe()`; there is no `stripe` binding. Line 753 is in
> the `charge.dispute.created` handler and is **not** inside a try/catch, so that
> event throws `ReferenceError`, the webhook 500s, and Stripe retries it forever.

Growth of any key fails. Shrinking never fails.
`npm run typecheck:functions -- --update` is shrink-only; `--allow-growth` pins
new errors and prints them.

## One suppression, and why it is not a baseline entry

`TS2688` for the type-reference directive `npm:@types/react@18.3.1`, which 12
`.tsx` email templates carry. Deno resolves it; `tsc` cannot, and it cannot be
mapped to a directory either — `npm:@types` is not a legal path segment on
Windows. It is a resolver limitation with no code defect behind it, identical in
all 12 files, and pinning it per file would churn every time a template is
added. **Any other `TS2688` still fails.**
