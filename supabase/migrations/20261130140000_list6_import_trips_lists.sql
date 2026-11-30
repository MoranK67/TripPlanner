-- LIST-6 (DB): backup restore is atomic with the trip lists.
--
-- Purely additive / backward compatible. CREATE OR REPLACE only; no signature changes.
--
--   1. private.validate_list_payload(lists jsonb, prefix text) and
--      private.insert_list_payload(trip_id uuid, lists jsonb) — the list validation and insert
--      code of import_trip_lists, moved into shared helpers (SECURITY INVOKER, search_path '').
--   2. import_trip_lists(trip_id, lists) now calls the helpers. Behaviour, checks (same order),
--      error details and result are unchanged.
--   3. import_trips(trips jsonb): each trip element may carry an optional `lists` array, the
--      same shape as import_trip_lists' `lists`:
--        { "title": text, "kind": "todo"|"packing"|"notes", "color"?: "#RRGGBB"|null,
--          "checkable"?: boolean|null, "items"?: [ { "text": text, "checked"?: boolean|null } ]|null }
--      * Missing key or JSON null = no lists; [] is allowed (unlike import_trip_lists).
--      * Validated with everything else BEFORE any write; inserted after that trip's
--        activities, in array order (list positions 1..n, item positions 1..n in array order,
--        `checked` kept). Same limits: <= 30 lists per trip, <= 300 items per list.
--      * One transaction: any error (in any trip, list or item) stores nothing, trips included.
--      * Payloads without `lists` behave exactly as before.
--      * Result: { "trips": [ { "trip": <row>, "activity_count": int,
--                               "list_count": int, "list_item_count": int } ] }
--        `list_count` / `list_item_count` are NEW keys (0 when the trip has no lists); the
--        existing keys are unchanged.
--
-- ERROR CONTRACT additions (import_trips; <t>, <n>, <m> are 1-based):
-- | message        | SQLSTATE | details                                                       |
-- |----------------|----------|---------------------------------------------------------------|
-- | TP_VALIDATION  | P0001    | 'trip:<t>:lists' (not an array) | 'trip:<t>:list:<n>' |        |
-- |                |          | 'trip:<t>:list:<n>:title|kind|color|checkable|items' |        |
-- |                |          | 'trip:<t>:list:<n>:item:<m>' |                                |
-- |                |          | 'trip:<t>:list:<n>:item:<m>:text|checked'                     |
-- | TP_LIMIT       | P0001    | 'trip:<t>:too_many_lists' (> 30 lists in trip t) |            |
-- |                |          | 'trip:<t>:list:<n>:too_many_items' (> 300 items in list n)    |
-- import_trip_lists details are unchanged (prefix ''): 'lists', 'too_many_lists',
-- 'list:<n>...', 'list:<n>:too_many_items'.
-- Validation order inside a trip: trip fields, activities, then lists.

