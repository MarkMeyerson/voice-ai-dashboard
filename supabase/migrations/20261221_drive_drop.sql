-- Google Drive drop per pod (2026-12-21). First pod: IRC (slug brenna-irc).
--
-- After a voice call is saved, VoiceDesk can write two files to a Google
-- shared drive: the transcript as a Google Doc and the original recording.
-- Off for every pod unless a row exists here with enabled = true.
--
-- Idempotent. Adds two tables and touches no existing table or row.
-- Deploy order does not matter: the app reads these tables tolerantly, so
-- before this runs (or with no row for a pod) nothing is written to Drive.
--
-- Neither table is readable by client logins: RLS is on with no policies and
-- the anon/authenticated grants are removed. Only the service-role client
-- (webhook, cron, admin pages) reads or writes them.

-- 1. Where a pod's files go. One row per pod.
create table if not exists public.drive_destinations (
  client_id             uuid primary key references public.clients (id) on delete cascade,
  enabled               boolean not null default false,
  shared_drive_id       text not null,               -- the shared drive (not a My Drive folder)
  root_folder_id        text,                        -- e.g. "IRC Listening Agent"
  transcripts_folder_id text not null,
  recordings_folder_id  text not null,
  file_prefix           text not null,               -- e.g. 'IRC'
  time_zone             text not null default 'America/New_York',
  time_zone_label       text not null default 'ET',  -- shown in file names and the Doc
  alert_email           text,                        -- failure alerts; falls back to ADMIN_SUMMARY_EMAIL
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- 2. One row per call per file kind. This is the idempotency record (a file id
--    here means the file exists, so it is never written twice), the retry
--    queue, and the log of every attempt's outcome.
create table if not exists public.call_drive_files (
  call_id     uuid not null references public.calls (id)   on delete cascade,
  client_id   uuid not null references public.clients (id) on delete cascade,
  kind        text not null check (kind in ('transcript', 'recording')),
  status      text not null default 'pending'
              check (status in ('pending', 'done', 'failed', 'skipped')),
  file_id     text,                 -- Google Drive file id once written
  file_name   text,
  error       text,                 -- last failure reason (never transcript content)
  attempts    integer not null default 0,
  claimed_at  timestamptz,          -- set while one worker is writing; stale after 20 min
  alerted_at  timestamptz,          -- a failure alert was emailed for this file
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (call_id, kind)
);
create index if not exists call_drive_files_client_status_idx
  on public.call_drive_files (client_id, status);

alter table public.drive_destinations enable row level security;
alter table public.call_drive_files   enable row level security;
revoke all on public.drive_destinations from anon, authenticated;
revoke all on public.call_drive_files   from anon, authenticated;
grant  all on public.drive_destinations to service_role;
grant  all on public.call_drive_files   to service_role;

-- To turn the drop on for one pod (run by hand, scoped by slug, after the
-- folders exist; scripts/drive-setup.mjs creates them and prints the ids):
--
--   insert into public.drive_destinations
--     (client_id, enabled, shared_drive_id, root_folder_id,
--      transcripts_folder_id, recordings_folder_id, file_prefix, alert_email)
--   select id, true, '<shared drive id>', '<root folder id>',
--          '<transcripts folder id>', '<recordings folder id>', '<PREFIX>', '<alert email>'
--     from public.clients where slug = '<slug>'
--   on conflict (client_id) do nothing;
--
-- To pause it for a pod without losing the config:
--   update public.drive_destinations d set enabled = false, updated_at = now()
--     from public.clients c where c.id = d.client_id and c.slug = '<slug>';
