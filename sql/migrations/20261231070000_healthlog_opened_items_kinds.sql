-- ============================================================
-- HealthLog — opened items: more kinds than eye drops
-- Migration name: healthlog_opened_items_kinds
-- Applied 2026-12-31 from the SQL editor, so it has no row in
-- supabase_migrations.schema_migrations; this file is its record.
--
-- Widens the kind check only; no rows change. Apply BEFORE the app version
-- that offers these kinds goes live, or saving one is refused and the log
-- stops syncing on that device. Keep the list in step with RULES in
-- healthlog-germs.js.
-- ============================================================
alter table public.healthlog_opened_items drop constraint if exists healthlog_opened_items_kind_check;
alter table public.healthlog_opened_items add constraint healthlog_opened_items_kind_check check (kind in (
  'eye_drops', 'cream_tube', 'cream_pot', 'liquid_medicine', 'ear_nose_drops',
  'lens_case', 'mascara', 'sponge', 'toothbrush'));
