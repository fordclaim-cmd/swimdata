-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823173441 as "visit_photos_allow_unassigned".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- Unassigned photo capture is a designed feature that the schema forbade.
--
-- PhotoCaptureBar offers "No pool — leave unassigned" and tells the tech
-- "unassigned photos stay in your feed and can be tagged to a pool later".
-- There is a dedicated /photos/pending page for them, upload-location-photo.ts
-- types the option as `locationId: string | null`, and there is a passing test
-- ("uploads a camera capture unassigned when no pool is chosen").
--
-- But visit_photos.property_id was NOT NULL, so every one of those uploads was
-- rejected by the database. The app papered over the mismatch with a cast --
-- `property_id: opts.locationId as string` -- which silenced TypeScript and
-- pushed the failure to runtime.
--
-- The existing dedupe index already anticipates this: it keys on
-- COALESCE(property_id, taken_by), i.e. "the property, or the uploader when
-- there isn't one". Making the column nullable is what that index was written
-- for.
--
-- A photo with no property still carries company_id (stamped by trigger), so it
-- stays inside the tenant fence.
alter table public.visit_photos alter column property_id drop not null;

comment on column public.visit_photos.property_id is
  'Nullable: a photo may be captured before it is assigned to a pool. Unassigned photos surface on /photos/pending.';
