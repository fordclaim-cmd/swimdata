-- Migration: add lead-pipeline consent + attribution + spam audit columns to public.customers
--
-- Context: the `lead-intake` Edge Function writes incoming leads to
-- public.customers (NOT public.leads). The Next.js fan-out `sendToCRM` in
-- fbp-main/src/lib/chat-integrations.ts already POSTs all of the columns below
-- as snake_case JSON, but the Edge Function's INSERT allow-list silently dropped
-- them. The most important are the TCPA consent_* fields — opt-in proof for an
-- SMS-marketing business. Without these columns there was NO persisted consent
-- record (compliance exposure).
--
-- Supersedes the orphaned fbp-main migration 20260512000000_lead_audit_columns.sql,
-- which targeted the wrong table (public.leads).
--
-- All ADD COLUMN statements are guarded with IF NOT EXISTS so this migration
-- is idempotent and safe to re-run.

-- ── TCPA consent audit (immutable opt-in proof) ─────────────────────────────
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS consent_text       TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS consent_version    TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS consent_timestamp  TIMESTAMPTZ;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS consent_ip         TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS consent_user_agent TEXT;

-- ── Idempotency / schema versioning ─────────────────────────────────────────
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS idempotency_key     TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS form_schema_version TEXT;

-- ── Attribution capture ─────────────────────────────────────────────────────
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS utm_term     TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS utm_content  TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS referrer     TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS gclid        TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS fbclid       TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS channel      TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS ga_client_id TEXT;

-- ── Partner / B2B inquiry fields ────────────────────────────────────────────
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS company          TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS partnership_type TEXT;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS team_size        TEXT;

-- ── Spam scoring (informational; junk leads still inserted for audit) ───────
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS is_junk      BOOLEAN DEFAULT FALSE;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS spam_score   INTEGER;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS spam_signals TEXT;

-- ── Velocity metadata (owner-review context only — not used for gating) ─────
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS ip_subs_24h   INTEGER;
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS phone_subs_7d INTEGER;

-- ── Helpful indexes ─────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS customers_is_junk_idx          ON public.customers(is_junk);
CREATE INDEX IF NOT EXISTS customers_idempotency_key_idx  ON public.customers(idempotency_key) WHERE idempotency_key IS NOT NULL;
