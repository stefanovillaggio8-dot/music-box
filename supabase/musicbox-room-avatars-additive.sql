-- Additive, nullable room-scoped photos. Existing table RLS and grants remain unchanged.
begin;
set local lock_timeout = '2s';
alter table public.musicbox_listening_rooms add column if not exists room_avatars jsonb;
notify pgrst, 'reload schema';
commit;
