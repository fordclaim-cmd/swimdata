-- Table-backed rate limiting for the public edge functions.
--
-- WHY A TABLE AND NOT A COUNTER IN THE FUNCTION.
--
-- Supabase edge functions run in per-request V8 isolates that are created and
-- torn down around a single invocation, and several isolates serve the same
-- endpoint concurrently. A `const seen = new Map()` at module scope therefore
-- counts, at best, the requests that happened to land on one isolate before it
-- was recycled -- which is why an in-memory limiter measured 25 consecutive
-- requests as 25 separate "first" requests during the audit. The only shared
-- state these functions have is this database, so the counter lives here.
--
-- WHAT THE AUDIT MEASURED (2026-08-30), all against the live project:
--   * 25 consecutive invalid-token POSTs to client-portal  -> 25x 401, zero 429
--   * 25 consecutive GETs to get-visit-report              -> 25x 404, zero 429
--   * 36 failed logins before Supabase's own per-IP default engaged
-- Nothing public was rate limited and nothing was captcha-gated, in front of
-- endpoints that mint Stripe objects, send mail, and answer "does this token
-- exist" one guess at a time.
--
-- SHAPE. Fixed window, not sliding. A fixed window is one atomic statement
-- (`insert ... on conflict do update ... returning`), which is what makes the
-- count correct when four isolates increment the same bucket in the same
-- millisecond. Its known weakness is that a caller can spend a full window's
-- budget at the end of one window and again at the start of the next; that
-- doubles the worst-case burst and does not change the sustained rate, which
-- is the property these limits are chosen for.
--
-- WHAT IS IN bucket_key. The edge module hashes the identity (portal token,
-- IP address) with SHA-256 before it ever reaches this table and stores
-- `<scope>:<hash>`. Deliberate: this table is the one place a rate limiter
-- would otherwise accumulate a plaintext list of every valid portal token and
-- every visitor IP, on a row nobody thinks of as sensitive. The scope stays in
-- the clear so the rows are debuggable.

create table if not exists public.rate_limit_counters (
  -- '<scope>:<sha256 hex, truncated>' -- see _shared/rate-limit.ts.
  bucket_key   text        not null,
  -- Start of the fixed window this row counts, floored to the window size.
  window_start timestamptz not null,
  hits         integer     not null default 0,
  -- Two windows past the start: long enough that nothing sweeps a row that is
  -- still being counted against, short enough that the table stays small.
  expires_at   timestamptz not null,
  primary key (bucket_key, window_start)
);

comment on table public.rate_limit_counters is
  'Fixed-window request counters for the public edge functions. Written ONLY by public.rate_limit_hit() under the service role; no client role holds any privilege on it, and RLS is enabled with no policies so a future accidental grant still yields nothing. bucket_key holds a hash, never a raw token or IP.';

-- Supports the opportunistic sweep below; nothing else queries by expiry.
create index if not exists rate_limit_counters_expires_at_idx
  on public.rate_limit_counters (expires_at);

-- ── The atomic increment ──
--
-- Returns the decision rather than raising, so the caller decides what a
-- rejection means for its own endpoint (status, Retry-After, log line).
--
-- SECURITY INVOKER on purpose. The only intended caller is a service-role edge
-- function, which bypasses RLS on its own account; making this SECURITY
-- DEFINER would create exactly the kind of authz-free definer entry point the
-- rest of this audit is closing.
create or replace function public.rate_limit_hit(
  p_bucket         text,
  p_window_seconds integer,
  p_max_hits       integer
)
returns table (
  is_allowed          boolean,
  hit_count           integer,
  retry_after_seconds integer
)
language plpgsql
volatile
set search_path = public, pg_temp
as $$
declare
  v_window_start timestamptz;
  v_window_ends  timestamptz;
  v_hits         integer;
begin
  if p_bucket is null or length(p_bucket) = 0 then
    raise exception 'rate_limit_hit: p_bucket is required';
  end if;
  if p_window_seconds is null or p_window_seconds <= 0 then
    raise exception 'rate_limit_hit: p_window_seconds must be positive';
  end if;
  if p_max_hits is null or p_max_hits <= 0 then
    raise exception 'rate_limit_hit: p_max_hits must be positive';
  end if;

  -- clock_timestamp(), not now(). now() is the transaction start and is frozen
  -- for the whole transaction; two increments inside one transaction must not
  -- be able to disagree with the wall clock about which window they are in.
  v_window_start := to_timestamp(
    (floor(extract(epoch from clock_timestamp()) / p_window_seconds) * p_window_seconds)::double precision
  );
  v_window_ends := v_window_start + make_interval(secs => p_window_seconds);

  insert into public.rate_limit_counters as c (bucket_key, window_start, hits, expires_at)
  values (p_bucket, v_window_start, 1, v_window_start + make_interval(secs => p_window_seconds * 2))
  on conflict (bucket_key, window_start)
    do update set hits = c.hits + 1
  returning c.hits into v_hits;

  -- Opportunistic sweep. A dedicated cron job for a table whose rows are all
  -- garbage within two windows is more moving parts than the problem needs;
  -- one delete in roughly every two hundred calls keeps it bounded, and it
  -- costs an index scan on an already-open transaction.
  if random() < 0.005 then
    delete from public.rate_limit_counters where expires_at < clock_timestamp();
  end if;

  return query
  select
    v_hits <= p_max_hits,
    v_hits,
    case
      when v_hits <= p_max_hits then 0
      -- At least 1: a Retry-After of 0 invites an immediate retry, and the
      -- window boundary can round to zero when the rejection lands on it.
      else greatest(1, ceil(extract(epoch from (v_window_ends - clock_timestamp())))::integer)
    end;
end;
$$;

comment on function public.rate_limit_hit(text, integer, integer) is
  'Atomically records one request against a fixed window and reports whether it is within p_max_hits. Called only by service-role edge functions via _shared/rate-limit.ts. EXECUTE is deliberately revoked from anon and authenticated -- a caller who can call this can also reset nothing, but can burn another identity''s budget by replaying its bucket key. Do not re-grant.';

-- ── Privileges ──
--
-- `revoke ... from public` is NOT sufficient here and never has been in this
-- project: Supabase's default privileges grant on new objects in the `public`
-- schema DIRECTLY to `anon` and `authenticated`, and a direct grant survives a
-- revoke aimed at the PUBLIC pseudo-role. This exact trap has produced six
-- separate findings in this codebase, so both roles are named explicitly.
revoke all on table public.rate_limit_counters from public;
revoke all on table public.rate_limit_counters from anon, authenticated;

revoke all on function public.rate_limit_hit(text, integer, integer) from public;
revoke execute on function public.rate_limit_hit(text, integer, integer) from anon, authenticated;
grant execute on function public.rate_limit_hit(text, integer, integer) to service_role;

-- Belt to the braces above. RLS on with no policy at all means that even if a
-- grant is reintroduced by a future default-privileges change, anon and
-- authenticated still read zero rows and write none. service_role carries
-- BYPASSRLS, so the limiter itself is unaffected.
alter table public.rate_limit_counters enable row level security;
