-- Retention for public.stripe_webhook_events.
--
-- WHY THIS EXISTS NOW: the webhook handler has always inserted a row per event
-- for idempotency, but it never populated the `payload` column that the table
-- was created with. It does now, because routing in that handler is driven
-- entirely by Stripe's metadata, and without the body an event that returned
-- 200 and wrote nothing is undiagnosable after the fact -- the legitimate
-- "Checkout intent, no portal metadata" no-op and a genuinely broken deposit
-- look identical from outside.
--
-- Storing the body has two costs this migration bounds:
--   1. Unbounded growth. A dedup row was ~100 bytes; a PaymentIntent event body
--      is several KB. This table only ever grows.
--   2. PII. Stripe event bodies carry billing name, email, address, and card
--      last4/brand (never a full PAN or CVC -- Stripe does not transmit those).
--
-- The dedup CLAIM must outlive the payload: Stripe retries a failed event for
-- up to 3 days, so dropping a row early would let a redelivery reprocess money
-- that was already recorded. So this does not delete rows -- it NULLs the
-- payload on rows old enough that no redelivery can still arrive, keeping the
-- idempotency key forever and the personal data for 30 days.

create or replace function public.prune_stripe_webhook_payloads()
returns integer
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  scrubbed integer;
begin
  update public.stripe_webhook_events
     set payload = null
   where payload is not null
     and received_at < now() - interval '30 days';
  get diagnostics scrubbed = row_count;
  return scrubbed;
end;
$$;

comment on function public.prune_stripe_webhook_payloads() is
  'Clears stored Stripe event bodies older than 30 days. Keeps the event_id row forever so idempotency still holds against a late redelivery.';

revoke all on function public.prune_stripe_webhook_payloads() from public, anon, authenticated;

-- Re-runnable: cron.schedule raises on a duplicate jobname.
select cron.unschedule('prune-stripe-webhook-payloads')
where exists (select 1 from cron.job where jobname = 'prune-stripe-webhook-payloads');

select cron.schedule(
  'prune-stripe-webhook-payloads',
  '20 4 * * *',
  $$SELECT public.prune_stripe_webhook_payloads();$$
);
