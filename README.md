# OnePolerApp

Multi-tenant SaaS for pool service companies — routing, scheduling, invoicing,
photo proof-of-service and customer reports.

Live at **https://www.onepolerapp.com**

## Stack

- Vite + React 18 + TypeScript
- Tailwind CSS + shadcn/ui
- Supabase — Postgres 17, Row Level Security, Edge Functions (Deno), Storage, pgmq
- Stripe — platform subscriptions (Connect for customer payments is planned)
- Resend — transactional and auth email

## Local development

Requires Node.js and npm ([install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating)).

```sh
npm install
npm run dev
```

Use **npm**. `package-lock.json` is the lockfile of record and resolves from
`registry.npmjs.org`. Do not add a lockfile for another package manager — a
second lockfile can silently change which registry a build installs from.

Other useful scripts:

```sh
npm run build                # production build
npm run verify               # the gate: all six checks below, in order
npm run typecheck            # tsc -b   -> src/ and vite.config.ts ONLY
npm run typecheck:functions  # tsc -p tsconfig.functions.json -> supabase/functions/
npm run lint:ci              # lint ratchet, per file per rule
npm run schema:audit         # columns/tables/enums inside PostgREST select strings
```

**`npx tsc --noEmit` is not the typecheck for this repo, and never was.** Run
bare, `tsc` resolves the root `tsconfig.json`, which is `"files": []` with two
project references — so it compiles **zero files and exits 0 unconditionally**.
Measured 2026-08-26: with `const DELIBERATE_TYPE_ERROR: number = "not a number";`
in `src/pages/settings/CompanyTab.tsx`, `npx tsc --noEmit` exited **0** and
`npm run typecheck` exited **2**, naming the line. Believing the former is how
"tsc: 0" was reported for a whole session while nothing was being checked.

Know the scope of the real one, too. `npm run typecheck` is `tsc -b`, which
builds exactly two projects: `tsconfig.app.json` (`include: ["src"]`) and
`tsconfig.node.json` (`include: ["vite.config.ts"]`). It covers **nothing under
`supabase/functions/`** — every edge function is typed only by the separate
`npm run typecheck:functions` (`tsconfig.functions.json`). It is also not
strict: `tsconfig.app.json` sets `strict: false` (so `strictNullChecks` is off
with it) and `noImplicitAny: false`, so the `data: null` half of a failed
Supabase read is not type-detectable even inside `src/` — that is what the
`swimdata/no-unchecked-supabase-error` eslint rule exists to catch.

`scripts/README.md` is the authority on what each of the six `verify` steps can
and cannot see, and which baselines are shrink-only. Read it before trusting a
green run.

## Tenancy model

`companies` is the tenant. Every table carries `company_id NOT NULL`, the JWT
carries `app_metadata.company_id` (stamped by `custom_access_token_hook`), and
RESTRICTIVE `tenant_fence` policies enforce isolation in the database.

`SECURITY DEFINER` functions bypass RLS, so **every one of them needs an
explicit `company_id` predicate.** Note also that `REVOKE EXECUTE … FROM anon`
alone is a no-op — Postgres grants EXECUTE to `PUBLIC` by default, and this
project additionally grants `anon` EXECUTE on new public functions, so both must
be revoked by name. Verify with `has_function_privilege`, never by reading DDL.

## Edge functions

```sh
npx supabase functions deploy <name> --project-ref <ref> --use-api
```

`--use-api` bundles server-side and avoids needing Docker locally. Functions
that receive third-party webhooks must be pinned `verify_jwt = false` in
`supabase/config.toml` — they authenticate by signature, and the gateway would
otherwise reject them before their own check runs.

## Background jobs

`pg_cron` + `pg_net` drive the queue dispatcher, invoice generation and visit
materialization. They are **not** scheduled by a migration, because the
schedules need a service-role credential. Run
`supabase/scripts/schedule-background-jobs.sql` once, by hand, after storing the
key in Vault. Without it, mail enqueues and never sends.

## Email

Transactional and auth mail is rendered with React Email, queued in pgmq, and
delivered by `process-email-queue` through **Resend**.

Sender identity is environment-driven and defaults to
`OnePolerApp <noreply@notify.onepolerapp.com>`. `EMAIL_FROM_DOMAIN` must be a
domain verified in Resend or every send is rejected.

## Deployment

Hosted on Vercel via Git integration. Production auto-deploys on every push to
`main`.

Canonical URLs:
- https://www.onepolerapp.com (primary custom domain)
- https://onepolerapp.com (redirects to www)
- https://swimdata-crm.vercel.app (legacy canonical)
