-- Per-pod summary email detail (2026-12-17).
-- 'full'    = today's email: transcript excerpt, transcript link, recording link.
-- 'minimal' = no transcript excerpt and no recording link (confidential pods);
--             the 7-day signed transcript link and the dashboard button remain.
-- Idempotent. Not granted to client logins (column grants are explicit).
-- The app reads this column tolerantly, so deploy order does not matter:
-- before this runs, every pod behaves as 'full'.
alter table public.clients
  add column if not exists summary_email_mode text not null default 'full';

-- To switch one pod (run by hand, scoped by slug):
--   update public.clients set summary_email_mode = 'minimal' where slug = '<slug>';
