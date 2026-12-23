-- ============================================================
--  Voice AI Client Dashboard — FROZEN SCHEMA (the contract)
--  Run this once in the Supabase SQL editor.
--  Every other piece of the app builds against these shapes.
--  Money is stored in INTEGER CENTS to avoid float rounding.
-- ============================================================

-- ----- enums -------------------------------------------------
create type billing_mode as enum ('per_minute', 'monthly_plus_usage');
create type user_role     as enum ('admin', 'client');
create type invoice_status as enum ('open', 'paid', 'void', 'uncollectible');

-- ----- 1. clients (the "pods") -------------------------------
create table public.clients (
  id                      uuid primary key default gen_random_uuid(),
  name                    text        not null,
  slug                    text        not null unique,          -- used in the URL: /acme-plumbing
  retell_agent_id         text,                                  -- which Retell agent feeds this pod
  billing_mode            billing_mode not null default 'per_minute',
  rate_per_minute_cents   integer     not null default 40,       -- what WE charge the client (e.g. 40 = $0.40)
  cost_per_minute_cents   integer     not null default 15,       -- what Retell charges US (for margin math)
  monthly_price_cents     integer     not null default 0,        -- flat retainer, if billing_mode includes it
  stripe_customer_id      text,
  stripe_subscription_id  text,
  status                  text        not null default 'active', -- active | paused | archived
  created_at              timestamptz not null default now()
);

-- ----- 2. profiles (who can log in; links auth.users -> a client)
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  client_id   uuid references public.clients (id) on delete set null,  -- null for admins
  role        user_role   not null default 'client',
  email       text,
  created_at  timestamptz not null default now()
);

-- ----- 3. calls (every call + cost + what we billed) ---------
create table public.calls (
  id                uuid primary key default gen_random_uuid(),
  client_id         uuid not null references public.clients (id) on delete cascade,
  retell_call_id    text not null unique,            -- UNIQUE = idempotency, never double-insert a call
  call_type         text,                             -- 'phone_call' | 'web_call' etc.
  started_at        timestamptz,
  duration_seconds  integer     not null default 0,
  cost_cents        numeric(12,4) not null default 0,  -- our Retell cost for this call
  billed_cents      numeric(12,4) not null default 0,  -- what the client pays for this call
  from_number       text,
  to_number         text,
  transcript        text,
  recording_url     text,
  sentiment         text,
  disconnect_reason text,
  raw               jsonb,                            -- full Retell payload, for debugging
  created_at        timestamptz not null default now()
);
create index calls_client_started_idx on public.calls (client_id, started_at desc);

-- ----- 4. invoices (monthly rollup; mirrors Stripe) ----------
create table public.invoices (
  id                uuid primary key default gen_random_uuid(),
  client_id         uuid not null references public.clients (id) on delete cascade,
  period_start      date,
  period_end        date,
  total_cents       numeric(12,2) not null default 0,
  status            invoice_status not null default 'open',
  stripe_invoice_id text,
  created_at        timestamptz not null default now()
);

-- ----- 5. usage_events (what we reported to Stripe; idempotency log)
create table public.usage_events (
  id                    uuid primary key default gen_random_uuid(),
  client_id             uuid not null references public.clients (id) on delete cascade,
  call_id               uuid references public.calls (id) on delete set null,
  minutes               numeric(10,4) not null default 0,
  stripe_meter_event_id text unique,                  -- UNIQUE = never report the same usage twice
  reported_at           timestamptz not null default now()
);

-- ----- 6. pod_agents (a pod can own MANY Retell agents) ------
--  Maps retell_agent_id -> pod. The webhook resolves calls through
--  this first, falling back to clients.retell_agent_id (legacy).
create table if not exists public.pod_agents (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.clients (id) on delete cascade,
  retell_agent_id  text not null unique,
  agent_name       text,
  label            text,                              -- per-agent display label in the call log
  created_at       timestamptz not null default now()
);

