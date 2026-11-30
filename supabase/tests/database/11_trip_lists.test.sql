-- LIST-2 trip lists (20261130120000_list2_trip_lists.sql): tables, constraints, defaults,
-- limits, RLS between two users and anon, cascades, copy_trip_list, import_trip_lists and the
-- reorder helpers. Run with supabase/tests/run-db-tests.mjs (prepends _helpers.sql; rolled back).
--
-- Palette (private.palette()): 0 #FFD6E0, 1 #FFE3C2, 2 #FFF1B5.

-- Fixtures, inserted as the current role.
create function tests.make_list(
  p_trip uuid,
  p_title text default 'List',
  p_kind text default 'todo'
)
returns uuid
language sql
as $$
  insert into public.trip_lists (trip_id, title, kind) values (p_trip, p_title, p_kind)
  returning id;
$$;

create function tests.make_item(p_list uuid, p_text text default 'Item', p_checked boolean default false)
returns uuid
language sql
as $$
  insert into public.trip_list_items (list_id, text, checked) values (p_list, p_text, p_checked)
  returning id;
$$;

-- n items 'Item 1'..'Item n' (as the current role).
create function tests.make_items(p_list uuid, p_n integer)
returns void
language sql
as $$
  insert into public.trip_list_items (list_id, text)
  select p_list, 'Item ' || g from generate_series(1, p_n) g;
$$;

create function tests.list_count(p_trip uuid) returns bigint language sql
as $$ select count(*) from public.trip_lists where trip_id = p_trip $$;

create function tests.item_count(p_list uuid) returns bigint language sql
as $$ select count(*) from public.trip_list_items where list_id = p_list $$;

grant execute on all functions in schema tests to authenticated, anon;

-- ---------------------------------------------------------------------------------------------
create function tests.test_01_structure_grants_and_functions()
returns setof text
language plpgsql
as $fn$
declare
  v_table text;
  v_priv text;
