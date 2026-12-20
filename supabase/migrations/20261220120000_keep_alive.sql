-- KA-1: keep-alive RPC, so the free Supabase project stops pausing.
--
-- Why: a free project is paused after ~7 days without database activity. The keep-alive
-- workflow used to send a query that anon is NOT allowed to run (GET /rest/v1/trips -> 401,
-- 42501). Those pings succeeded on 4.12, yet the project was paused by 7.12: a rejected query
-- evidently does not count as activity. This RPC does a real write instead.
--
-- Contract (used by .github/workflows/keep-alive.yml):
--   POST /rest/v1/rpc/keep_alive   body {}   headers: apikey (publishable key)
--   -> 200, body = JSON string with the new timestamp, e.g. "2026-12-20T12:00:00.123456+00:00"
--
-- Additive only: one new table in the (not exposed) `private` schema, one new function.
--
-- Security:
--   * private.keep_alive has exactly one row (id = 1, enforced by a check) and holds no user
--     data. anon / authenticated get no grants on it and no usage on schema `private`; RLS is
--     enabled with no policies as a second fence. Only the function below touches it.
--   * public.keep_alive() is SECURITY DEFINER (runs as its owner) with an empty search_path and
--     fully qualified names. It takes no arguments, reads nothing from the caller and returns
--     only the time of this ping.
--   * Abuse is harmless: anyone holding the publishable key can call it, but every call just
--     updates that one row (pinged_at, ping_count). No table grows, no user data is touched.

create table private.keep_alive (
  id smallint primary key default 1 check (id = 1),
  pinged_at timestamptz not null default now(),
  ping_count bigint not null default 0
);

comment on table private.keep_alive is
  'KA-1: single-row heartbeat written by public.keep_alive() so the free project does not pause.';

insert into private.keep_alive (id) values (1);

alter table private.keep_alive enable row level security;
revoke all on table private.keep_alive from public, anon, authenticated;

create function public.keep_alive()
returns timestamptz
language sql
volatile
security definer
set search_path = ''
as $$
  update private.keep_alive
  set pinged_at = now(),
      ping_count = ping_count + 1
  where id = 1
  returning pinged_at;
$$;

comment on function public.keep_alive() is
  'KA-1: keep-alive heartbeat. Updates the single row of private.keep_alive and returns the new '
  'pinged_at. Callable by anon; harmless if abused (one-row update, no user data).';

revoke all on function public.keep_alive() from public, anon, authenticated;
grant execute on function public.keep_alive() to anon, authenticated;