-- ----- 7. columns added after the original freeze -------------
--  Idempotent: safe to run on an existing database.
alter table public.clients
  add column if not exists retell_api_key               text,     -- per-pod Retell key (fallback: env RETELL_API_KEY)
  add column if not exists chat_rate_per_message_cents  integer not null default 0,
  add column if not exists notification_email           text,     -- call/chat summary emails go here
  add column if not exists drive_folder_id              text;     -- Google Drive folder for transcripts

alter table public.calls
  add column if not exists agent_label    text,        -- which of the pod's agents took it
  add column if not exists message_count  integer,     -- chat sessions: number of messages
  add column if not exists email_sent_at  timestamptz; -- summary-email idempotency marker

-- Chat plans (2026-10-22, see migrations/20261022_chat_plans.sql)
alter table public.clients
  add column if not exists channel                     text    not null default 'voice',   -- 'voice' | 'chat' (client-facing words)
  add column if not exists included_messages_per_month integer not null default 0,         -- allowance inside the monthly retainer
  add column if not exists message_basis               text    not null default 'agent',   -- 'agent' | 'all': what counts as a message
  add column if not exists ingest_mode                 text    not null default 'webhook'; -- 'webhook' | 'poll' (cron pulls chats)
alter table public.pod_agents
  add column if not exists channel text not null default 'voice';                          -- 'voice' | 'chat'
alter table public.calls
  add column if not exists user_message_count integer,                                     -- chat: user turns (metered count is message_count)
  add column if not exists chat_status        text;                                        -- 'ongoing' | 'ended' | 'error'

-- Stripe prices per pod (2026-10-23, see migrations/20261023_stripe_price_ids.sql)
alter table public.clients
  add column if not exists stripe_monthly_price_id text,   -- flat retainer price
  add column if not exists stripe_usage_price_id   text;   -- metered price (minutes, or tiered messages)

-- Billing start (added by hand originally; tracked in migrations/20261023_client_column_grants.sql)
alter table public.clients
  add column if not exists billing_starts_at timestamptz;  -- calls before this are tests, never billed

-- Summary email detail (2026-12-17, see migrations/20261217_summary_email_mode.sql)
alter table public.clients
  add column if not exists summary_email_mode text not null default 'full';  -- 'full' | 'minimal' (no excerpt, no recording link)

-- Client logins read only the columns the portal shows; secrets and cost
-- basis stay admin/service-role only (migrations/20261023_client_column_grants.sql).
revoke select on public.clients from anon, authenticated;
grant select (
  id, name, slug, billing_mode, rate_per_minute_cents, monthly_price_cents,
  status, created_at, billing_starts_at, stripe_customer_id,
  channel, included_messages_per_month, chat_rate_per_message_cents, message_basis
) on public.clients to authenticated;

-- ============================================================
--  ROW-LEVEL SECURITY  — this is what walls each client off.
--  security-definer helpers avoid recursive policy checks.
-- ============================================================
create or replace function public.current_client_id()
  returns uuid language sql stable security definer set search_path = public as $$
  select client_id from public.profiles where id = auth.uid()
$$;

create or replace function public.is_admin()
  returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
$$;

alter table public.clients      enable row level security;
alter table public.profiles     enable row level security;
alter table public.calls        enable row level security;
alter table public.invoices     enable row level security;
alter table public.usage_events enable row level security;
alter table public.pod_agents   enable row level security;

-- admins: full access to everything
create policy admin_all_clients      on public.clients      for all using (public.is_admin()) with check (public.is_admin());
create policy admin_all_profiles     on public.profiles     for all using (public.is_admin()) with check (public.is_admin());
create policy admin_all_calls        on public.calls        for all using (public.is_admin()) with check (public.is_admin());
create policy admin_all_invoices     on public.invoices     for all using (public.is_admin()) with check (public.is_admin());
create policy admin_all_usage        on public.usage_events for all using (public.is_admin()) with check (public.is_admin());
create policy admin_all_pod_agents   on public.pod_agents   for all using (public.is_admin()) with check (public.is_admin());

