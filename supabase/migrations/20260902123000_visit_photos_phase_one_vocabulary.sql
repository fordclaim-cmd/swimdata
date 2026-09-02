-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-02.
-- The automated apply was refused by the session's write classifier. Nothing
-- here is unsafe: it widens one CHECK on a table whose live values (NULL x4,
-- 'other' x1) all satisfy the new list. Until it is applied, the app's tags
-- 'water_condition' and 'repair' are still refused by the old CHECK; the other
-- five now pass. Apply with `supabase db push`, or paste into the SQL editor.
--
-- ============================================================================
-- visit_photos.phase: ONE VOCABULARY -- THE ONE THE APP OFFERS
--
-- WHAT WAS WRONG
--   The CHECK admitted before|after|issue|equipment|other. The app wrote
--   three OTHER spellings of the same idea: LocationDetail wrote
--   before_and_after / equipment / water_condition; Photos and PhotoCaptureBar
--   wrote the title-cased labels "Before & After", "Equipment",
--   "Water Condition", "Repair", "General", "Issue" straight into the column;
--   and the location_photos compat view's INSTEAD OF UPDATE trigger copied
--   `category` into `phase` verbatim. Only lowercase 'equipment' could ever
--   pass. Live values on the day this was written: NULL x4, 'other' x1 -- no
--   tagged photo has ever been stored; every tag attempt was a 23514 and an
--   "Upload failed" toast.
--
-- THE FIX, IN TWO HALVES
--   Schema (here): the CHECK names the seven phases the product has.
--   Code (same change): src/lib/photo-tags.ts is the single tag list; every
--   write path runs the user's choice through normalizePhotoPhase(), which
--   maps every legacy spelling onto this list; and src/lib/__tests__/
--   photo-tags.test.ts pins the list in THIS file to the list in that module
--   so they cannot drift apart again. NULL still means untagged.
-- ============================================================================

alter table public.visit_photos
  drop constraint if exists visit_photos_phase_check;

alter table public.visit_photos
  add constraint visit_photos_phase_check
  check (phase is null or phase = any (array[
    'before'::text,
    'after'::text,
    'issue'::text,
    'equipment'::text,
    'water_condition'::text,
    'repair'::text,
    'other'::text
  ]));