begin
  return next has_table('public', 'trip_lists', 'trip_lists exists');
  return next has_table('public', 'trip_list_items', 'trip_list_items exists');
  return next columns_are('public', 'trip_lists',
    array['id', 'trip_id', 'title', 'kind', 'color', 'checkable', 'position', 'created_at', 'updated_at'],
    'trip_lists columns');
  return next columns_are('public', 'trip_list_items',
    array['id', 'list_id', 'text', 'checked', 'position', 'created_at', 'updated_at'],
    'trip_list_items columns');
  return next col_type_is('public', 'trip_lists', 'position', 'integer', 'trip_lists.position is integer');
  return next col_type_is('public', 'trip_lists', 'checkable', 'boolean', 'trip_lists.checkable is boolean');
  return next col_type_is('public', 'trip_list_items', 'checked', 'boolean', 'items.checked is boolean');
  return next col_default_is('public', 'trip_list_items', 'checked', 'false', 'items.checked defaults to false');
  return next fk_ok('public', 'trip_lists', 'trip_id', 'public', 'trips', 'id', 'trip_lists.trip_id → trips');
  return next fk_ok('public', 'trip_list_items', 'list_id', 'public', 'trip_lists', 'id', 'items.list_id → trip_lists');
  return next is(
    (select confdeltype::text from pg_constraint
     where conrelid = 'public.trip_lists'::regclass and contype = 'f'),
    'c', 'trip_lists FK cascades on delete');
  return next is(
    (select confdeltype::text from pg_constraint
     where conrelid = 'public.trip_list_items'::regclass and contype = 'f'),
    'c', 'trip_list_items FK cascades on delete');
  return next has_index('public', 'trip_lists', 'trip_lists_trip_position_idx', 'trip_lists (trip_id, position) index');
  return next has_index('public', 'trip_list_items', 'trip_list_items_list_position_idx', 'items (list_id, position) index');

  return next ok(
    (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.trip_lists'::regclass),
    'RLS enabled and forced on trip_lists');
  return next ok(
    (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.trip_list_items'::regclass),
    'RLS enabled and forced on trip_list_items');
  return next is(
    (select array_agg(policyname::text order by policyname) from pg_policies
     where schemaname = 'public' and tablename in ('trip_lists', 'trip_list_items')),
    array['trip_list_items_delete', 'trip_list_items_insert', 'trip_list_items_select', 'trip_list_items_update',
          'trip_lists_delete', 'trip_lists_insert', 'trip_lists_select', 'trip_lists_update'],
    'policies');
  return next ok(
    not exists (select 1 from pg_policies where schemaname = 'public'
                and tablename in ('trip_lists', 'trip_list_items') and roles <> '{authenticated}'),
    'every policy is for authenticated only');

  return next is(
    (select array_agg(tgname::text order by tgname) from pg_trigger
     where tgrelid = 'public.trip_lists'::regclass and not tgisinternal),
    array['trip_lists_05_normalize', 'trip_lists_10_assign_defaults', 'trip_lists_90_set_updated_at'],
    'trip_lists triggers');
  return next is(
    (select array_agg(tgname::text order by tgname) from pg_trigger
     where tgrelid = 'public.trip_list_items'::regclass and not tgisinternal),
    array['trip_list_items_05_normalize', 'trip_list_items_10_assign_defaults', 'trip_list_items_90_set_updated_at'],
    'trip_list_items triggers');

  -- Table privileges
  return next ok(has_table_privilege('authenticated', 'public.trip_lists', 'SELECT'), 'auth select lists');
  return next ok(has_table_privilege('authenticated', 'public.trip_lists', 'INSERT'), 'auth insert lists');
  return next ok(has_table_privilege('authenticated', 'public.trip_lists', 'DELETE'), 'auth delete lists');
  return next ok(not has_table_privilege('authenticated', 'public.trip_lists', 'TRUNCATE'), 'auth cannot truncate lists');
  return next ok(not has_table_privilege('authenticated', 'public.trip_list_items', 'TRUNCATE'), 'auth cannot truncate items');
  return next ok(has_column_privilege('authenticated', 'public.trip_lists', 'title', 'UPDATE'), 'auth update title');
  return next ok(has_column_privilege('authenticated', 'public.trip_lists', 'position', 'UPDATE'), 'auth update list position');
  return next ok(not has_column_privilege('authenticated', 'public.trip_lists', 'trip_id', 'UPDATE'), 'list trip_id not updatable');
  return next ok(not has_column_privilege('authenticated', 'public.trip_lists', 'id', 'UPDATE'), 'list id not updatable');
  return next ok(not has_column_privilege('authenticated', 'public.trip_lists', 'created_at', 'UPDATE'), 'list created_at not updatable');
  return next ok(has_column_privilege('authenticated', 'public.trip_list_items', 'checked', 'UPDATE'), 'auth update checked');
  return next ok(has_column_privilege('authenticated', 'public.trip_list_items', 'text', 'UPDATE'), 'auth update text');
  return next ok(not has_column_privilege('authenticated', 'public.trip_list_items', 'list_id', 'UPDATE'), 'item list_id not updatable');
  return next ok(not has_table_privilege('anon', 'public.trip_lists', 'SELECT'), 'anon cannot select lists');
  return next ok(not has_table_privilege('anon', 'public.trip_lists', 'INSERT'), 'anon cannot insert lists');
  return next ok(not has_table_privilege('anon', 'public.trip_list_items', 'SELECT'), 'anon cannot select items');
  return next ok(not has_table_privilege('anon', 'public.trip_list_items', 'INSERT'), 'anon cannot insert items');
  return next ok(not has_table_privilege('service_role', 'public.trip_lists', 'SELECT'), 'service_role has no table rights (lists)');
  return next ok(not has_table_privilege('service_role', 'public.trip_list_items', 'SELECT'), 'service_role has no table rights (items)');
  foreach v_table in array array['public.trip_lists', 'public.trip_list_items'] loop
    foreach v_priv in array array['REFERENCES', 'TRIGGER', 'MAINTAIN', 'TRUNCATE'] loop
      return next ok(not has_table_privilege('authenticated', v_table, v_priv),
        format('authenticated has no %s on %s', v_priv, v_table));
    end loop;
    -- Table-level UPDATE (all columns) is not granted; only the listed columns are.
    return next ok(
      not exists (select 1 from aclexplode((select relacl from pg_class where oid = v_table::regclass)) a
                  where a.grantee = 'authenticated'::regrole and a.privilege_type = 'UPDATE'),
      format('authenticated has no table-level UPDATE on %s', v_table));
    foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] loop
      return next ok(not has_table_privilege('service_role', v_table, v_priv),
        format('service_role has no %s on %s', v_priv, v_table));
    end loop;
    foreach v_priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] loop
      return next ok(not has_table_privilege('anon', v_table, v_priv),
        format('anon has no %s on %s', v_priv, v_table));
    end loop;
  end loop;
  foreach v_priv in array array['public.copy_trip_list(uuid, uuid)', 'public.import_trip_lists(uuid, jsonb)',
                                'public.reorder_trip_lists(uuid, uuid[])', 'public.reorder_trip_list_items(uuid, uuid[])'] loop
    return next ok(not has_function_privilege('service_role', v_priv, 'EXECUTE'),
      format('service_role cannot execute %s', v_priv));
  end loop;
  return next ok(exists (select 1 from pg_constraint where conname = 'trip_lists_position_range' and contype = 'c'),
    'trip_lists_position_range exists');
  return next ok(exists (select 1 from pg_constraint where conname = 'trip_list_items_position_range' and contype = 'c'),
    'trip_list_items_position_range exists');

  -- Functions
  return next ok(has_function_privilege('authenticated', 'public.copy_trip_list(uuid, uuid)', 'EXECUTE'), 'auth can copy');
  return next ok(has_function_privilege('authenticated', 'public.import_trip_lists(uuid, jsonb)', 'EXECUTE'), 'auth can import');
  return next ok(has_function_privilege('authenticated', 'public.reorder_trip_lists(uuid, uuid[])', 'EXECUTE'), 'auth can reorder lists');
  return next ok(has_function_privilege('authenticated', 'public.reorder_trip_list_items(uuid, uuid[])', 'EXECUTE'), 'auth can reorder items');
  return next ok(not has_function_privilege('anon', 'public.copy_trip_list(uuid, uuid)', 'EXECUTE'), 'anon cannot copy');
  return next ok(not has_function_privilege('anon', 'public.import_trip_lists(uuid, jsonb)', 'EXECUTE'), 'anon cannot import');
  return next ok(not has_function_privilege('anon', 'public.reorder_trip_lists(uuid, uuid[])', 'EXECUTE'), 'anon cannot reorder lists');
  return next ok(not has_function_privilege('anon', 'public.reorder_trip_list_items(uuid, uuid[])', 'EXECUTE'), 'anon cannot reorder items');
  return next ok(not has_function_privilege('anon', 'private.can_access_list(uuid, text)', 'EXECUTE'), 'anon cannot run can_access_list');
  return next ok(not has_function_privilege('anon', 'private.list_text_is_valid(text, integer)', 'EXECUTE'), 'anon cannot run list_text_is_valid');
  return next ok(not has_function_privilege('anon', 'private.assign_trip_list_defaults()', 'EXECUTE'), 'anon cannot run list trigger fn');
  return next ok(not has_function_privilege('anon', 'private.assign_trip_list_item_defaults()', 'EXECUTE'), 'anon cannot run item trigger fn');
  return next ok(
    not exists (select 1 from pg_proc where prosecdef and oid in (
      'public.copy_trip_list(uuid, uuid)'::regprocedure,
      'public.import_trip_lists(uuid, jsonb)'::regprocedure,
      'public.reorder_trip_lists(uuid, uuid[])'::regprocedure,
      'public.reorder_trip_list_items(uuid, uuid[])'::regprocedure,
      'private.assign_trip_list_defaults()'::regprocedure,
      'private.assign_trip_list_item_defaults()'::regprocedure,
      'private.can_access_list(uuid, text)'::regprocedure)),
    'RPCs, trigger functions and can_access_list are SECURITY INVOKER');
  return next ok(
    (select bool_and(proconfig @> array['search_path=""']) from pg_proc
     where pronamespace in ('public'::regnamespace, 'private'::regnamespace)
       and proname in ('copy_trip_list', 'import_trip_lists', 'reorder_trip_lists', 'reorder_trip_list_items',
                       'can_access_list', 'list_text_is_valid', 'assign_trip_list_defaults',
                       'assign_trip_list_item_defaults', 'normalize_trip_list', 'normalize_trip_list_item')),
    'all new functions pin search_path');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_02_constraints_and_defaults()