-- clients: read ONLY their own pod's data
create policy client_read_own_client   on public.clients      for select using (id = public.current_client_id());
create policy client_read_own_profile  on public.profiles     for select using (id = auth.uid());
create policy client_read_own_calls    on public.calls        for select using (client_id = public.current_client_id());
create policy client_read_own_invoices on public.invoices     for select using (client_id = public.current_client_id());
create policy client_read_own_agents   on public.pod_agents   for select using (client_id = public.current_client_id());

-- One login, several pods (2026-12-17, see migrations/20261217_multi_pod_logins.sql).
-- profiles.client_id is the primary pod; profile_clients grants extra ones, and
-- the four client read policies above are replaced by can_access_client().
create table if not exists public.profile_clients (
  profile_id  uuid not null references public.profiles (id) on delete cascade,
  client_id   uuid not null references public.clients (id)  on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (profile_id, client_id)
);
alter table public.profile_clients enable row level security;
create policy admin_all_profile_clients   on public.profile_clients for all using (public.is_admin()) with check (public.is_admin());
create policy client_read_own_memberships on public.profile_clients for select using (profile_id = auth.uid());

create or replace function public.can_access_client(cid uuid)
  returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles
                  where id = auth.uid() and client_id = cid)
      or exists (select 1 from public.profile_clients
                  where profile_id = auth.uid() and client_id = cid)
$$;

drop policy client_read_own_client   on public.clients;
drop policy client_read_own_calls    on public.calls;
drop policy client_read_own_invoices on public.invoices;
drop policy client_read_own_agents   on public.pod_agents;
create policy client_read_own_client   on public.clients    for select using (public.can_access_client(id));
create policy client_read_own_calls    on public.calls      for select using (public.can_access_client(client_id));
create policy client_read_own_invoices on public.invoices   for select using (public.can_access_client(client_id));
create policy client_read_own_agents   on public.pod_agents for select using (public.can_access_client(client_id));

-- Google Drive drop (supabase/migrations/20261221_drive_drop.sql): per-pod
-- destination and one row per call per file. Service-role only: RLS on, no
-- policies, and the anon/authenticated grants are removed at the end of this file.
create table if not exists public.drive_destinations (
  client_id             uuid primary key references public.clients (id) on delete cascade,
  enabled               boolean not null default false,
  shared_drive_id       text not null,
  root_folder_id        text,
  transcripts_folder_id text not null,
  recordings_folder_id  text not null,
  file_prefix           text not null,
  time_zone             text not null default 'America/New_York',
  time_zone_label       text not null default 'ET',
  alert_email           text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create table if not exists public.call_drive_files (
  call_id     uuid not null references public.calls (id)   on delete cascade,
  client_id   uuid not null references public.clients (id) on delete cascade,
  kind        text not null check (kind in ('transcript', 'recording')),
  status      text not null default 'pending'
              check (status in ('pending', 'done', 'failed', 'skipped')),
  file_id     text,
  file_name   text,
  error       text,
  attempts    integer not null default 0,
  claimed_at  timestamptz,
  alerted_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (call_id, kind)
);
create index if not exists call_drive_files_client_status_idx
  on public.call_drive_files (client_id, status);
alter table public.drive_destinations enable row level security;
alter table public.call_drive_files   enable row level security;

-- NOTE: webhooks (Retell/Stripe) write using the service-role key, which BYPASSES RLS by design.
-- Clients have NO insert/update/delete policies, so they can only ever read their own rows.

-- ============================================================
--  ROLE GRANTS — required when applying via the Management API
--  (the dashboard SQL editor applies these automatically; the API does not).
--  RLS still gates anon/authenticated; service_role bypasses RLS.
-- ============================================================
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
grant all on all routines in schema public to anon, authenticated, service_role;

-- Drive drop tables stay service-role only (after the blanket grants above).
revoke all on public.drive_destinations from anon, authenticated;
revoke all on public.call_drive_files   from anon, authenticated;
