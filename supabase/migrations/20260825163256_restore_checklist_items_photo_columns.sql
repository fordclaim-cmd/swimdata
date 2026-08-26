-- checklist_items lost two columns in the Aug-2 rebuild, the same way the
-- customers archive/lead columns did.
--
--   requires_photo — in the original CREATE TABLE (20260228210356)
--   photo_path     — added later by 20260502131235
--
-- VisitDetail.saveChecklist inserts both. PostgREST rejected the whole insert
-- with PGRST204, and because the result was never destructured the failure was
-- swallowed: the template row was created with ZERO items and the technician
-- was shown "Opportunity created". An upsell typed at the poolside was
-- discarded on the way to the database, silently.
--
-- LocationDetail does the same insert WITHOUT these two fields, which is why
-- opportunities created from the property page worked and the identical action
-- from a visit did not.
alter table public.checklist_items
  add column if not exists requires_photo boolean not null default false,
  add column if not exists photo_path     text;

comment on column public.checklist_items.photo_path is
  'Storage path of a photo attached to this checklist item, if any.';
comment on column public.checklist_items.requires_photo is
  'Whether completing this item requires a photo.';