returns setof text
language plpgsql
as $fn$
declare
  t uuid := tests.make_trip(tests.user_a());
  l1 uuid;
  l2 uuid;
  l3 uuid;
  r public.trip_lists;
  i1 uuid;
  i2 uuid;
begin
  perform tests.authenticate_as(tests.user_a());
  l1 := tests.make_list(t, '  Packing  ', 'packing');
  l2 := tests.make_list(t, 'Notes', 'notes');
  l3 := tests.make_list(t, repeat('x', 60), 'todo');
  i1 := tests.make_item(l1, E'  socks 　');
  i2 := tests.make_item(l1, repeat('y', 300));
  perform tests.clear_auth();

  select * into r from public.trip_lists where id = l1;
  return next is(r.title, 'Packing', 'title is trimmed');
  return next is(r.position, 1, 'first list position 1');
  return next is(r.color, '#FFD6E0', 'first list gets palette colour 0');
  return next ok(r.checkable, 'packing list is checkable by default');
  return next is((select position from public.trip_lists where id = l2), 2, 'second list appended');
  return next is((select color from public.trip_lists where id = l2), '#FFE3C2', 'second list gets palette colour 1');
  return next ok(not (select checkable from public.trip_lists where id = l2), 'notes list not checkable by default');
  return next ok((select checkable from public.trip_lists where id = l3), 'todo list checkable by default');
  return next is((select char_length(title) from public.trip_lists where id = l3), 60, '60-character title ok');

  return next is((select text from public.trip_list_items where id = i1), 'socks', 'item text trimmed (JS whitespace)');
  return next is((select position from public.trip_list_items where id = i1), 1, 'first item position 1');
  return next is((select position from public.trip_list_items where id = i2), 2, 'second item appended');
  return next ok(not (select checked from public.trip_list_items where id = i1), 'checked defaults to false');
  return next is((select char_length(text) from public.trip_list_items where id = i2), 300, '300-character item ok');

  -- Explicit values are kept.
  insert into public.trip_lists (trip_id, title, kind, color, checkable, position)
  values (t, 'Explicit', 'notes', '#123456', true, 40) returning * into r;
  return next is(r.color, '#123456', 'explicit colour kept');
  return next ok(r.checkable, 'explicit checkable kept');
  return next is(r.position, 40, 'explicit position kept');

  -- Violations (as user A).
  perform tests.authenticate_as(tests.user_a());
  return next is(tests.violated(format('insert into public.trip_lists (trip_id, title, kind) values (%L, %L, %L)', t, '   ', 'todo')),
    '23514 trip_lists_title_valid', 'blank title rejected');
  return next is(tests.violated(format('insert into public.trip_lists (trip_id, title, kind) values (%L, %L, %L)', t, repeat('x', 61), 'todo')),
    '23514 trip_lists_title_valid', '61-character title rejected');
  return next is(tests.violated(format('insert into public.trip_lists (trip_id, title, kind) values (%L, %L, %L)', t, E'a\nb', 'todo')),
    '23514 trip_lists_title_valid', 'control character in title rejected');
  return next is(tests.violated(format('insert into public.trip_lists (trip_id, title, kind) values (%L, %L, %L)', t, 'x', 'shopping')),
    '23514 trip_lists_kind_valid', 'unknown kind rejected');
  return next is(left(tests.err(format('insert into public.trip_lists (trip_id, kind) values (%L, %L)', t, 'todo')), 5),
    '23502', 'title required');
  return next is(tests.violated(format('insert into public.trip_lists (trip_id, title, kind, color) values (%L, %L, %L, %L)', t, 'x', 'todo', 'red')),
    '23514 trip_lists_color_format', 'bad colour rejected');
  return next is(tests.violated(format('update public.trip_lists set title = %L where id = %L', '  ', l1)),
    '23514 trip_lists_title_valid', 'update to blank title rejected');
  return next is(tests.violated(format('update public.trip_lists set kind = %L where id = %L', 'x', l1)),
    '23514 trip_lists_kind_valid', 'update to bad kind rejected');
  return next is(tests.violated(format('insert into public.trip_list_items (list_id, text) values (%L, %L)', l1, repeat('y', 301))),
    '23514 trip_list_items_text_valid', '301-character item rejected');
  return next is(tests.violated(format('insert into public.trip_list_items (list_id, text) values (%L, %L)', l1, E' \t ')),
    '23514 trip_list_items_text_valid', 'blank item rejected');
  return next is(tests.violated(format('insert into public.trip_list_items (list_id, text) values (%L, %L)', l1, E'a\tb')),
    '23514 trip_list_items_text_valid', 'control character in item rejected');
  return next is(tests.violated(format('update public.trip_lists set position = -1 where id = %L', l1)),
    '23514 trip_lists_position_range', 'negative list position rejected');
  return next is(tests.violated(format('update public.trip_lists set position = 1000001 where id = %L', l1)),
    '23514 trip_lists_position_range', 'list position over 1000000 rejected');
  return next is(tests.violated(format('update public.trip_list_items set position = 1000001 where id = %L', i1)),
    '23514 trip_list_items_position_range', 'item position over 1000000 rejected');
  return next is(tests.violated(format('update public.trip_list_items set position = -1 where id = %L', i1)),
    '23514 trip_list_items_position_range', 'negative item position rejected');
  return next is(tests.violated(format('update public.trip_list_items set text = %L where id = %L', '', i1)),
    '23514 trip_list_items_text_valid', 'update to empty item rejected');
  return next is(tests.err(format('update public.trip_lists set trip_id = %L where id = %L', t, l1)),
    '42501 permission denied for table trip_lists', 'trip_id cannot be updated');
  return next is(tests.err(format('update public.trip_list_items set list_id = %L where id = %L', l2, i1)),
    '42501 permission denied for table trip_list_items', 'list_id cannot be updated');
  perform tests.clear_auth();

  -- Updates: trimmed. updated_at: the trigger overrides any value written with the update.
  update public.trip_lists set updated_at = '2000-01-01' where id = l2;
  update public.trip_list_items set updated_at = '2000-01-01' where id = i2;
  return next is((select updated_at from public.trip_lists where id = l2), now(), 'list updated_at set by trigger');
  return next is((select updated_at from public.trip_list_items where id = i2), now(), 'item updated_at set by trigger');
  perform tests.authenticate_as(tests.user_a());
  update public.trip_lists set title = ' Gear ', kind = 'todo', checkable = false, color = '#ABCDEF' where id = l1;
  update public.trip_list_items set checked = true, text = ' Socks ' where id = i1;
  perform tests.clear_auth();
  select * into r from public.trip_lists where id = l1;
  return next is(r.title, 'Gear', 'updated title trimmed');
  return next ok(not r.checkable and r.kind = 'todo' and r.color = '#ABCDEF', 'kind / checkable / colour updatable');
  return next is((select text from public.trip_list_items where id = i1), 'Socks', 'updated item text trimmed');
  return next ok((select checked from public.trip_list_items where id = i1), 'item checked');
  return next is((select position from public.trip_list_items where id = i1), 1, 'checking keeps the position');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_03_limits()
