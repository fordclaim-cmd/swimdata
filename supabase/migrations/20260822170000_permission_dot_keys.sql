-- ============================================================================
-- Permission model reconciliation, part 1 of 2 — extend the grant_key enum.
--
-- The app writes six dot-keys ('customers.create', 'quotes.create', …) to
-- public.user_permissions. That view's INSTEAD OF trigger casts the key to
-- public.grant_key and SILENTLY IGNORED unknown values, so every save reported
-- success while zero rows persisted ("Permissions card never saves").
--
-- SPLIT 2026-08-23. The original single migration added these enum values and
-- then USED them in a backfill in the same transaction. PostgreSQL rejects that
-- (55P04, "unsafe use of new value of enum type") — a value added by
-- ALTER TYPE ... ADD VALUE cannot be referenced until the adding transaction
-- commits. That is why this migration never applied. Part 2 lives in
-- 20260822170500_permission_dot_keys_apply.sql and must run afterwards.
--
-- Idempotent: safe to re-run.
-- ============================================================================

alter type public.grant_key add value if not exists 'customers.create';
alter type public.grant_key add value if not exists 'quotes.create';
alter type public.grant_key add value if not exists 'jobs.create';
alter type public.grant_key add value if not exists 'invoices.create';
alter type public.grant_key add value if not exists 'expenses.create';
alter type public.grant_key add value if not exists 'reports.view';
