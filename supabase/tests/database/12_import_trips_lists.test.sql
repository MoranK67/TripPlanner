-- LIST-6 (20261130140000_list6_import_trips_lists.sql): import_trips restores trips[].lists
-- atomically; import_trip_lists runs on the same shared helpers.
-- Run with supabase/tests/run-db-tests.mjs (prepends _helpers.sql; everything is rolled back).

-- One valid trip as JSON (2026-03-01 09:00 → 2026-03-03 18:00), optionally with lists.
create function tests.lt_trip(
  p_name text default 'Restored',
  p_lists jsonb default null,
  p_activities jsonb default '[]'::jsonb
)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'name', p_name, 'start_date', '2026-03-01', 'start_minute', 540,
    'end_date', '2026-03-03', 'end_minute', 1080, 'color_cursor', 3,
    'activities', p_activities)
    || case when p_lists is null then '{}'::jsonb else jsonb_build_object('lists', p_lists) end;
$$;

-- A valid list with n items 'i1'..'in'.
create function tests.lt_list(p_title text default 'L', p_n integer default 0)
returns jsonb
language sql
as $$
  select jsonb_build_object('title', p_title, 'kind', 'todo',
    'items', coalesce((select jsonb_agg(jsonb_build_object('text', 'i' || g) order by g)
                       from generate_series(1, p_n) g), '[]'::jsonb));
$$;

-- import_trips as user A, as an error string.
create function tests.lt_err(p_input jsonb)
returns text
language plpgsql
as $$
declare
  v text;
begin
  perform tests.authenticate_as(tests.user_a());
  v := tests.err_full(format('select public.import_trips(%L::jsonb)', p_input));
  perform tests.clear_auth();
  return v;
end;
$$;

create function tests.a_trip_count() returns bigint language sql
as $$ select count(*) from public.trips where owner_id = tests.user_a() $$;

create function tests.a_list_count() returns bigint language sql
as $$ select count(*) from public.trip_lists l join public.trips t on t.id = l.trip_id
      where t.owner_id = tests.user_a() $$;

grant execute on all functions in schema tests to authenticated, anon;

-- ---------------------------------------------------------------------------------------------
create function tests.test_01_helpers_and_grants()
returns setof text
language plpgsql
as $fn$
begin
  return next ok(has_function_privilege('authenticated', 'private.validate_list_payload(jsonb, text)', 'EXECUTE'),
    'authenticated can run validate_list_payload (needed by invoker RPCs)');
  return next ok(has_function_privilege('authenticated', 'private.insert_list_payload(uuid, jsonb)', 'EXECUTE'),
    'authenticated can run insert_list_payload');
  return next ok(not has_function_privilege('anon', 'private.validate_list_payload(jsonb, text)', 'EXECUTE'), 'anon cannot validate');
  return next ok(not has_function_privilege('anon', 'private.insert_list_payload(uuid, jsonb)', 'EXECUTE'), 'anon cannot insert');
  return next ok(not has_function_privilege('service_role', 'private.insert_list_payload(uuid, jsonb)', 'EXECUTE'), 'service_role cannot insert');
  return next ok(
    not exists (select 1 from pg_proc where prosecdef and oid in (
      'private.validate_list_payload(jsonb, text)'::regprocedure,
      'private.insert_list_payload(uuid, jsonb)'::regprocedure,
      'public.import_trips(jsonb)'::regprocedure,
      'public.import_trip_lists(uuid, jsonb)'::regprocedure)),
    'helpers and RPCs are SECURITY INVOKER');
  return next ok(has_function_privilege('authenticated', 'public.import_trips(jsonb)', 'EXECUTE'), 'import_trips still granted');
  return next ok(not has_function_privilege('anon', 'public.import_trips(jsonb)', 'EXECUTE'), 'anon still cannot import_trips');
  return next ok(not has_function_privilege('service_role', 'public.import_trip_lists(uuid, jsonb)', 'EXECUTE'),
    'import_trip_lists still revoked from service_role');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_02_happy_path_with_lists()
returns setof text
language plpgsql
as $fn$
declare
  v_res jsonb;
  t1 uuid;
  t2 uuid;
  l1 uuid;