returns setof text
language plpgsql
as $fn$
declare
  t uuid := tests.make_trip(tests.user_a());
  l uuid;
  v_lists text;
  v_items text;
  v_full_insert text;
  l_multi uuid;
  v_multi text;
begin
  -- 29 lists as postgres, the 30th as A works, the 31st fails.
  perform tests.make_list(t, 'L' || g) from generate_series(1, 29) g;
  l := (select id from public.trip_lists where trip_id = t order by position limit 1);
  perform tests.make_items(l, 299);

  perform tests.authenticate_as(tests.user_a());
  perform tests.make_list(t, 'Thirtieth');
  v_lists := tests.err_full(format('select tests.make_list(%L, %L)', t, 'Too many'));
  perform tests.make_item(l, 'Three hundredth');
  v_items := tests.err_full(format('select tests.make_item(%L, %L)', l, 'Too many'));
  v_full_insert := tests.err_full(format('select tests.make_items(%L, 2)', (select id from public.trip_lists where trip_id = t and title = 'L2')));
  perform tests.clear_auth();

  return next is(tests.list_count(t), 30::bigint, '30 lists allowed');
  return next is(v_lists, 'P0001 TP_LIMIT [too_many_lists]', '31st list → TP_LIMIT');
  return next is(tests.item_count(l), 300::bigint, '300 items allowed');
  return next is(v_items, 'P0001 TP_LIMIT [too_many_list_items]', '301st item → TP_LIMIT');
  return next is(v_full_insert, 'ok', 'other lists are not affected by a full list');

  -- One multi-row INSERT that crosses the limit fails as a whole.
  l_multi := (select id from public.trip_lists where trip_id = t and title = 'L3');
  perform tests.make_items(l_multi, 299);
  perform tests.authenticate_as(tests.user_a());
  v_multi := tests.err_full(format('select tests.make_items(%L, 2)', l_multi));
  perform tests.clear_auth();
  return next is(v_multi, 'P0001 TP_LIMIT [too_many_list_items]', '299 + 2 in one INSERT -> TP_LIMIT');
  return next is(tests.item_count(l_multi), 299::bigint, 'the failed multi-row INSERT stored nothing');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_04_rls_isolation()
returns setof text
language plpgsql
as $fn$
declare
  t_a uuid := tests.make_trip(tests.user_a());
  t_b uuid := tests.make_trip(tests.user_b());
  l_a uuid := tests.make_list(t_a, 'A list');
  i_a uuid := tests.make_item(l_a, 'A item');
  l_b uuid := tests.make_list(t_b, 'B list');
  v_lists_seen bigint;
  v_items_seen bigint;
  v_own_lists bigint;
  v_upd_list integer;
  v_upd_item integer;
  v_del_list integer;
  v_del_item integer;
  v_ins_list text;
  v_ins_item text;
  v_ins_into_own_with_foreign_list text;
  v_can_a boolean;
  v_can_b boolean;
  v_anon_list text;
  v_anon_item text;
