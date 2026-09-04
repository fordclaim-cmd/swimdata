-- location_photos.request_id is NOT an oversight from the work_orders rename.
--
-- This view exists to present the ENTIRE legacy vocabulary: photo_url for
-- storage_path, category for phase, water_body_id for body_of_water_id,
-- uploaded_by for taken_by. Renaming one of its columns to work_order_id would
-- make the view inconsistent with itself while leaving the other four aliases
-- in place, and would break every caller for no gain.
--
-- The underlying column IS renamed: visit_photos.work_order_id. When this view
-- is eventually retired along with the other compat views, request_id goes with
-- it.
comment on view public.location_photos is
  'Legacy compat view over visit_photos. Presents the OLD column vocabulary on purpose (photo_url, category, water_body_id, uploaded_by, request_id). The underlying column is visit_photos.work_order_id. Retire together with the other compat views.';;
