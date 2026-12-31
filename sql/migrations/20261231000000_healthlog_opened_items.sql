-- ============================================================
-- HealthLog — opened items (germ view, step 1: eye drops)
-- Migration name: healthlog_opened_items
-- Applied 2026-12-31 from the SQL editor, so it has no row in
-- supabase_migrations.schema_migrations; this file is its record.
--
-- Things that get riskier once opened. The app draws a germ stage from
-- opened_on + discard_after_days (and expires_on, if set); the rules live in
-- healthlog-germs.js. Only eye drops for now: widen the kind check as other
-- items are added. Same own-rows RLS and (user_id, local_id) sync key as
-- healthlog_symptoms.
-- ============================================================

create table public.healthlog_opened_items (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null default auth.uid() references auth.users(id) on delete cascade,
  local_id            text,
  kind                text not null default 'eye_drops' check (kind in ('eye_drops')),
  name                text not null check (trim(name) <> ''),
  opened_on           date not null,
  discard_after_days  integer not null default 28 check (discard_after_days between 1 and 365),
  expires_on          date,                 -- printed pack expiry, if known (last good day)
  discarded_on        date,                 -- thrown out
  notes               text,
  source              text not null default 'device',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (user_id, local_id)
);
create index healthlog_opened_items_user_open on public.healthlog_opened_items (user_id) where discarded_on is null;

alter table public.healthlog_opened_items enable row level security;
create policy "own healthlog_opened_items" on public.healthlog_opened_items
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