-- ---------------------------------------------------------------------------------------------
-- 1a. Validate a `lists` payload. `prefix` is prepended to every detail ('' or 'trip:<t>:').
--     Does not reject an empty array (callers decide).
-- ---------------------------------------------------------------------------------------------
create function private.validate_list_payload(lists jsonb, prefix text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_pre text := coalesce(validate_list_payload.prefix, '');
  v_count integer;
  v_l jsonb;
  v_n bigint;
  v_i jsonb;
  v_m bigint;
  v_p text;
  v_text text;
  v_items jsonb;
begin
  if jsonb_typeof(validate_list_payload.lists) is distinct from 'array' then
    perform private.raise_tp('TP_VALIDATION', v_pre || 'lists', 'lists must be a JSON array');
  end if;

  v_count := jsonb_array_length(validate_list_payload.lists);
  if v_count > 30 then
    perform private.raise_tp('TP_LIMIT', v_pre || 'too_many_lists',
      format('%s lists; at most 30 per trip', v_count));
  end if;

  -- Nested IFs: no reliance on OR/AND short-circuit before the ->> reads.
  for v_l, v_n in
    select e.value, e.ordinality
    from jsonb_array_elements(validate_list_payload.lists) with ordinality as e(value, ordinality)
  loop
    v_p := v_pre || format('list:%s', v_n);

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
      v_p := v_pre || format('list:%s:item:%s', v_n, v_m);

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
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 1b. Insert an already validated `lists` payload into a trip, in array order. Triggers trim,
--     append list positions, fill defaults and enforce the per-trip limit. Returns
--     [ { "list": <trip_lists row>, "item_count": int } ] in input order.
-- ---------------------------------------------------------------------------------------------
create function private.insert_list_payload(trip_id uuid, lists jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_l jsonb;
  v_list public.trip_lists;
  v_items jsonb;
  v_result jsonb := '[]'::jsonb;
begin
  for v_l in
    select e.value
    from jsonb_array_elements(insert_list_payload.lists) with ordinality as e(value, ordinality)
    order by e.ordinality
  loop
    insert into public.trip_lists (trip_id, title, kind, color, checkable)
    values (
      insert_list_payload.trip_id,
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

    v_result := v_result || jsonb_build_array(
      jsonb_build_object('list', to_jsonb(v_list), 'item_count', jsonb_array_length(v_items)));
  end loop;

  return v_result;
end;
$$;

revoke all on function private.validate_list_payload(jsonb, text) from public, anon, service_role;
revoke all on function private.insert_list_payload(uuid, jsonb) from public, anon, service_role;
grant execute on function private.validate_list_payload(jsonb, text) to authenticated;
grant execute on function private.insert_list_payload(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. import_trip_lists on the helpers (unchanged behaviour). CREATE OR REPLACE keeps grants.
-- ---------------------------------------------------------------------------------------------
create or replace function public.import_trip_lists(trip_id uuid, lists jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_existing integer;
begin
  if import_trip_lists.trip_id is null then
    perform private.raise_tp('TP_VALIDATION', 'trip_id', 'trip_id is required');
  end if;
  if import_trip_lists.lists is null or jsonb_typeof(import_trip_lists.lists) <> 'array' then
    perform private.raise_tp('TP_VALIDATION', 'lists', 'lists must be a JSON array');
  end if;
  if jsonb_array_length(import_trip_lists.lists) = 0 then
    perform private.raise_tp('TP_VALIDATION', 'lists', 'lists must not be empty');
  end if;

  -- 1. Validate everything (> 30 lists, then each list and item).
  perform private.validate_list_payload(import_trip_lists.lists, '');

  -- 2. Trip access and the per-trip limit (the trip lock also serialises with other inserts).
  perform 1 from public.trips t where t.id = import_trip_lists.trip_id for update;
  if not found then
    perform private.raise_tp('TP_NOT_FOUND', 'trip', 'The trip does not exist or is not accessible.');
  end if;

  select count(*) into v_existing from public.trip_lists l where l.trip_id = import_trip_lists.trip_id;
  if v_existing + jsonb_array_length(import_trip_lists.lists) > 30 then
    perform private.raise_tp('TP_LIMIT', 'too_many_lists',
      format('trip has %s lists, importing %s; at most 30 per trip',
             v_existing, jsonb_array_length(import_trip_lists.lists)));
  end if;

  -- 3. Write.
  return jsonb_build_object('lists',
    private.insert_list_payload(import_trip_lists.trip_id, import_trip_lists.lists));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. import_trips with optional trips[].lists. Otherwise identical to the version in
--    20261125120000_feat2_activity_tag.sql. CREATE OR REPLACE keeps grants.
-- ---------------------------------------------------------------------------------------------
create or replace function public.import_trips(trips jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_trip_count integer;
  v_activity_total bigint;
  v_t jsonb;
  v_n bigint;
  v_a jsonb;
  v_m bigint;
  v_p text;
  v_name text;
  v_start_date date;
  v_end_date date;
  v_start_minute integer;
  v_end_minute integer;
  v_int integer;
  v_has_date boolean;
  v_has_minute boolean;
  v_tag text;
  v_trip public.trips;
  v_count integer;
  v_result jsonb := '[]'::jsonb;
  v_lists jsonb;
  v_message text;
  v_detail text;
begin
  if import_trips.trips is null or jsonb_typeof(import_trips.trips) <> 'array' then
    perform private.raise_tp('TP_VALIDATION', 'trips', 'trips must be a JSON array');
  end if;

  v_trip_count := jsonb_array_length(import_trips.trips);
  if v_trip_count = 0 then
    perform private.raise_tp('TP_VALIDATION', 'trips', 'trips must not be empty');
  end if;
  if v_trip_count > 50 then
    perform private.raise_tp('TP_LIMIT', 'too_many_trips',
      format('%s trips; at most 50 can be imported at once', v_trip_count));
  end if;

  select coalesce(sum(jsonb_array_length(e.value -> 'activities')), 0) into v_activity_total
  from jsonb_array_elements(import_trips.trips) as e(value)
  where jsonb_typeof(e.value) = 'object'
    and jsonb_typeof(e.value -> 'activities') = 'array';
  if v_activity_total > 2000 then
    perform private.raise_tp('TP_LIMIT', 'too_many_activities',
      format('%s activities; at most 2000 can be imported at once', v_activity_total));
  end if;

  -- 1. Validate everything (1-based indexes in details).
  for v_t, v_n in
    select e.value, e.ordinality
    from jsonb_array_elements(import_trips.trips) with ordinality as e(value, ordinality)
  loop
    v_p := format('trip:%s', v_n);

    if jsonb_typeof(v_t) <> 'object' then
      perform private.raise_tp('TP_VALIDATION', v_p, 'each trip must be a JSON object');
    end if;
    if jsonb_typeof(v_t -> 'activities') is distinct from 'array' then
      perform private.raise_tp('TP_VALIDATION', v_p, 'activities must be a JSON array');
    end if;

    if jsonb_typeof(v_t -> 'name') is distinct from 'string' then
      perform private.raise_tp('TP_VALIDATION', v_p || ':name', 'name must be 1..50 characters');
    end if;
    v_name := v_t ->> 'name';
    if char_length(v_name) not between 1 and 50 or v_name ~ '^\s*$' then
      perform private.raise_tp('TP_VALIDATION', v_p || ':name', 'name must be 1..50 characters, not blank');
    end if;

    v_start_date := private.json_iso_date(v_t -> 'start_date');
    v_end_date := private.json_iso_date(v_t -> 'end_date');
    if v_start_date is null or v_end_date is null then
      perform private.raise_tp('TP_VALIDATION', v_p || ':invalid_date', 'dates must be YYYY-MM-DD');
    end if;
    v_start_minute := private.json_uint(v_t -> 'start_minute');
    if v_start_minute is null or v_start_minute > 1410 or v_start_minute % 30 <> 0 then
      perform private.raise_tp('TP_VALIDATION', v_p || ':invalid_start_minute',
        'start_minute must be 0..1410 and a multiple of 30');
    end if;
    v_end_minute := private.json_uint(v_t -> 'end_minute');
    if v_end_minute is null or v_end_minute not between 30 and 1440 or v_end_minute % 30 <> 0 then
      perform private.raise_tp('TP_VALIDATION', v_p || ':invalid_end_minute',
        'end_minute must be 30..1440 and a multiple of 30');
    end if;
    if (v_end_date, v_end_minute) <= (v_start_date, v_start_minute) then
      perform private.raise_tp('TP_VALIDATION', v_p || ':end_not_after_start',
        'trip must end after it starts');
    end if;
    if v_end_date - v_start_date > 89 then
      perform private.raise_tp('TP_VALIDATION', v_p || ':too_long', 'a trip can be at most 90 days');
    end if;

    if private.json_uint(v_t -> 'color_cursor') is null then
      perform private.raise_tp('TP_VALIDATION', v_p || ':color_cursor',
        'color_cursor must be a non-negative integer');
    end if;

    for v_a, v_m in
      select e.value, e.ordinality
      from jsonb_array_elements(v_t -> 'activities') with ordinality as e(value, ordinality)
    loop
      v_p := format('trip:%s:item:%s', v_n, v_m);

      if jsonb_typeof(v_a) <> 'object' then
        perform private.raise_tp('TP_VALIDATION', v_p, 'each activity must be a JSON object');
      end if;

      if jsonb_typeof(v_a -> 'name') is distinct from 'string' then
        perform private.raise_tp('TP_VALIDATION', v_p || ':name', 'name must be 1..60 characters');
      end if;
      v_name := v_a ->> 'name';
      if char_length(v_name) not between 1 and 60 or v_name ~ '^\s*$' then
        perform private.raise_tp('TP_VALIDATION', v_p || ':name',
          'name must be 1..60 characters, not blank');
      end if;

      v_int := private.json_uint(v_a -> 'duration_minutes');
      if v_int is null or v_int not between 30 and 1440 or v_int % 30 <> 0 then
        perform private.raise_tp('TP_VALIDATION', v_p || ':duration_minutes',
          'duration_minutes must be an integer 30..1440 and a multiple of 30');
      end if;

      if jsonb_typeof(v_a -> 'color') is distinct from 'string' then
        perform private.raise_tp('TP_VALIDATION', v_p || ':color', 'color must be #RRGGBB');
      end if;
      if (v_a ->> 'color') !~ '^#[0-9A-Fa-f]{6}$' then
        perform private.raise_tp('TP_VALIDATION', v_p || ':color', 'color must be #RRGGBB');
      end if;

      -- Missing key or JSON null = not set.
      v_has_date := coalesce(jsonb_typeof(v_a -> 'scheduled_date'), 'null') <> 'null';
      v_has_minute := coalesce(jsonb_typeof(v_a -> 'start_minute'), 'null') <> 'null';
      if v_has_date then
        if private.json_iso_date(v_a -> 'scheduled_date') is null then
          perform private.raise_tp('TP_VALIDATION', v_p || ':scheduled_date',
            'scheduled_date must be YYYY-MM-DD or null');
        end if;
      end if;
      if v_has_minute then
        v_int := private.json_uint(v_a -> 'start_minute');
        if v_int is null or v_int > 1410 or v_int % 30 <> 0 then
          perform private.raise_tp('TP_VALIDATION', v_p || ':start_minute',
            'start_minute must be 0..1410 and a multiple of 30, or null');
        end if;
      end if;
      if v_has_date and not v_has_minute then
        perform private.raise_tp('TP_VALIDATION', v_p || ':start_minute',
          'start_minute is required when scheduled_date is set');
      end if;
      if v_has_minute and not v_has_date then
        perform private.raise_tp('TP_VALIDATION', v_p || ':scheduled_date',
          'scheduled_date is required when start_minute is set');
      end if;

      -- tag: missing / JSON null / blank = no tag; otherwise a valid tag after trimming.
      if coalesce(jsonb_typeof(v_a -> 'tag'), 'null') <> 'null' then
        if jsonb_typeof(v_a -> 'tag') <> 'string' then
          perform private.raise_tp('TP_VALIDATION', v_p || ':tag',
            'tag must be a string of 1..30 characters or null');
        end if;
        v_tag := private.normalize_tag(v_a ->> 'tag');
        if v_tag is not null and not private.tag_is_valid(v_tag) then
          perform private.raise_tp('TP_VALIDATION', v_p || ':tag',
            'tag must be 1..30 characters without control characters');
        end if;
      end if;
    end loop;

    -- LIST-6: optional trips[].lists (missing / JSON null = no lists; [] allowed).
    if coalesce(jsonb_typeof(v_t -> 'lists'), 'null') <> 'null' then
      perform private.validate_list_payload(v_t -> 'lists', format('trip:%s:', v_n));
    end if;
  end loop;

  -- 2. Write. One exception block (one subtransaction) around all writes, only to add the trip
  --    and item to the hint of placement errors and to map 23P01 to TP_OVERLAP.
  v_n := 0;
  v_m := 0;
  begin
    -- A restore keeps the file's colours exactly: the same-tag-same-colour rule is off for
    -- these inserts (transaction-local; reverted with the subtransaction on error).
    perform set_config('trip_planner.preserve_colors', 'on', true);

    for v_t, v_n in
      select e.value, e.ordinality
      from jsonb_array_elements(import_trips.trips) with ordinality as e(value, ordinality)
    loop
      v_m := 0;
      insert into public.trips (name, start_date, start_minute, end_date, end_minute)
      values (
        v_t ->> 'name',
        private.json_iso_date(v_t -> 'start_date'),
        private.json_uint(v_t -> 'start_minute'),
        private.json_iso_date(v_t -> 'end_date'),
        private.json_uint(v_t -> 'end_minute')
      )
      returning * into v_trip;

      for v_a, v_m in
        select e.value, e.ordinality
        from jsonb_array_elements(v_t -> 'activities') with ordinality as e(value, ordinality)
      loop
        insert into public.activities (
          trip_id, name, duration_minutes, color, scheduled_date, start_minute, bank_position, tag
        )
        values (
          v_trip.id,
          v_a ->> 'name',
          private.json_uint(v_a -> 'duration_minutes'),
          v_a ->> 'color',
          private.json_iso_date(v_a -> 'scheduled_date'),
          private.json_uint(v_a -> 'start_minute'),
          v_m,
          v_a ->> 'tag'  -- normalised by trigger
        );
      end loop;
      v_count := jsonb_array_length(v_t -> 'activities');
      v_m := 0;

      -- After the inserts: assign_activity_defaults advanced the cursor once per activity.
      update public.trips t
      set color_cursor = private.json_uint(v_t -> 'color_cursor') % cardinality(private.palette())
      where t.id = v_trip.id
      returning * into v_trip;

      -- LIST-6: the trip's lists, after its activities (new trip: positions 1..n).
      v_lists := '[]'::jsonb;
      if coalesce(jsonb_typeof(v_t -> 'lists'), 'null') <> 'null' then
        v_lists := private.insert_list_payload(v_trip.id, v_t -> 'lists');
      end if;

      v_result := v_result || jsonb_build_array(
        jsonb_build_object(
          'trip', to_jsonb(v_trip),
          'activity_count', v_count,
          'list_count', jsonb_array_length(v_lists),
          'list_item_count', (select coalesce(sum((e.value ->> 'item_count')::integer), 0)
                              from jsonb_array_elements(v_lists) as e(value))));
    end loop;

    perform set_config('trip_planner.preserve_colors', 'off', true);
  exception
    when exclusion_violation then
      perform private.raise_tp('TP_OVERLAP', 'overlap',
        format('trip:%s:item:%s overlaps an earlier activity of the trip', v_n, v_m));
    when raise_exception then
      get stacked diagnostics
        v_message = message_text, v_detail = pg_exception_detail;
      if v_message = 'TP_OUT_OF_RANGE' then
        perform private.raise_tp('TP_OUT_OF_RANGE', v_detail,
          format('trip:%s:item:%s is outside the trip window', v_n, v_m));
      end if;
      raise;
  end;

  return jsonb_build_object('trips', v_result);
end;
$$;