begin
  perform tests.authenticate_as(tests.user_b());
  select count(*) into v_lists_seen from public.trip_lists where id = l_a;
  select count(*) into v_items_seen from public.trip_list_items where id = i_a;
  select count(*) into v_own_lists from public.trip_lists;
  with u as (update public.trip_lists set title = 'hacked' where id = l_a returning 1) select count(*) into v_upd_list from u;
  with u as (update public.trip_list_items set checked = true where id = i_a returning 1) select count(*) into v_upd_item from u;
  with d as (delete from public.trip_list_items where id = i_a returning 1) select count(*) into v_del_item from d;
  with d as (delete from public.trip_lists where id = l_a returning 1) select count(*) into v_del_list from d;
  v_ins_list := tests.err_full(format('insert into public.trip_lists (trip_id, title, kind) values (%L, %L, %L)', t_a, 'x', 'todo'));
  v_ins_item := tests.err_full(format('insert into public.trip_list_items (list_id, text) values (%L, %L)', l_a, 'x'));
  v_can_a := private.can_access_list(l_a, 'viewer');
  v_can_b := private.can_access_list(l_b, 'editor');
  perform tests.clear_auth();

  perform tests.authenticate_anon();
  v_anon_list := tests.err('select count(*) from public.trip_lists');
  v_anon_item := tests.err('select count(*) from public.trip_list_items');
  perform tests.clear_auth();

  return next is(v_lists_seen, 0::bigint, 'B cannot see A''s list');
  return next is(v_items_seen, 0::bigint, 'B cannot see A''s item');
  return next is(v_own_lists, 1::bigint, 'B sees only own lists');
  return next is(v_upd_list, 0, 'B cannot update A''s list');
  return next is(v_upd_item, 0, 'B cannot update A''s item');
  return next is(v_del_item, 0, 'B cannot delete A''s item');
  return next is(v_del_list, 0, 'B cannot delete A''s list');
  return next is(v_ins_list, 'P0001 TP_NOT_FOUND [trip]', 'B cannot add a list to A''s trip');
  return next is(v_ins_item, 'P0001 TP_NOT_FOUND [list]', 'B cannot add an item to A''s list');
  return next ok(not v_can_a, 'can_access_list denies another user');
  return next ok(v_can_b, 'can_access_list allows the owner');
  return next is((select title from public.trip_lists where id = l_a), 'A list', 'A''s list unchanged');
  return next ok(not (select checked from public.trip_list_items where id = i_a), 'A''s item unchanged');
  return next is(tests.item_count(l_a), 1::bigint, 'A''s item still there');
  return next is(v_anon_list, '42501 permission denied for table trip_lists', 'anon cannot read lists');
  return next is(v_anon_item, '42501 permission denied for table trip_list_items', 'anon cannot read items');

  -- The reverse direction: A cannot add items to B's list either (the insert trigger cannot
  -- see B's list and raises TP_NOT_FOUND before the RLS WITH CHECK runs), and A sees only own lists.
  perform tests.authenticate_as(tests.user_a());
  v_ins_into_own_with_foreign_list := tests.err_full(format('select tests.make_item(%L)', l_b));
  select count(*) into v_lists_seen from public.trip_lists;
  perform tests.clear_auth();
  return next is(v_ins_into_own_with_foreign_list, 'P0001 TP_NOT_FOUND [list]', 'A cannot add items to B''s list');
  return next is(v_lists_seen, 1::bigint, 'A sees exactly own lists');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_05_cascades()
returns setof text
language plpgsql
as $fn$
declare
  t uuid := tests.make_trip(tests.user_a());
  t_other uuid := tests.make_trip(tests.user_a());
  l1 uuid := tests.make_list(t, 'One');
  l2 uuid := tests.make_list(t, 'Two');
  l3 uuid := tests.make_list(t_other, 'Other');
begin
  perform tests.make_items(l1, 3);
  perform tests.make_items(l2, 2);
  perform tests.make_items(l3, 4);

  perform tests.authenticate_as(tests.user_a());
  delete from public.trip_lists where id = l1;
  perform tests.clear_auth();
  return next is(tests.item_count(l1), 0::bigint, 'deleting a list deletes its items');
  return next is(tests.item_count(l2), 2::bigint, 'other list untouched');

  perform tests.authenticate_as(tests.user_a());
  delete from public.trips where id = t;
  perform tests.clear_auth();
  return next is(tests.list_count(t), 0::bigint, 'deleting a trip deletes its lists');
  return next is(tests.item_count(l2), 0::bigint, '... and their items');
  return next is(tests.list_count(t_other), 1::bigint, 'other trip''s lists untouched');
  return next is(tests.item_count(l3), 4::bigint, 'other trip''s items untouched');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_06_copy_trip_list()
returns setof text
language plpgsql
as $fn$
declare
  t1 uuid := tests.make_trip(tests.user_a());
  t2 uuid := tests.make_trip(tests.user_a());
  t_b uuid := tests.make_trip(tests.user_b());
  src uuid;
  l_b uuid := tests.make_list(t_b, 'B list');
  r public.trip_lists;
  r_same public.trip_lists;
  v_items text[];
  v_checked boolean[];
  v_positions integer[];
  v_cross_src text;
  v_cross_target text;
  v_missing text;
  v_null text;
  v_full text;
