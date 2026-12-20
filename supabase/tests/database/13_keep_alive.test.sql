-- KA-1 keep-alive RPC (20261220120000_keep_alive.sql): anon can call it and it really writes,
-- anon cannot touch the table directly, the function is hardened, and no app data changes.
-- Run with supabase/tests/run-db-tests.mjs (prepends _helpers.sql; rolled back).
--
-- now() is fixed inside one transaction, so "pinged_at advances" is tested by back-dating the
-- row first (as postgres) and checking the call moves it to now().

-- Fingerprint of all app data in trips and activities (as postgres, which bypasses RLS).
create function tests.app_data_fingerprint()
returns text
language sql
as $$
  select md5(
    coalesce((select string_agg(to_jsonb(t)::text, '|' order by t.id) from public.trips t), '')
    || '#' ||
    coalesce((select string_agg(to_jsonb(a)::text, '|' order by a.id) from public.activities a), '')
  );
$$;

grant execute on all functions in schema tests to authenticated, anon;

create function tests.test_01_table_shape()
returns setof text
language plpgsql
as $fn$
begin
  return next has_table('private', 'keep_alive', 'private.keep_alive exists');
  return next is((select count(*)::integer from private.keep_alive), 1, 'it has exactly one row');
  return next is((select id::integer from private.keep_alive), 1, 'the row has id 1');
  return next ok(tests.violated('insert into private.keep_alive (id) values (2)') like '23514%',
    'a second row with another id is rejected by the check');
  return next ok(tests.violated('insert into private.keep_alive (id) values (1)') like '23505%',
    'a second row with id 1 is rejected by the primary key');
end;
$fn$;

create function tests.test_02_function_hardening()
returns setof text
language plpgsql
as $fn$
declare
  v_oid oid := 'public.keep_alive()'::regprocedure;
begin
  return next ok((select prosecdef from pg_proc where oid = v_oid), 'keep_alive is SECURITY DEFINER');
  return next ok((select proconfig @> array['search_path=""'] from pg_proc where oid = v_oid),
    'keep_alive has an empty search_path');
  return next is((select provolatile::text from pg_proc where oid = v_oid), 'v', 'keep_alive is VOLATILE');
  return next is((select pronargs::integer from pg_proc where oid = v_oid), 0, 'keep_alive takes no arguments');
  return next is((select prorettype from pg_proc where oid = v_oid), 'timestamptz'::regtype::oid,
    'keep_alive returns timestamptz');
  return next ok(has_function_privilege('anon', v_oid, 'EXECUTE'), 'anon can execute keep_alive');
  return next ok(has_function_privilege('authenticated', v_oid, 'EXECUTE'),
    'authenticated can execute keep_alive');
  return next ok(not exists (
      select 1 from pg_proc p, aclexplode(p.proacl) acl
      where p.oid = v_oid and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'),
    'PUBLIC has no EXECUTE grant on keep_alive');
end;
$fn$;

create function tests.test_03_anon_call_advances()
returns setof text
language plpgsql
as $fn$
declare
  v_before_count bigint;
  v_ret timestamptz;
  v_ret2 timestamptz;
  v_err text;
begin
  update private.keep_alive set pinged_at = '2000-01-01 00:00:00+00' where id = 1;
  select ping_count into v_before_count from private.keep_alive where id = 1;

  perform tests.authenticate_anon();
  begin
    v_ret := public.keep_alive();
    v_err := 'ok';
  exception when others then
    v_err := sqlstate || ' ' || sqlerrm;
  end;
  perform tests.clear_auth();

  return next is(v_err, 'ok', 'anon can call keep_alive()');
  return next is(v_ret, now(), 'it returns the new pinged_at (now())');
  return next is((select pinged_at from private.keep_alive where id = 1), now(), 'pinged_at advanced to now()');
  return next is((select ping_count from private.keep_alive where id = 1), v_before_count + 1,
    'ping_count went up by one');

  perform tests.authenticate_anon();
  v_ret2 := public.keep_alive();
  perform tests.clear_auth();
  return next is((select ping_count from private.keep_alive where id = 1), v_before_count + 2,
    'a second call adds one more');
  return next is(v_ret2, now(), 'a second call returns pinged_at again');
  return next is((select count(*)::integer from private.keep_alive), 1, 'still exactly one row');

  perform tests.authenticate_as(tests.user_a());
  v_ret := public.keep_alive();
  perform tests.clear_auth();
  return next is((select ping_count from private.keep_alive where id = 1), v_before_count + 3,
    'an authenticated user can call it too');
end;
$fn$;

create function tests.test_04_no_direct_table_access()
returns setof text
language plpgsql
as $fn$
declare
  v_role text;
  v_sel text;
  v_upd text;
  v_ins text;
  v_del text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    return next ok(not has_table_privilege(v_role, 'private.keep_alive', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
      v_role || ' has no privileges on private.keep_alive');
  end loop;
  return next ok(not has_schema_privilege('anon', 'private', 'USAGE'), 'anon has no usage on schema private');

  perform tests.authenticate_anon();
  v_sel := tests.err('select * from private.keep_alive');
  v_upd := tests.err('update private.keep_alive set ping_count = 0');
  v_ins := tests.err('insert into private.keep_alive (id) values (1)');
  v_del := tests.err('delete from private.keep_alive');
  perform tests.clear_auth();
  return next ok(v_sel like '42501%', 'anon cannot select from private.keep_alive');
  return next ok(v_upd like '42501%', 'anon cannot update private.keep_alive');
  return next ok(v_ins like '42501%', 'anon cannot insert into private.keep_alive');
  return next ok(v_del like '42501%', 'anon cannot delete from private.keep_alive');

  perform tests.authenticate_as(tests.user_a());
  v_sel := tests.err('select * from private.keep_alive');
  v_upd := tests.err('update private.keep_alive set ping_count = 0');
  perform tests.clear_auth();
  return next ok(v_sel like '42501%', 'authenticated cannot select from private.keep_alive');
  return next ok(v_upd like '42501%', 'authenticated cannot update private.keep_alive');

  return next ok((select relrowsecurity from pg_class where oid = 'private.keep_alive'::regclass),
    'RLS is enabled on private.keep_alive');
end;
$fn$;

create function tests.test_05_app_data_unchanged()
returns setof text
language plpgsql
as $fn$
declare
  t uuid := tests.make_trip(tests.user_a());
  a uuid := tests.make_activity(t, 'museum', 60, '2026-03-02', 600);
  v_before text := tests.app_data_fingerprint();
begin
  perform tests.authenticate_anon();
  perform public.keep_alive();
  perform tests.clear_auth();
  perform tests.authenticate_as(tests.user_a());
  perform public.keep_alive();
  perform tests.clear_auth();

  return next is(tests.app_data_fingerprint(), v_before, 'trips and activities are unchanged');
  return next ok(exists (select 1 from public.activities where id = a), 'the fixture activity is still there');
end;
$fn$;
