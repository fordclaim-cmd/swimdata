-- Restore the custom-field definition columns the app reads.
--
-- 20260326231204 created description / is_required / default_value alongside
-- internal_name, and 20260817170344 added applies_to_types. The baseline_*
-- rebuild of 2026-08-02 recreated custom_field_definitions with only the columns
-- the admin screen writes -- renaming internal_name to `key` and dropping the
-- rest -- and 20260817170344 never reached prod at all. Everything that READS a
-- definition (the work-order field hook behind WorkOrderCustomFields.tsx and
-- RequestCreate.tsx) still asks for the dropped names, so the SELECT fails
-- 42703 and the hook throws. That is why work-order custom fields are dead.
--
-- internal_name is deliberately NOT restored: `key` already holds exactly that
-- value, and no render path reads internal_name. The client aliases
-- `internal_name:key` rather than carrying two columns to keep in step.
--
-- All four are additive, and is_required takes the same NOT NULL DEFAULT false
-- the original migration gave it, so no existing row changes meaning.

alter table public.custom_field_definitions
  add column if not exists description      text,
  add column if not exists is_required      boolean not null default false,
  add column if not exists default_value    text,
  add column if not exists applies_to_types text[];

comment on column public.custom_field_definitions.applies_to_types is
  'Work-order types this definition applies to; NULL or empty means every type.';