begin
  insert into public.trip_lists (trip_id, title, kind, color, checkable)
  values (t1, 'Packing', 'packing', '#C8EBE3', false) returning id into src;
  insert into public.trip_list_items (list_id, text, checked, position) values
    (src, 'Charger', true, 7), (src, 'Passport', false, 2), (src, 'Socks', true, 5);
  perform tests.make_list(t2, 'Existing');

  perform tests.authenticate_as(tests.user_a());
  r := public.copy_trip_list(src, t2);
  r_same := public.copy_trip_list(src, t1);
  v_cross_src := tests.err_full(format('select public.copy_trip_list(%L, %L)', l_b, t2));
  v_cross_target := tests.err_full(format('select public.copy_trip_list(%L, %L)', src, t_b));
  v_missing := tests.err_full(format('select public.copy_trip_list(%L, %L)', '00000000-0000-4000-8000-000000000000', t2));
  v_null := tests.err_full(format('select public.copy_trip_list(%L, null)', src));
  perform tests.clear_auth();

  return next is(r.trip_id, t2, 'copy is in the target trip');
  return next ok(r.id <> src, 'copy is a new list');
  return next ok(r.title = 'Packing' and r.kind = 'packing' and r.color = '#C8EBE3' and not r.checkable,
    'title, kind, colour, checkable copied');
  return next is(r.position, 2, 'copy appended after the existing list');
  select array_agg(text order by position), array_agg(checked order by position), array_agg(position order by position)
    into v_items, v_checked, v_positions
  from public.trip_list_items where list_id = r.id;
  return next is(v_items, array['Passport', 'Socks', 'Charger'], 'items copied in position order');
  return next is(v_checked, array[false, false, false], 'checked reset to false');
  return next is(v_positions, array[1, 2, 3], 'positions renumbered 1..n');
  return next is(tests.item_count(src), 3::bigint, 'source items untouched');
  return next is((select count(*) from public.trip_list_items where list_id = src and checked), 2::bigint, 'source checks untouched');
  return next ok(r_same.trip_id = t1 and r_same.position = 2, 'copy into the same trip appends');

  return next is(v_cross_src, 'P0001 TP_NOT_FOUND [list]', 'cannot copy another user''s list');
  return next is(v_cross_target, 'P0001 TP_NOT_FOUND [trip]', 'cannot copy into another user''s trip');
  return next is((select count(*) from public.trip_lists where trip_id = t_b), 1::bigint, 'B''s trip unchanged');
  return next is(v_missing, 'P0001 TP_NOT_FOUND [list]', 'missing list → TP_NOT_FOUND');
  return next is(v_null, 'P0001 TP_VALIDATION [target_trip_id]', 'null target → TP_VALIDATION');

  -- Full target.
  perform tests.make_list(t2, 'F' || g) from generate_series(1, 28) g;
  perform tests.authenticate_as(tests.user_a());
  v_full := tests.err_full(format('select public.copy_trip_list(%L, %L)', src, t2));
  perform tests.clear_auth();
  return next is(v_full, 'P0001 TP_LIMIT [too_many_lists]', 'copy into a full trip → TP_LIMIT');
  return next is(tests.list_count(t2), 30::bigint, 'nothing added to the full trip');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_07_import_trip_lists()
returns setof text
language plpgsql
as $fn$
declare
  t uuid := tests.make_trip(tests.user_a());
  t_b uuid := tests.make_trip(tests.user_b());
  v_res jsonb;
  l1 uuid;
  l2 uuid;
  l3 uuid;
  v_items text[];
  v_checked boolean[];
