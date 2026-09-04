-- ============================================================================
-- stripe_webhook_events: dedupe per (source, event_id), not event_id alone
--
-- Two receivers share this table:
--   * stripe-webhook           customer invoice payments   source = 'customer'
--   * stripe-platform-webhook  SaaS subscription billing   source = 'platform'
--
-- stripe-platform-webhook's header comment states they "share only the
-- `stripe_webhook_events` dedup table, distinguished by `source`". The column
-- exists and defaults to 'customer'; the platform receiver passes 'platform'.
-- The UNIQUE constraint, however, was on event_id ALONE — so `source` was
-- decorative and dedup was global across both receivers.
--
-- Stripe delivers the same event id to every subscribed endpoint. With both
-- registered, whichever fired first inserted the row and the second was
-- rejected 23505 and dropped as a "duplicate". An invoice payment could be
-- swallowed by the billing webhook and never credited — and the only trace
-- would be a log line saying the event was a harmless duplicate.
--
-- Found while testing Collect Payment: a real checkout.session.completed
-- landed with source='platform' and the invoice was never credited.
-- ============================================================================

alter table public.stripe_webhook_events
  drop constraint if exists stripe_webhook_events_event_id_key;

create unique index if not exists stripe_webhook_events_source_event_id_key
  on public.stripe_webhook_events (source, event_id);
