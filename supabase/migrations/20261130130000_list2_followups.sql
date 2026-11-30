-- LIST-2 follow-ups after review (20261130120000_list2_trip_lists.sql is applied and frozen).
-- Additive only:
--   1. position range checks: trip_lists_position_range, trip_list_items_position_range
--      (position between 0 and 1000000; violations are 23514). The insert triggers append
--      max + 1, and the reorder RPCs renumber 1..n, so normal use never gets near the bound.
--   2. EXECUTE on the four LIST-2 RPCs revoked from service_role (authenticated only).
--   3. import_trip_lists: a list with more than 300 items now raises
--        TP_LIMIT, details 'list:<n>:too_many_items'   (was 'too_many_list_items')
--      so the UI can point at the list. Same name, arguments, result and grants otherwise.
--      The table trigger still raises TP_LIMIT 'too_many_list_items' for plain inserts and
--      copy_trip_list; 'too_many_lists' is unchanged everywhere.
--
-- ERROR CONTRACT for LIST-2 (supersedes the TP_LIMIT row of the previous migration's header):
-- | message   | SQLSTATE | details                                                          |
-- |-----------|----------|------------------------------------------------------------------|
-- | TP_LIMIT  | P0001    | 'too_many_lists' (trigger, copy_trip_list, import_trip_lists)    |
-- |           |          | 'too_many_list_items' (trigger: plain item insert)               |
-- |           |          | 'list:<n>:too_many_items' (import_trip_lists, > 300 in list n)   |

-- ---------------------------------------------------------------------------------------------
-- 1. Position range
-- ---------------------------------------------------------------------------------------------
alter table public.trip_lists
  add constraint trip_lists_position_range check (position between 0 and 1000000);

alter table public.trip_list_items
  add constraint trip_list_items_position_range check (position between 0 and 1000000);

-- ---------------------------------------------------------------------------------------------
-- 2. RPC privileges: authenticated only
-- ---------------------------------------------------------------------------------------------
revoke execute on function public.copy_trip_list(uuid, uuid) from service_role;
revoke execute on function public.import_trip_lists(uuid, jsonb) from service_role;
revoke execute on function public.reorder_trip_lists(uuid, uuid[]) from service_role;
revoke execute on function public.reorder_trip_list_items(uuid, uuid[]) from service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. import_trip_lists with the list-indexed TP_LIMIT detail. CREATE OR REPLACE keeps grants.
-- ---------------------------------------------------------------------------------------------
create or replace function public.import_trip_lists(trip_id uuid, lists jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_list_count integer;
  v_existing integer;
  v_l jsonb;
  v_n bigint;
  v_i jsonb;
  v_m bigint;
  v_p text;
  v_text text;
  v_list public.trip_lists;
  v_items jsonb;
  v_count integer;
  v_result jsonb := '[]'::jsonb;
begin
  if import_trip_lists.trip_id is null then
    perform private.raise_tp('TP_VALIDATION', 'trip_id', 'trip_id is required');
  end if;
  if import_trip_lists.lists is null or jsonb_typeof(import_trip_lists.lists) <> 'array' then
    perform private.raise_tp('TP_VALIDATION', 'lists', 'lists must be a JSON array');
  end if;

  v_list_count := jsonb_array_length(import_trip_lists.lists);
  if v_list_count = 0 then
    perform private.raise_tp('TP_VALIDATION', 'lists', 'lists must not be empty');
  end if;
  if v_list_count > 30 then
    perform private.raise_tp('TP_LIMIT', 'too_many_lists',
      format('%s lists; at most 30 per trip', v_list_count));
  end if;

  -- 1. Validate everything (1-based indexes in details). Nested IFs: no reliance on OR/AND
  --    short-circuit before the ->> reads.
  for v_l, v_n in
    select e.value, e.ordinality
    from jsonb_array_elements(import_trip_lists.lists) with ordinality as e(value, ordinality)
  loop
    v_p := format('list:%s', v_n);

    if jsonb_typeof(v_l) <> 'object' then
      perform private.raise_tp('TP_VALIDATION', v_p, 'each list must be a JSON object');
    end if;

    if jsonb_typeof(v_l -> 'title') is distinct from 'string' then
      perform private.raise_tp('TP_VALIDATION', v_p || ':title', 'title must be a string');
    end if;
    v_text := coalesce(private.normalize_tag(v_l ->> 'title'), '');
    if not private.list_text_is_valid(v_text, 60) then
      perform private.raise_tp('TP_VALIDATION', v_p || ':title',
        'title must be 1..60 characters after trimming, without control characters');
    end if;

    if jsonb_typeof(v_l -> 'kind') is distinct from 'string' then
      perform private.raise_tp('TP_VALIDATION', v_p || ':kind', 'kind must be todo, packing or notes');
    end if;
    if (v_l ->> 'kind') not in ('todo', 'packing', 'notes') then
      perform private.raise_tp('TP_VALIDATION', v_p || ':kind', 'kind must be todo, packing or notes');
    end if;

    if coalesce(jsonb_typeof(v_l -> 'color'), 'null') <> 'null' then
      if jsonb_typeof(v_l -> 'color') <> 'string' then
        perform private.raise_tp('TP_VALIDATION', v_p || ':color', 'color must be #RRGGBB or omitted');
      end if;
      if (v_l ->> 'color') !~ '^#[0-9A-Fa-f]{6}$' then
        perform private.raise_tp('TP_VALIDATION', v_p || ':color', 'color must be #RRGGBB or omitted');
      end if;
    end if;

    if coalesce(jsonb_typeof(v_l -> 'checkable'), 'null') not in ('null', 'boolean') then
      perform private.raise_tp('TP_VALIDATION', v_p || ':checkable', 'checkable must be a boolean or omitted');
    end if;

    if coalesce(jsonb_typeof(v_l -> 'items'), 'null') not in ('null', 'array') then
      perform private.raise_tp('TP_VALIDATION', v_p || ':items', 'items must be a JSON array or omitted');
    end if;
    v_items := coalesce(nullif(v_l -> 'items', 'null'::jsonb), '[]'::jsonb);
    if jsonb_array_length(v_items) > 300 then
      perform private.raise_tp('TP_LIMIT', v_p || ':too_many_items',
        format('%s: %s items; at most 300 per list', v_p, jsonb_array_length(v_items)));
    end if;

    for v_i, v_m in
      select e.value, e.ordinality
      from jsonb_array_elements(v_items) with ordinality as e(value, ordinality)
    loop
      v_p := format('list:%s:item:%s', v_n, v_m);

      if jsonb_typeof(v_i) <> 'object' then
        perform private.raise_tp('TP_VALIDATION', v_p, 'each item must be a JSON object');
      end if;

      if jsonb_typeof(v_i -> 'text') is distinct from 'string' then
        perform private.raise_tp('TP_VALIDATION', v_p || ':text', 'text must be a string');
      end if;
      v_text := coalesce(private.normalize_tag(v_i ->> 'text'), '');
      if not private.list_text_is_valid(v_text, 300) then
        perform private.raise_tp('TP_VALIDATION', v_p || ':text',
          'text must be 1..300 characters after trimming, without control characters');
      end if;

      if coalesce(jsonb_typeof(v_i -> 'checked'), 'null') not in ('null', 'boolean') then
        perform private.raise_tp('TP_VALIDATION', v_p || ':checked', 'checked must be a boolean or omitted');
      end if;
    end loop;
  end loop;

  -- 2. Trip access and the per-trip limit (the trip lock also serialises with other inserts).
  perform 1 from public.trips t where t.id = import_trip_lists.trip_id for update;
  if not found then
    perform private.raise_tp('TP_NOT_FOUND', 'trip', 'The trip does not exist or is not accessible.');
  end if;

  select count(*) into v_existing from public.trip_lists l where l.trip_id = import_trip_lists.trip_id;
  if v_existing + v_list_count > 30 then
    perform private.raise_tp('TP_LIMIT', 'too_many_lists',
      format('trip has %s lists, importing %s; at most 30 per trip', v_existing, v_list_count));
  end if;

  -- 3. Write, in array order. Triggers trim, append positions and fill defaults.
  for v_l, v_n in
    select e.value, e.ordinality
    from jsonb_array_elements(import_trip_lists.lists) with ordinality as e(value, ordinality)
    order by e.ordinality
  loop
    insert into public.trip_lists (trip_id, title, kind, color, checkable)
    values (
      import_trip_lists.trip_id,
      v_l ->> 'title',
      v_l ->> 'kind',
      v_l ->> 'color',
      (v_l ->> 'checkable')::boolean
    )
    returning * into v_list;

    v_items := coalesce(nullif(v_l -> 'items', 'null'::jsonb), '[]'::jsonb);
    insert into public.trip_list_items (list_id, text, checked, position)
    select v_list.id,
           e.value ->> 'text',
           coalesce((e.value ->> 'checked')::boolean, false),
           e.ordinality::integer
    from jsonb_array_elements(v_items) with ordinality as e(value, ordinality)
    order by e.ordinality;
    v_count := jsonb_array_length(v_items);

    v_result := v_result || jsonb_build_array(
      jsonb_build_object('list', to_jsonb(v_list), 'item_count', v_count));
  end loop;

  return jsonb_build_object('lists', v_result);
end;
$$;
