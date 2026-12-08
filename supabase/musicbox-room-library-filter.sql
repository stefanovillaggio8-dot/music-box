-- Additive prerequisite for musicbox-listen-together. Existing rooms remain "all".
-- Apply only during an approved release; keep the nullable column on rollback.
begin;
set local lock_timeout = '2s';
alter table public.musicbox_listening_rooms add column if not exists library_profiles text[];
commit;
