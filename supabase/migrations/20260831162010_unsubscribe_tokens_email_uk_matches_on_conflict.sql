-- Corrects the index added moments earlier in
-- 20260831161945_unsubscribe_tokens_unique_email.
--
-- That one was created on the EXPRESSION lower(email::text). Two things are
-- wrong with it:
--
--   1. PostgREST's `onConflict: 'email'` emits ON CONFLICT (email) -- an
--      INFERENCE ON THE COLUMN. Postgres matches that against an index on the
--      column, not against an index on an expression over it, so the 42P10 the
--      index was added to fix would have persisted.
--   2. It was redundant anyway: `email` is citext, whose equality and hashing
--      are already case-insensitive. A plain UNIQUE (email) is case-insensitive
--      by construction; the lower() wrapper only hid that from the planner.
--
-- Still 0 rows in the table, so this is a straight swap with nothing to
-- conflict against.
drop index if exists public.email_unsubscribe_tokens_email_uk;

alter table public.email_unsubscribe_tokens
  add constraint email_unsubscribe_tokens_email_key unique (email);