begin
  perform tests.authenticate_as(tests.user_a());
  v_res := public.import_trips(jsonb_build_array(
    tests.lt_trip('With lists', $j$[
      {"title": " Packing ", "kind": "packing", "color": "#DAD4FA", "checkable": false,
       "items": [{"text": "Passport", "checked": true}, {"text": " Socks "}, {"text": "Hat", "checked": null}]},
      {"title": "Notes", "kind": "notes"},
      {"title": "Todo", "kind": "todo", "items": null, "color": null}
    ]$j$::jsonb,
      jsonb_build_array(jsonb_build_object('name', 'Museum', 'duration_minutes', 60, 'color', '#123456'))),
    tests.lt_trip('Empty lists', '[]'::jsonb),
    tests.lt_trip('No lists key')));
  perform tests.clear_auth();

  t1 := (v_res #>> '{trips,0,trip,id}')::uuid;
  t2 := (v_res #>> '{trips,1,trip,id}')::uuid;
  return next is(jsonb_array_length(v_res -> 'trips'), 3, 'three trips restored');
  return next is((v_res #>> '{trips,0,activity_count}')::integer, 1, 'activity_count unchanged');
  return next is((v_res #>> '{trips,0,list_count}')::integer, 3, 'list_count of trip 1');
  return next is((v_res #>> '{trips,0,list_item_count}')::integer, 3, 'list_item_count of trip 1');
  return next is((v_res #>> '{trips,1,list_count}')::integer, 0, 'empty lists array → 0');
  return next is((v_res #>> '{trips,2,list_count}')::integer, 0, 'no lists key → 0');
  return next is((v_res #>> '{trips,2,list_item_count}')::integer, 0, 'no lists key → 0 items');
  return next is(
    (select array_agg(title order by position) from public.trip_lists where trip_id = t1),
    array['Packing', 'Notes', 'Todo'], 'lists in array order, trimmed');
  return next is(
    (select array_agg(position order by position) from public.trip_lists where trip_id = t1),
    array[1, 2, 3], 'list positions 1..n');
  l1 := (select id from public.trip_lists where trip_id = t1 and position = 1);
  return next ok(
    (select color = '#DAD4FA' and not checkable and kind = 'packing' from public.trip_lists where id = l1),
    'colour, checkable, kind restored');
  return next ok(not (select checkable from public.trip_lists where trip_id = t1 and position = 2),
    'notes list defaults to not checkable');
  return next is(
    (select array_agg(text order by position) from public.trip_list_items where list_id = l1),
    array['Passport', 'Socks', 'Hat'], 'items in order, trimmed');
  return next is(
    (select array_agg(checked order by position) from public.trip_list_items where list_id = l1),
    array[true, false, false], 'checked restored, default false');
  return next is(
    (select array_agg(position order by position) from public.trip_list_items where list_id = l1),
    array[1, 2, 3], 'item positions 1..n');
  return next is((select count(*) from public.trip_lists where trip_id = t2), 0::bigint, 'trip 2 has no lists');
  return next is((select color_cursor from public.trips where id = t1), 3, 'file colour cursor still wins');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_03_invalid_list_rolls_back_everything()
returns setof text
language plpgsql
as $fn$
declare
  v_before_trips bigint := tests.a_trip_count();
  v_before_lists bigint := tests.a_list_count();
  good jsonb := tests.lt_trip('Good', jsonb_build_array(tests.lt_list('ok', 2)),
    jsonb_build_array(jsonb_build_object('name', 'Museum', 'duration_minutes', 60, 'color', '#123456')));
begin
  -- Each case: trip 1 is fully valid, trip 2 carries the bad list.
  return next is(tests.lt_err(jsonb_build_array(good, tests.lt_trip('Bad', '{}'::jsonb))),
    'P0001 TP_VALIDATION [trip:2:lists]', 'lists not an array');
  return next is(tests.lt_err(jsonb_build_array(good, tests.lt_trip('Bad', '[1]'::jsonb))),
    'P0001 TP_VALIDATION [trip:2:list:1]', 'list not an object');
  return next is(tests.lt_err(jsonb_build_array(good, tests.lt_trip('Bad',
      jsonb_build_array(tests.lt_list(), tests.lt_list('   '))))),
    'P0001 TP_VALIDATION [trip:2:list:2:title]', 'blank title');
  return next is(tests.lt_err(jsonb_build_array(good, tests.lt_trip('Bad',
      jsonb_build_array(tests.lt_list() || '{"kind":"shopping"}')))),
    'P0001 TP_VALIDATION [trip:2:list:1:kind]', 'bad kind');
  return next is(tests.lt_err(jsonb_build_array(good, tests.lt_trip('Bad',
      jsonb_build_array(tests.lt_list() || '{"color":"red"}')))),
    'P0001 TP_VALIDATION [trip:2:list:1:color]', 'bad colour');
  return next is(tests.lt_err(jsonb_build_array(good, tests.lt_trip('Bad',
      jsonb_build_array(tests.lt_list() || '{"checkable":1}')))),
    'P0001 TP_VALIDATION [trip:2:list:1:checkable]', 'bad checkable');
  return next is(tests.lt_err(jsonb_build_array(good, tests.lt_trip('Bad',
      jsonb_build_array(tests.lt_list() || '{"items":"x"}')))),
    'P0001 TP_VALIDATION [trip:2:list:1:items]', 'items not an array');
  return next is(tests.lt_err(jsonb_build_array(good, tests.lt_trip('Bad',
      jsonb_build_array(tests.lt_list() || '{"items":[{"text":"a"},"x"]}')))),
    'P0001 TP_VALIDATION [trip:2:list:1:item:2]', 'item not an object');
  return next is(tests.lt_err(jsonb_build_array(good, tests.lt_trip('Bad',
      jsonb_build_array(tests.lt_list() || jsonb_build_object('items', jsonb_build_array(jsonb_build_object('text', E'a\nb'))))))),
    'P0001 TP_VALIDATION [trip:2:list:1:item:1:text]', 'control character in item text');
  return next is(tests.lt_err(jsonb_build_array(good, tests.lt_trip('Bad',
      jsonb_build_array(tests.lt_list() || '{"items":[{"text":"a","checked":"yes"}]}')))),
    'P0001 TP_VALIDATION [trip:2:list:1:item:1:checked]', 'bad checked');

  return next is(tests.a_trip_count(), v_before_trips, 'no trip stored by any failed import');
  return next is(tests.a_list_count(), v_before_lists, 'no list stored by any failed import');
  return next is((select count(*) from public.activities a join public.trips t on t.id = a.trip_id
                  where t.owner_id = tests.user_a()), 0::bigint, 'no activity stored by any failed import');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_04_limits()
returns setof text
language plpgsql
as $fn$
declare
  v_30 jsonb := (select jsonb_agg(tests.lt_list('l' || g)) from generate_series(1, 30) g);
  v_31 jsonb := (select jsonb_agg(tests.lt_list('l' || g)) from generate_series(1, 31) g);
  v_res jsonb;
begin
  return next is(tests.lt_err(jsonb_build_array(tests.lt_trip('A'), tests.lt_trip('B', v_31))),
    'P0001 TP_LIMIT [trip:2:too_many_lists]', '31 lists in trip 2');
  return next is(tests.lt_err(jsonb_build_array(tests.lt_trip('A',
      jsonb_build_array(tests.lt_list('a', 1), tests.lt_list('b', 301))))),
    'P0001 TP_LIMIT [trip:1:list:2:too_many_items]', '301 items in list 2 of trip 1');
  return next is(tests.a_trip_count(), 0::bigint, 'nothing stored');

  perform tests.authenticate_as(tests.user_a());
  v_res := public.import_trips(jsonb_build_array(
    tests.lt_trip('Full', v_30),
    tests.lt_trip('Big list', jsonb_build_array(tests.lt_list('big', 300)))));
  perform tests.clear_auth();
  return next is((v_res #>> '{trips,0,list_count}')::integer, 30, '30 lists in one trip allowed');
  return next is((v_res #>> '{trips,1,list_item_count}')::integer, 300, '300 items in one list allowed');
  return next is(tests.a_list_count(), 31::bigint, 'all lists stored');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_05_old_payloads_unchanged()
returns setof text
language plpgsql
as $fn$
declare
  v_res jsonb;
  v_old jsonb := jsonb_build_array(tests.lt_trip('Old', null,
    jsonb_build_array(jsonb_build_object('name', 'Museum', 'duration_minutes', 60, 'color', '#123456',
                                         'scheduled_date', '2026-03-02', 'start_minute', 600))));
begin
  perform tests.authenticate_as(tests.user_a());
  v_res := public.import_trips(v_old);
  perform tests.clear_auth();

  return next ok(not (v_old -> 0 ? 'lists'), 'payload has no lists key');
  return next is(
    (select array_agg(k order by k) from jsonb_object_keys(v_res -> 'trips' -> 0) k),
    array['activity_count', 'list_count', 'list_item_count', 'trip'],
    'result entry keeps trip / activity_count and adds list_count / list_item_count');
  return next is(jsonb_object_keys(v_res), 'trips', 'top-level result unchanged');
  return next is((v_res #>> '{trips,0,activity_count}')::integer, 1, 'activity_count');
  return next is(v_res #>> '{trips,0,trip,name}', 'Old', 'trip row returned');
  return next is((v_res #>> '{trips,0,list_count}')::integer, 0, 'list_count 0');
  return next is(tests.a_list_count(), 0::bigint, 'no lists created');
  return next is(
    (select a.start_minute from public.activities a join public.trips t on t.id = a.trip_id
     where t.owner_id = tests.user_a()),
    600::smallint, 'placed activity restored as before');
  -- An old-style validation error keeps its detail.
  return next is(tests.lt_err(jsonb_build_array(tests.lt_trip('') )),
    'P0001 TP_VALIDATION [trip:1:name]', 'old trip-level detail unchanged');
  -- Trip fields and activities are validated before lists.
  return next is(tests.lt_err(jsonb_build_array(tests.lt_trip('', '[1]'::jsonb))),
    'P0001 TP_VALIDATION [trip:1:name]', 'trip fields are checked before lists');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
-- import_trip_lists on the shared helpers: details unchanged (spot checks; 11_trip_lists has
-- the full set).
create function tests.test_06_import_trip_lists_unchanged()
returns setof text
language plpgsql
as $fn$
declare
  t uuid := tests.make_trip(tests.user_a());
  t_b uuid := tests.make_trip(tests.user_b());
  v_res jsonb;
  v_lists text;
  v_title text;
  v_items text;
  v_empty text;
  v_foreign text;
begin
  perform tests.authenticate_as(tests.user_a());
  v_res := public.import_trip_lists(t, jsonb_build_array(tests.lt_list('One', 2)));
  v_lists := tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '{}'));
  v_empty := tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[]'));
  v_title := tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[{"title":"","kind":"todo"}]'));
  v_items := tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
    jsonb_build_array(tests.lt_list('a'), tests.lt_list('b', 301))));
  v_foreign := tests.err_full(format('select public.import_trip_lists(%L, %L)', t_b, jsonb_build_array(tests.lt_list())));
  perform tests.clear_auth();

  return next is(
    (select array_agg(k order by k) from jsonb_object_keys(v_res -> 'lists' -> 0) k),
    array['item_count', 'list'], 'result shape unchanged');
  return next is((v_res #>> '{lists,0,item_count}')::integer, 2, 'item_count');
  return next is(v_lists, 'P0001 TP_VALIDATION [lists]', 'not an array');
  return next is(v_empty, 'P0001 TP_VALIDATION [lists]', 'empty array still rejected');
  return next is(v_title, 'P0001 TP_VALIDATION [list:1:title]', 'unprefixed list detail');
  return next is(v_items, 'P0001 TP_LIMIT [list:2:too_many_items]', 'unprefixed item limit detail');
  return next is(v_foreign, 'P0001 TP_NOT_FOUND [trip]', 'other user''s trip');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
-- Import-wide cap (20261130150000_list6_import_list_items_cap.sql): > 20000 list items in one
-- call → TP_LIMIT too_many_list_items_total, before any validation or write.
-- "Accepted" is shown without writing 20000 rows (keeps the test fast): with exactly 20000
-- items the cap passes and the call fails later, on a deliberately bad trip name in the last
-- trip, so the error is TP_VALIDATION instead of TP_LIMIT.
create function tests.test_07_list_items_total_cap()
returns setof text
language plpgsql
as $fn$
declare
  -- 30 lists x 300 items = 9000 per full trip.
  v_full jsonb := (select jsonb_agg(tests.lt_list('l' || g, 300)) from generate_series(1, 30) g);
  -- 8 lists x 250 = 2000; the "plus one" variant has 2001.
  v_rest jsonb := (select jsonb_agg(tests.lt_list('r' || g, 250)) from generate_series(1, 8) g);
  v_rest_plus jsonb := v_rest - 7 || jsonb_build_array(tests.lt_list('r8', 251));
  v_items_20000 bigint;
  v_items_20001 bigint;
begin
  select sum(jsonb_array_length(l -> 'items')) into v_items_20000
  from jsonb_array_elements(v_full || v_full || v_rest) l;
  select sum(jsonb_array_length(l -> 'items')) into v_items_20001
  from jsonb_array_elements(v_full || v_full || v_rest_plus) l;
  return next is(v_items_20000, 20000::bigint, 'fixture: 20000 items');
  return next is(v_items_20001, 20001::bigint, 'fixture: 20001 items');

  return next is(tests.lt_err(jsonb_build_array(
      tests.lt_trip('A', v_full), tests.lt_trip('B', v_full), tests.lt_trip('C', v_rest_plus))),
    'P0001 TP_LIMIT [too_many_list_items_total]', '20001 list items → TP_LIMIT');
  -- The cap is checked before validation: an invalid name in trip 1 does not mask it.
  return next is(tests.lt_err(jsonb_build_array(
      tests.lt_trip('', v_full), tests.lt_trip('B', v_full), tests.lt_trip('C', v_rest_plus))),
    'P0001 TP_LIMIT [too_many_list_items_total]', 'cap is checked before any validation');
  return next is(tests.lt_err(jsonb_build_array(
      tests.lt_trip('A', v_full), tests.lt_trip('B', v_full), tests.lt_trip('', v_rest))),
    'P0001 TP_VALIDATION [trip:3:name]', '20000 list items pass the cap (fails later on validation)');
  return next is(tests.a_trip_count(), 0::bigint, 'nothing stored');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
-- Rollback after writes: trip 1 (with lists and items) is inserted, then trip 2's activities
-- overlap → TP_OVERLAP (SQLSTATE 23P01, as everywhere in the contract) and nothing remains.
create function tests.test_08_rollback_after_list_writes()
returns setof text
language plpgsql
as $fn$
declare
  v_trips bigint;
  v_lists bigint;
  v_items bigint;
  v_overlap jsonb := jsonb_build_array(
    jsonb_build_object('name', 'One', 'duration_minutes', 60, 'color', '#123456',
                       'scheduled_date', '2026-03-02', 'start_minute', 600),
    jsonb_build_object('name', 'Two', 'duration_minutes', 60, 'color', '#123456',
                       'scheduled_date', '2026-03-02', 'start_minute', 630));
begin
  perform tests.make_trip(tests.user_a());  -- existing data that must stay as it is
  v_trips := tests.a_trip_count();
  v_lists := tests.a_list_count();
  v_items := (select count(*) from public.trip_list_items i join public.trip_lists l on l.id = i.list_id
              join public.trips t on t.id = l.trip_id where t.owner_id = tests.user_a());

  return next is(tests.lt_err(jsonb_build_array(
      tests.lt_trip('Valid', jsonb_build_array(tests.lt_list('a', 3), tests.lt_list('b', 2))),
      tests.lt_trip('Overlap', jsonb_build_array(tests.lt_list('c', 1)), v_overlap))),
    '23P01 TP_OVERLAP [overlap]', 'overlap in trip 2 fails after trip 1''s lists were written');
  return next is(tests.a_trip_count(), v_trips, 'trip count unchanged');
  return next is(tests.a_list_count(), v_lists, 'list count unchanged');
  return next is(
    (select count(*) from public.trip_list_items i join public.trip_lists l on l.id = i.list_id
     join public.trips t on t.id = l.trip_id where t.owner_id = tests.user_a()),
    v_items, 'list item count unchanged');
  return next is((select count(*) from public.trips where name in ('Valid', 'Overlap')), 0::bigint,
    'neither imported trip exists');
end;
$fn$;

-- Remaining list detail shapes inside import_trips.
create function tests.test_09_more_list_details()
returns setof text
language plpgsql
as $fn$
begin
  return next is(tests.lt_err(jsonb_build_array(tests.lt_trip('A'), tests.lt_trip('B',
      jsonb_build_array(tests.lt_list(), tests.lt_list() || '{"title":5}')))),
    'P0001 TP_VALIDATION [trip:2:list:2:title]', 'non-string title');
  return next is(tests.lt_err(jsonb_build_array(tests.lt_trip('A',
      jsonb_build_array(tests.lt_list() - 'kind')))),
    'P0001 TP_VALIDATION [trip:1:list:1:kind]', 'missing kind');
  return next is(tests.a_trip_count(), 0::bigint, 'nothing stored');
end;
$fn$;
