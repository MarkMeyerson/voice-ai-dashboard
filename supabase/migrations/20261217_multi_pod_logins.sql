-- ============================================================
--  One login, several pods (2026-12-17)
--  A login's primary pod stays in profiles.client_id. Extra pods are rows
--  in profile_clients. Client read policies switch from "my primary pod"
--  to "my primary pod OR a pod I am a member of", so this is ADDITIVE:
--  no existing login gains or loses access until a membership row is added.
--  Idempotent; runs in one transaction so there is never a moment with no
--  client read policy. Run once in the Supabase SQL editor.
-- ============================================================
begin;

create table if not exists public.profile_clients (
  profile_id  uuid not null references public.profiles (id) on delete cascade,
  client_id   uuid not null references public.clients (id)  on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (profile_id, client_id)
);

alter table public.profile_clients enable row level security;

-- Logins may read their own memberships, nothing else; only admins and the
-- service role write them.
revoke all on public.profile_clients from anon, authenticated;
grant select on public.profile_clients to authenticated;
grant all on public.profile_clients to service_role;

drop policy if exists admin_all_profile_clients on public.profile_clients;
create policy admin_all_profile_clients on public.profile_clients
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists client_read_own_memberships on public.profile_clients;
create policy client_read_own_memberships on public.profile_clients
  for select using (profile_id = auth.uid());

-- True when the signed-in login may read pod `cid`.
create or replace function public.can_access_client(cid uuid)
  returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles
                  where id = auth.uid() and client_id = cid)
      or exists (select 1 from public.profile_clients
                  where profile_id = auth.uid() and client_id = cid)
$$;

-- Same four client read policies as before, now through can_access_client().
drop policy if exists client_read_own_client on public.clients;
create policy client_read_own_client on public.clients
  for select using (public.can_access_client(id));

drop policy if exists client_read_own_calls on public.calls;
create policy client_read_own_calls on public.calls
  for select using (public.can_access_client(client_id));

drop policy if exists client_read_own_invoices on public.invoices;
create policy client_read_own_invoices on public.invoices
  for select using (public.can_access_client(client_id));

drop policy if exists client_read_own_agents on public.pod_agents;
create policy client_read_own_agents on public.pod_agents
  for select using (public.can_access_client(client_id));

commit;

-- To give one login an extra pod (run by hand, one row, scoped by email + slug):
--   insert into public.profile_clients (profile_id, client_id)
--   select p.id, c.id from public.profiles p, public.clients c
--    where p.email = '<login email>' and c.slug = '<slug>'
--   on conflict do nothing;
--
-- To take it away again:
--   delete from public.profile_clients
--    where profile_id = (select id from public.profiles where email = '<login email>')
--      and client_id  = (select id from public.clients  where slug  = '<slug>');
