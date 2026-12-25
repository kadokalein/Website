-- The Trading Desk on the server: switches and status (desk_server), its private state, a price
-- history cache and a run log. Only the site's admin has a row; nobody can add one from the site,
-- because the server trades with the admin's Coinbase key.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table public.desk_server (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  live_mode text not null default 'off' check (live_mode in ('off','auto')),
  notify jsonb,
  status jsonb not null default '{}',
  last_run_at timestamptz,
  last_ok_at timestamptz,
  late_alert_at timestamptz
);
alter table public.desk_server enable row level security;
revoke all on public.desk_server from anon, authenticated;
grant select on public.desk_server to authenticated;
grant update (enabled, live_mode, notify) on public.desk_server to authenticated;
create policy "Read own desk server" on public.desk_server for select to authenticated using ((select auth.uid()) = user_id);
create policy "Switch own desk server" on public.desk_server for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Server only: row level security with no policies, and no grants to site users.
create table public.desk_server_state (
  user_id uuid primary key references public.desk_server(user_id) on delete cascade,
  lease uuid,
  lease_until timestamptz,
  state jsonb not null default '{}'
);
create table public.desk_server_cache (key text primary key, value text not null, updated_at timestamptz not null default now());
create table public.desk_server_runs (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(), ok boolean not null, ms integer, note text
);
create index desk_server_runs_at on public.desk_server_runs (at);
alter table public.desk_server_state enable row level security;
alter table public.desk_server_cache enable row level security;
alter table public.desk_server_runs enable row level security;
revoke all on public.desk_server_state, public.desk_server_cache, public.desk_server_runs from anon, authenticated;
grant all on public.desk_server, public.desk_server_state, public.desk_server_cache, public.desk_server_runs to service_role;

insert into public.desk_server (user_id) select id from auth.users where email = 'sk.8trboi247@live.com';
insert into public.desk_server_state (user_id) select user_id from public.desk_server;

-- One run at a time: whoever holds the lease may work, and only the holder may save.
create function public.desk_server_begin(run uuid, seconds integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.desk_server_state; d public.desk_server;
begin
  update public.desk_server_state x set lease = run, lease_until = now() + make_interval(secs => seconds)
    from public.desk_server y
    where y.user_id = x.user_id and y.enabled and (x.lease_until is null or x.lease_until < now())
    returning x.* into s;
  if not found then return null; end if;
  update public.desk_server set last_run_at = now() where user_id = s.user_id returning * into d;
  return jsonb_build_object('user_id', d.user_id, 'live_mode', d.live_mode, 'notify', d.notify, 'state', s.state);
end $$;

-- Saves the state while the lease is held, and says whether live trading is still switched on.
create function public.desk_server_save(run uuid, new_state jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare u uuid;
begin
  update public.desk_server_state set state = new_state where lease = run and lease_until > now() returning user_id into u;
  if u is null then return 'lost'; end if;
  return (select case when enabled then live_mode else 'off' end from public.desk_server where user_id = u);
end $$;

create function public.desk_server_end(run uuid, new_state jsonb, new_status jsonb, was_ok boolean, took integer, run_note text, stop_live boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare u uuid;
begin
  update public.desk_server_state set state = coalesce(new_state, state), lease = null, lease_until = null where lease = run returning user_id into u;
  if u is null then return false; end if;
  update public.desk_server set status = new_status, last_ok_at = case when was_ok then now() else last_ok_at end,
    live_mode = case when stop_live then 'off' else live_mode end where user_id = u;
  insert into public.desk_server_runs (ok, ms, note) values (was_ok, took, left(run_note, 500));
  delete from public.desk_server_runs where at < now() - interval '30 days';
  return true;
end $$;

create function public.desk_server_runs_summary() returns jsonb
language sql security definer set search_path = '' stable as $$
  select jsonb_build_object('week', count(*), 'week_ok', count(*) filter (where ok), 'first', (select min(at) from public.desk_server_runs))
  from public.desk_server_runs where at > now() - interval '7 days'
$$;

-- The timer and the function share a random password that only the database knows.
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'desk_server_token');
create function public.desk_server_token_ok(token text) returns boolean
language sql security definer set search_path = '' stable as $$
  select coalesce((select decrypted_secret = token from vault.decrypted_secrets where name = 'desk_server_token'), false)
$$;

revoke all on function public.desk_server_begin(uuid, integer), public.desk_server_save(uuid, jsonb),
  public.desk_server_end(uuid, jsonb, jsonb, boolean, integer, text, boolean), public.desk_server_runs_summary(),
  public.desk_server_token_ok(text) from public, anon, authenticated;
grant execute on function public.desk_server_begin(uuid, integer), public.desk_server_save(uuid, jsonb),
  public.desk_server_end(uuid, jsonb, jsonb, boolean, integer, text, boolean), public.desk_server_runs_summary(),
  public.desk_server_token_ok(text) to service_role;
