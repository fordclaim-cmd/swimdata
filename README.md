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
npm run build       # production build
npx tsc --noEmit    # typecheck
```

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
