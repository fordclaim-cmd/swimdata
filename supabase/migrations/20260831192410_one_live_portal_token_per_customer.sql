-- ============================================================================
-- ONE PORTAL TOKEN PER CUSTOMER, ENFORCED WHERE IT CAN ACTUALLY BE ENFORCED
--
-- WHAT WAS WRONG (the visible half)
--   Settings -> Client Hub Preview mints through
--     supabase.from('client_portal_tokens')
--            .upsert({...}, { onConflict: 'customer_id' })
--   in src/pages/settings/ClientHubPreviewTab.tsx. PostgREST turns that into
--   ON CONFLICT (customer_id) -- an inference on the COLUMN, which Postgres
--   resolves against a unique index on that column.
--
--   There is no such index. 20260519201457 shipped
--     CONSTRAINT client_portal_tokens_customer_unique UNIQUE (customer_id)
--   and the baseline that replaced that file -- 20260802120400_baseline_05_
--   supporting.sql:152 -- re-declared the table without it. Nothing announced
--   the loss, because nothing in the schema depended on it; only application
--   code did, from four call sites, and a call site is not a constraint.
--
--   So the statement raises 42P10, "there is no unique or exclusion constraint
--   matching the ON CONFLICT specification", and the tab reports "Failed to
--   open preview". Note WHICH customers that hits: the upsert only runs when
--   the read above it found no still-valid token. A customer who already holds
--   a live link previews fine, and every customer the preview tab is actually
--   useful for fails. That is why this survived a working demo.
--
-- WHAT WAS WRONG (the half worth a migration)
--   The same missing key is written up in three edge functions in the same
--   words -- send-quote-email/index.ts:107, send-document-sms/index.ts:109,
--   manage-invoices/index.ts:641. Their shape is read-then-update-or-insert:
--
--     .eq('customer_id', x).eq('company_id', y).maybeSingle()
--     -> found ? UPDATE : INSERT
--
--   With no unique key, ANY read that comes back empty takes the INSERT branch
--   and gives that customer a SECOND live row. Both tokens then work -- the
--   portal resolves by token, not by customer -- and the next .maybeSingle()
--   for that customer answers PGRST116 "multiple rows returned" from then on.
--   The customer's send paths are wedged from that moment, permanently, out of
--   one transient failure. Those three functions already refuse to mint on a
--   read error rather than risk it; that is a caller working around a missing
--   constraint, and a workaround at three of the four call sites is the
--   argument for fixing it in the schema instead of at the fourth.
--
--   e2e/money.spec.ts:413 is the live manufacturer of exactly this: it takes
--   `customers?select=id&limit=1` -- the tenant's FIRST REAL CUSTOMER -- and
--   INSERTs a token row for them unconditionally. Its finally block deletes
--   the row, so a clean run leaves nothing behind; a run that dies in between
--   leaves the duplicate. That spec is fixed alongside this migration.
--
-- WHY (company_id, customer_id) AND NOT (customer_id)
--   customers.id is a uuid primary key, so a bare UNIQUE (customer_id) would
--   be enough to make the rows unique. The composite is chosen anyway:
--     * it is the predicate all three edge functions already query on, so the
--       backing index serves those reads rather than sitting beside them;
--     * every other key on this table is company-qualified
--       (client_portal_tokens_tenant_uk is (company_id, id)), and a lone
--       un-tenant-qualified unique key is the kind of asymmetry someone later
--       reads as an oversight and "corrects";
--     * it is the constraint the three comments name by hand, so the code and
--       the schema now say the same thing.
--
--   The inference must be on the COLUMNS, not on an expression over them --
--   see 20260831162010, where a unique index on lower(email) failed to satisfy
--   ON CONFLICT (email) for precisely that reason, hours ago, on the sibling
--   token table.
--
-- WHAT THIS COSTS
--   Deduplication DELETES rows. A duplicate token is a live bearer link that
--   may sit in a customer's inbox, and a unique key admits exactly one row, so
--   there is no version of this that keeps both. The losers are deleted rather
--   than revoked -- a revoked row still occupies (company_id, customer_id) and
--   would still collide. Recovery is the ordinary one: the office re-sends,
--   and every send path re-mints when the token it finds is not still valid.
--   The counts are raised as notices so the run says out loud what it removed.
--
--   AS APPLIED 2026-08-31 to nehptsmfefgekpbjflqg: 2 rows in the table, 0
--   duplicate groups. The dedupe was a no-op and deleted nothing.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   It does not rewrite the three edge functions into upserts. Their
--   read-then-write shape becomes SAFE rather than merely careful: the race
--   they could previously lose silently -- two concurrent sends, two INSERTs,
--   one wedged customer -- now raises 23505, and all three already treat a
--   mint error as fail-closed (502, nothing sent). A visible retryable error
--   beats silent permanent corruption, and converting them is a separate
--   change with its own blast radius.
--
--   It does not touch any policy. 20260831160248 fenced SELECT on this table
--   to owner/dispatcher/office; a unique constraint is not a policy, and this
--   migration neither widens nor narrows who may read a token.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Dedupe, before the constraint has anything to reject.
--
--    Ranking: a row that is not revoked beats one that is, then newest wins.
--    Expiry is deliberately NOT in the ordering -- expires_at is created_at +
--    90 days for every row 20260831160248 touched, so created_at already
--    carries it, and reading expires_at here would make this migration's
--    behaviour depend on whether that one has run yet.
--
--    `revoked` and `revoked_at` are read NULL-tolerantly for the same reason:
--    correct both before and after 20260831160248 makes `revoked` NOT NULL.
-- ---------------------------------------------------------------------------
do $$
declare
  n_dupe_groups int;
  n_deleted     int;
begin
  select count(*) into n_dupe_groups
  from (
    select 1
      from public.client_portal_tokens
     group by company_id, customer_id
    having count(*) > 1
  ) g;

  with ranked as (
    select id,
           row_number() over (
             partition by company_id, customer_id
             order by coalesce(revoked, revoked_at is not null, false) asc,
                      created_at desc,
                      id desc
           ) as rn
      from public.client_portal_tokens
  )
  delete from public.client_portal_tokens t
   using ranked r
   where t.id = r.id
     and r.rn > 1;
  get diagnostics n_deleted = row_count;

  if n_deleted > 0 then
    raise notice
      'client_portal_tokens: % customers held duplicate portal tokens; % superseded rows deleted. Those links are dead and must be re-sent.',
      n_dupe_groups, n_deleted;
  else
    raise notice 'client_portal_tokens: no duplicate portal tokens found; nothing deleted.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. The key. Guarded so the migration is re-runnable, in the same shape
--    tenantize() uses for its own composite unique.
-- ---------------------------------------------------------------------------
do $$
begin
  alter table public.client_portal_tokens
    add constraint client_portal_tokens_customer_uk unique (company_id, customer_id);
exception
  when duplicate_table or duplicate_object then null;
end $$;

comment on constraint client_portal_tokens_customer_uk on public.client_portal_tokens is
  'One portal token per customer. Satisfies ON CONFLICT (company_id, customer_id) '
  'for the Client Hub Preview upsert, and makes the duplicate-token wedge that '
  'the send paths guard against structurally impossible rather than unlikely.';