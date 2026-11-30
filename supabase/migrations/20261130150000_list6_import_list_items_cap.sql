-- LIST-6 follow-up: import-wide cap on list items in import_trips.
--
-- import_trips(trips jsonb): more than 20000 list items in total (sum of
-- trips[].lists[].items lengths over all trips) → TP_LIMIT, details 'too_many_list_items_total'.
-- Checked before any validation or write, right after the 2000-activity cap (same style:
-- only well-formed arrays are counted). Everything else is identical to
-- 20261130140000_list6_import_trips_lists.sql. CREATE OR REPLACE keeps the grants.
--
-- ERROR CONTRACT addition:
-- | message   | SQLSTATE | details                                              |
-- |-----------|----------|------------------------------------------------------|
-- | TP_LIMIT  | P0001    | 'too_many_list_items_total' (> 20000 in one call)    |

create or replace function public.import_trips(trips jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_trip_count integer;
  v_activity_total bigint;
  v_list_item_total bigint;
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

  -- LIST-6: list items across all trips (only well-formed trips / lists / items arrays count;
  -- malformed ones are reported by the validation below).
  select coalesce(sum(jsonb_array_length(l.value -> 'items')), 0) into v_list_item_total
  from jsonb_array_elements(import_trips.trips) as e(value)
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(e.value) = 'object' and jsonb_typeof(e.value -> 'lists') = 'array'
         then e.value -> 'lists' else '[]'::jsonb end) as l(value)
  where jsonb_typeof(l.value) = 'object'
    and jsonb_typeof(l.value -> 'items') = 'array';
  if v_list_item_total > 20000 then
    perform private.raise_tp('TP_LIMIT', 'too_many_list_items_total',
      format('%s list items; at most 20000 can be imported at once', v_list_item_total));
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