begin
  perform tests.make_list(t, 'Existing');

  perform tests.authenticate_as(tests.user_a());
  v_res := public.import_trip_lists(t, $j$[
    {"title": " Packing ", "kind": "packing", "color": "#DAD4FA",
     "items": [{"text": "Passport", "checked": true}, {"text": " Socks "}, {"text": "Hat", "checked": null}]},
    {"title": "Notes", "kind": "notes", "items": []},
    {"title": "Todo", "kind": "todo", "checkable": false, "color": null}
  ]$j$::jsonb);
  perform tests.clear_auth();

  return next is(jsonb_array_length(v_res -> 'lists'), 3, 'three lists returned');
  l1 := (v_res #>> '{lists,0,list,id}')::uuid;
  l2 := (v_res #>> '{lists,1,list,id}')::uuid;
  l3 := (v_res #>> '{lists,2,list,id}')::uuid;
  return next is((v_res #>> '{lists,0,item_count}')::integer, 3, 'item_count of list 1');
  return next is((v_res #>> '{lists,1,item_count}')::integer, 0, 'item_count of list 2');
  return next is((v_res #>> '{lists,2,item_count}')::integer, 0, 'missing items = no items');
  return next is(v_res #>> '{lists,0,list,title}', 'Packing', 'returned row has the trimmed title');
  return next is(
    (select array_agg(position order by position) from public.trip_lists where trip_id = t),
    array[1, 2, 3, 4], 'imported lists appended after the existing one');
  return next is((select position from public.trip_lists where id = l1), 2, 'first imported list at position 2');
  return next is((select color from public.trip_lists where id = l1), '#DAD4FA', 'given colour kept');
  return next is((select color from public.trip_lists where id = l2), '#FFF1B5', 'omitted colour → palette by list count');
  return next ok((select checkable from public.trip_lists where id = l1), 'packing → checkable');
  return next ok(not (select checkable from public.trip_lists where id = l2), 'notes → not checkable');
  return next ok(not (select checkable from public.trip_lists where id = l3), 'explicit checkable false kept');
  select array_agg(text order by position), array_agg(checked order by position)
    into v_items, v_checked from public.trip_list_items where list_id = l1;
  return next is(v_items, array['Passport', 'Socks', 'Hat'], 'items in order, trimmed');
  return next is(v_checked, array[true, false, false], 'checked kept, default false');

  -- Validation (nothing written on any error).
  perform tests.authenticate_as(tests.user_a());
  return next is(tests.err_full(format('select public.import_trip_lists(null, %L)', '[]')),
    'P0001 TP_VALIDATION [trip_id]', 'null trip_id');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '{}')),
    'P0001 TP_VALIDATION [lists]', 'lists not an array');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[]')),
    'P0001 TP_VALIDATION [lists]', 'empty lists');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[{"title":"a","kind":"todo"}, 5]')),
    'P0001 TP_VALIDATION [list:2]', 'non-object list');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[{"title":"   ","kind":"todo"}]')),
    'P0001 TP_VALIDATION [list:1:title]', 'blank title');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[{"title":1,"kind":"todo"}]')),
    'P0001 TP_VALIDATION [list:1:title]', 'non-string title');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      jsonb_build_array(jsonb_build_object('title', repeat('x', 61), 'kind', 'todo')))),
    'P0001 TP_VALIDATION [list:1:title]', '61-character title');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[{"title":"a","kind":"shopping"}]')),
    'P0001 TP_VALIDATION [list:1:kind]', 'bad kind');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[{"title":"a"}]')),
    'P0001 TP_VALIDATION [list:1:kind]', 'missing kind');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[{"title":"a","kind":"todo","color":"red"}]')),
    'P0001 TP_VALIDATION [list:1:color]', 'bad colour');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[{"title":"a","kind":"todo","checkable":"yes"}]')),
    'P0001 TP_VALIDATION [list:1:checkable]', 'bad checkable');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t, '[{"title":"a","kind":"todo","items":{}}]')),
    'P0001 TP_VALIDATION [list:1:items]', 'items not an array');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      '[{"title":"a","kind":"todo","items":[{"text":"ok"}]}, {"title":"b","kind":"todo","items":[{"text":"ok"}, "x"]}]')),
    'P0001 TP_VALIDATION [list:2:item:2]', 'non-object item');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      '[{"title":"a","kind":"todo","items":[{"text":" "}]}]')),
    'P0001 TP_VALIDATION [list:1:item:1:text]', 'blank item text');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      jsonb_build_array(jsonb_build_object('title', 'a', 'kind', 'todo',
        'items', jsonb_build_array(jsonb_build_object('text', repeat('y', 301))))))),
    'P0001 TP_VALIDATION [list:1:item:1:text]', '301-character item');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      '[{"title":"a","kind":"todo","items":[{"text":"x","checked":"yes"}]}]')),
    'P0001 TP_VALIDATION [list:1:item:1:checked]', 'bad checked');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      jsonb_build_array(jsonb_build_object('title', 'a', 'kind', 'todo',
        'items', (select jsonb_agg(jsonb_build_object('text', 'i' || g)) from generate_series(1, 301) g))))),
    'P0001 TP_LIMIT [list:1:too_many_items]', '301 items in one list');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      jsonb_build_array(jsonb_build_object('title', 'ok', 'kind', 'todo'),
                        jsonb_build_object('title', 'ok', 'kind', 'todo',
                          'items', jsonb_build_array(jsonb_build_object('text', 'x'),
                                                     jsonb_build_object('text', 'x'))),
                        jsonb_build_object('title', 'b', 'kind', 'todo',
                          'items', (select jsonb_agg(jsonb_build_object('text', 'i' || g)) from generate_series(1, 301) g))))),
    'P0001 TP_LIMIT [list:3:too_many_items]', '301 items in list 3 names the list');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      jsonb_build_array(jsonb_build_object('title', E'a\nb', 'kind', 'todo')))),
    'P0001 TP_VALIDATION [list:1:title]', 'newline in title');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      jsonb_build_array(jsonb_build_object('title', 'a', 'kind', 'todo',
        'items', jsonb_build_array(jsonb_build_object('text', E'a\nb')))))),
    'P0001 TP_VALIDATION [list:1:item:1:text]', 'newline in item text');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      (select jsonb_agg(jsonb_build_object('title', 'l' || g, 'kind', 'todo')) from generate_series(1, 31) g))),
    'P0001 TP_LIMIT [too_many_lists]', '31 lists in the array');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t,
      (select jsonb_agg(jsonb_build_object('title', 'l' || g, 'kind', 'todo')) from generate_series(1, 27) g))),
    'P0001 TP_LIMIT [too_many_lists]', '4 existing + 27 new > 30');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', t_b, '[{"title":"a","kind":"todo"}]')),
    'P0001 TP_NOT_FOUND [trip]', 'cannot import into another user''s trip');
  return next is(tests.err_full(format('select public.import_trip_lists(%L, %L)', '00000000-0000-4000-8000-000000000000', '[{"title":"a","kind":"todo"}]')),
    'P0001 TP_NOT_FOUND [trip]', 'missing trip');
  perform tests.clear_auth();

  return next is(tests.list_count(t), 4::bigint, 'failed imports stored nothing');
  return next is(tests.list_count(t_b), 0::bigint, 'B''s trip untouched');

  -- Exactly up to the limit works.
  perform tests.authenticate_as(tests.user_a());
  v_res := public.import_trip_lists(t,
    jsonb_build_array(jsonb_build_object('title', '   ' || repeat('p', 60) || '    ', 'kind', 'todo'))
    || (select jsonb_agg(jsonb_build_object('title', 'l' || g, 'kind', 'todo')) from generate_series(1, 25) g));
  perform tests.clear_auth();
  return next is(tests.list_count(t), 30::bigint, '4 + 26 = 30 lists allowed');
  return next is(v_res #>> '{lists,0,list,title}', repeat('p', 60),
    'title over 60 characters only because of padding is accepted and stored trimmed');
end;
$fn$;

-- ---------------------------------------------------------------------------------------------
create function tests.test_08_reorder()
returns setof text
language plpgsql
as $fn$
declare
  t uuid := tests.make_trip(tests.user_a());
  t_b uuid := tests.make_trip(tests.user_b());
  a uuid := tests.make_list(t, 'A');
  b uuid := tests.make_list(t, 'B');
  c uuid := tests.make_list(t, 'C');
  d uuid := tests.make_list(t, 'D');
  l_b uuid := tests.make_list(t_b, 'B list');
  i1 uuid := tests.make_item(a, 'one');
  i2 uuid := tests.make_item(a, 'two');
  i3 uuid := tests.make_item(a, 'three');
  i_b uuid := tests.make_item(l_b, 'B item');
  v_titles text[];
  v_texts text[];
  v_ret_count integer;
  v_cross_trip text;
  v_cross_list text;
  v_null text;
  v_b_unchanged integer;
  v_b_item_unchanged integer;
  v_d_ctid tid;
  v_null_trip text;
  v_null_list text;
  v_null_items text;
  v_1000_lists text;
  v_1001_lists text;
  v_1000_items text;
  v_1001_items text;
  v_gap_titles text[];
  v_gap_positions integer[];
