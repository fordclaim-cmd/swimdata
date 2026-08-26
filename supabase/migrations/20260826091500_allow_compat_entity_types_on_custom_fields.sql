-- Let custom fields be defined for the entity names the app actually uses.
--
-- Restoring the dropped columns is not enough on its own: the baseline rebuild
-- also re-wrote this CHECK in the NORMALIZED vocabulary --
--   customer | property | body_of_water | visit | job
-- while every screen still writes the COMPAT vocabulary. AdminCustomFields.tsx
-- offers location / customer / visit / request, and the work-order hook reads
-- entity_type = 'request'. So two of the four tabs raise 23514 on save and the
-- work-order tab can never hold a row -- which is why custom_field_definitions
-- is empty in every tenant, and why the hook still returns zero rows even now
-- that the columns are back.
--
-- 'location' is public.locations (the compat view over properties) and
-- 'request' is a work order (public.jobs). Accepting both names unblocks the
-- feature without touching the screens; picking ONE vocabulary and migrating
-- the other is a separate decision, and is safe to defer precisely because the
-- table is empty today, so nothing is being split.

alter table public.custom_field_definitions
  drop constraint if exists custom_field_definitions_entity_check;

alter table public.custom_field_definitions
  add constraint custom_field_definitions_entity_check
  check (entity_type = any (array[
    'customer'::text,
    'property'::text,
    'location'::text,
    'body_of_water'::text,
    'visit'::text,
    'job'::text,
    'request'::text
  ]));
