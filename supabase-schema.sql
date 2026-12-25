-- Run this in Supabase → SQL Editor

create table if not exists subscribers (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references auth.users on delete cascade not null,
  name       text,
  email      text,
  country    text,
  status     text default 'active',   -- active | canceled
  created_at timestamptz default now()
);

create table if not exists payments (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references auth.users on delete cascade not null,
  amount     integer default 2000,    -- cents ($20.00)
  paid_at    timestamptz default now()
);

-- Allow anyone to insert their own subscriber record
alter table subscribers enable row level security;
create policy "Users manage own row" on subscribers
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Admin (your email) can read all rows
create policy "Admin reads all subscribers" on subscribers
  for select using (
    (select email from auth.users where id = auth.uid()) = 'sk.8trboi247@live.com'
  );

alter table payments enable row level security;
create policy "Users manage own payments" on payments
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "Admin reads all payments" on payments
  for select using (
    (select email from auth.users where id = auth.uid()) = 'sk.8trboi247@live.com'
  );

-- Watchlist table
create table if not exists watchlist (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references auth.users on delete cascade not null,
  symbol     text not null,
  added_at   timestamptz default now(),
  unique(user_id, symbol)
);

alter table watchlist enable row level security;
create policy "Users manage own watchlist" on watchlist
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- The admin's paper portfolio, shared by the website and the iPhone app. Every save must name
-- the next revision, so when two devices save at once only the first succeeds.
create table if not exists paper_portfolios (
  user_id    uuid primary key references auth.users on delete cascade,
  revision   bigint not null default 1 check (revision > 0),
  portfolio  jsonb not null check (
    jsonb_typeof(portfolio) = 'object' and portfolio ? 'account' and jsonb_typeof(portfolio -> 'account') = 'object'),
  updated_at timestamptz not null default now()
);
alter table paper_portfolios enable row level security;
revoke all on paper_portfolios from anon, authenticated;
grant select on paper_portfolios to authenticated;
grant insert (user_id, portfolio) on paper_portfolios to authenticated;
grant update (portfolio, revision) on paper_portfolios to authenticated;
create policy "Private portfolio" on paper_portfolios
  for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create or replace function paper_revision_guard() returns trigger language plpgsql set search_path to '' as $$
begin
  if new.revision <> old.revision + 1 then raise exception 'Stale portfolio'; end if;
  new.updated_at = clock_timestamp();
  return new;
end $$;
create trigger check_paper_revision before update on paper_portfolios
  for each row execute function paper_revision_guard();

-- One row per desk trade that a device has taken on for live trading. The primary key lets only
-- one device win, so the website and the app cannot both buy the same trade.
create table if not exists live_trade_claims (
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  trade_id   text not null check (length(trade_id) between 1 and 80),
  device_id  text not null check (length(device_id) between 1 and 80),
  claimed_at timestamptz not null default now(),
  primary key (user_id, trade_id)
);
alter table live_trade_claims enable row level security;
revoke all on live_trade_claims from anon, authenticated;
grant select on live_trade_claims to authenticated;
grant insert (trade_id, device_id) on live_trade_claims to authenticated;
create policy "Read own claims" on live_trade_claims
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Add own claims" on live_trade_claims
  for insert to authenticated with check ((select auth.uid()) = user_id);