begin
  -- D keeps position 4; its row version (ctid) must not change.
  v_d_ctid := (select ctid from public.trip_lists where id = d);

  perform tests.authenticate_as(tests.user_a());
  -- C first, then A; B and D (not given) follow in their old order; B's list id and an
  -- unknown id are ignored; the duplicate C counts once.
  select count(*) into v_ret_count
  from public.reorder_trip_lists(t, array[c, l_b, a, c, '00000000-0000-4000-8000-000000000000'::uuid, null]);
  perform public.reorder_trip_list_items(a, array[i3, i1, i_b]);
  v_cross_trip := tests.err_full(format('select public.reorder_trip_lists(%L, %L::uuid[])', t_b, array[l_b]));
  v_cross_list := tests.err_full(format('select public.reorder_trip_list_items(%L, %L::uuid[])', l_b, array[i_b]));
  v_null := tests.err_full(format('select public.reorder_trip_lists(%L, null)', t));
  v_null_trip := tests.err_full('select public.reorder_trip_lists(null, array[]::uuid[])');
  v_null_list := tests.err_full('select public.reorder_trip_list_items(null, array[]::uuid[])');
  v_null_items := tests.err_full(format('select public.reorder_trip_list_items(%L, null)', a));
  v_1000_lists := tests.err_full(format('select public.reorder_trip_lists(%L, %L::uuid[])', t,
    (select array_agg(gen_random_uuid()) from generate_series(1, 1000))));
  v_1001_lists := tests.err_full(format('select public.reorder_trip_lists(%L, %L::uuid[])', t,
    (select array_agg(gen_random_uuid()) from generate_series(1, 1001))));
  v_1000_items := tests.err_full(format('select public.reorder_trip_list_items(%L, %L::uuid[])', a,
    (select array_agg(gen_random_uuid()) from generate_series(1, 1000))));
  v_1001_items := tests.err_full(format('select public.reorder_trip_list_items(%L, %L::uuid[])', a,
    (select array_agg(gen_random_uuid()) from generate_series(1, 1001))));
  perform tests.clear_auth();

  select array_agg(title order by position) into v_titles from public.trip_lists where trip_id = t;
  select array_agg(text order by position) into v_texts from public.trip_list_items where list_id = a;
  return next is(v_titles, array['C', 'A', 'B', 'D'], 'lists reordered; missing ones keep their order after');
  return next is(
    (select array_agg(position order by position) from public.trip_lists where trip_id = t),
    array[1, 2, 3, 4], 'list positions 1..n');
  return next is(v_ret_count, 4, 'reorder_trip_lists returns the trip''s lists');
  return next is(v_texts, array['three', 'one', 'two'], 'items reordered');
  return next is((select position from public.trip_lists where id = l_b), 1, 'B''s list position untouched');
  return next is((select position from public.trip_list_items where id = i_b), 1, 'B''s item position untouched');
  return next is((select ctid from public.trip_lists where id = d), v_d_ctid, 'unchanged rows are not rewritten');
  return next is(v_cross_trip, 'P0001 TP_NOT_FOUND [trip]', 'cannot reorder another user''s trip');
  return next is(v_cross_list, 'P0001 TP_NOT_FOUND [list]', 'cannot reorder another user''s list');
  return next is(v_null, 'P0001 TP_VALIDATION [list_ids]', 'null ids → TP_VALIDATION');
  return next is(v_null_trip, 'P0001 TP_VALIDATION [trip_id]', 'null trip_id -> TP_VALIDATION');
  return next is(v_null_list, 'P0001 TP_VALIDATION [list_id]', 'null list_id -> TP_VALIDATION');
  return next is(v_null_items, 'P0001 TP_VALIDATION [item_ids]', 'null item_ids -> TP_VALIDATION');
  return next is(v_1000_lists, 'ok', '1000 list ids accepted');
  return next is(v_1001_lists, 'P0001 TP_VALIDATION [list_ids]', '1001 list ids -> TP_VALIDATION');
  return next is(v_1000_items, 'ok', '1000 item ids accepted');
  return next is(v_1001_items, 'P0001 TP_VALIDATION [item_ids]', '1001 item ids -> TP_VALIDATION');

  -- An empty array renumbers 1..n in the old order (gaps closed).
  update public.trip_lists set position = position * 10 where trip_id = t;
  update public.trip_list_items set position = position * 10 where list_id = a;
  perform tests.authenticate_as(tests.user_a());
  perform public.reorder_trip_lists(t, array[]::uuid[]);
  perform public.reorder_trip_list_items(a, array[]::uuid[]);
  perform tests.clear_auth();
  select array_agg(title order by position), array_agg(position order by position)
    into v_gap_titles, v_gap_positions from public.trip_lists where trip_id = t;
  return next is(v_gap_titles, array['C', 'A', 'B', 'D'], 'empty array keeps the list order');
  return next is(v_gap_positions, array[1, 2, 3, 4], 'empty array renumbers lists 1..n');
  return next is(
    (select array_agg(position order by position) from public.trip_list_items where list_id = a),
    array[1, 2, 3], 'empty array renumbers items 1..n');
  return next is(
    (select array_agg(text order by position) from public.trip_list_items where list_id = a),
    array['three', 'one', 'two'], 'empty array keeps the item order');
end;
$fn$;
