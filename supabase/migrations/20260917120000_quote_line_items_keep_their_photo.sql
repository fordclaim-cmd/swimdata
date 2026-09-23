-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-17.
-- Apply with `supabase db push`, or paste into the SQL editor. Re-runnable.
-- A nullable column with no default: no rewrite, no backfill, nothing depends
-- on it.
--
-- ============================================================================
-- QUOTE LINES KEEP THEIR PHOTO
--
-- WHAT WAS WRONG (QT-19)
--   Both quote editors let the office attach a photo to a line. The new-quote
--   form and the quote page's line editor upload it to the quote-images bucket
--   (quote-images/<company>/<quote>/<file>), but no line ever recorded the
--   path, so the photo was lost the moment the quote saved. The feature was
--   meant to work: 20260326025002 added quote_line_items.image_url, and the
--   read paths still render it (the quote page's table and phone rows, the line
--   editor, ClientPreviewDialog). baseline_04 (20260802180339) recreated
--   quote_line_items without the column, and production has had none since.
--
-- THE FIX
--   The column comes back. The editors write the stored path on the line, and
--   Create Similar copies it (the copy points at the same storage object).
--   Until this is applied the code still works: a line insert naming image_url
--   is answered with PGRST204, retried once without the photo, and the office
--   is told the photo was not saved (src/lib/quote-line-items.ts). Nothing may
--   READ image_url by name before this is applied; every read uses select("*").
--
--   The client portal does not render line photos, so this changes nothing a
--   homeowner sees.
-- ============================================================================

alter table public.quote_line_items add column if not exists image_url text;

comment on column public.quote_line_items.image_url is
  'Storage path (quote-images/<company>/<quote>/<file>) of the photo the office attached to this line. Office-only: the client portal does not render it.';

notify pgrst, 'reload schema';
