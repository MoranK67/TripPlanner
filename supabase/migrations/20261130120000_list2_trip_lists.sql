-- LIST-2: trip lists — to-do, packing and notes lists per trip (spec docs/specs/trip-lists.md).
--
-- Purely additive: two new tables, private helpers, triggers, policies and four new RPCs.
-- No existing table, function, trigger, policy or grant is changed, so the live site (main),
-- which shares this project, is unaffected.
--
-- =============================================================================================
-- TABLES
--
-- trip_lists
--   id          uuid        PK, default gen_random_uuid()
--   trip_id     uuid        NOT NULL → trips(id) ON DELETE CASCADE; not updatable
--   title       text        NOT NULL; stored trimmed; 1..60 characters, no control characters
--   kind        text        NOT NULL; 'todo' | 'packing' | 'notes'
--   color       text        NOT NULL; '#RRGGBB' (same format rule as activities.color; the
--                           10-colour palette itself is client-enforced, as for activities).
--                           Omitted/NULL on insert → palette colour #(number of lists in trip).
--   checkable   boolean     NOT NULL; omitted/NULL on insert → kind <> 'notes'
--   position    integer     NOT NULL; omitted/NULL on insert → max(position in trip) + 1
--   created_at, updated_at  timestamptz (updated_at maintained by trigger)
--
-- trip_list_items
--   id          uuid        PK, default gen_random_uuid()
--   list_id     uuid        NOT NULL → trip_lists(id) ON DELETE CASCADE; not updatable
--   text        text        NOT NULL; stored trimmed; 1..300 characters, no control characters
--   checked     boolean     NOT NULL default false
--   position    integer     NOT NULL; omitted/NULL on insert → max(position in list) + 1.
--                           Checking does not change position (the UI sorts unchecked first).
--   created_at, updated_at  timestamptz
--
-- "Trimmed" = the JavaScript String.prototype.trim() whitespace set (private.normalize_tag,
-- FEAT-2). A BEFORE trigger trims title / text on every write, so '  x ' is stored as 'x' and an
-- all-blank value becomes '' and fails the check constraint (23514).
-- "Control characters" = U+0001..U+001F and U+007F..U+009F (includes tab and newline).
--
-- LIMITS (BEFORE INSERT triggers; the parent row is locked FOR UPDATE so concurrent inserts are
-- serialised): at most 30 lists per trip, 300 items per list → TP_LIMIT.
--
-- RLS: owner-only through trips.owner_id, via private.can_access_trip (as for activities).
--   trip_lists:       all four commands → can_access_trip(trip_id, 'viewer' | 'editor')
--   trip_list_items:  all four commands → private.can_access_list(list_id, ...)  (invoker)
-- Grants: authenticated only. SELECT, INSERT, DELETE; UPDATE only on
--   trip_lists (title, kind, color, checkable, position) and
--   trip_list_items (text, checked, position).
--
-- =============================================================================================
-- RPCs (SECURITY INVOKER, search_path = '', EXECUTE for authenticated only)
--
-- copy_trip_list(list_id uuid, target_trip_id uuid) → trip_lists row (the new list)
--   Copies title, kind, color, checkable to the end of target_trip_id (may be the same trip);
--   items are copied in position order with checked = false and positions 1..n.
--
-- import_trip_lists(trip_id uuid, lists jsonb) → jsonb
--   lists: non-empty JSON array of
--     { "title": text, "kind": "todo"|"packing"|"notes",
--       "color": "#RRGGBB" | null | missing,      -- missing/null → palette default
--       "checkable": boolean | null | missing,    -- missing/null → kind <> 'notes'
--       "items": [ { "text": text, "checked": boolean | null | missing } ] | null | missing }
--   Validates everything first, then appends the lists after the existing ones, items in array
--   order. Atomic: any error stores nothing. Titles / texts are trimmed before validation.
--   Result: { "lists": [ { "list": <trip_lists row>, "item_count": int } ] } in input order.
--
-- reorder_trip_lists(trip_id uuid, list_ids uuid[]) → setof trip_lists (whole trip, by position)
-- reorder_trip_list_items(list_id uuid, item_ids uuid[]) → setof trip_list_items (whole list)
--   Positions become 1..n: the given ids first, in array order, then any rows of the trip/list
--   that were not given, in their previous order. Ids that are unknown, deleted, NULL, of
--   another trip/list or of another user are ignored (safe for offline replay); duplicates
--   count once (first occurrence). Only rows whose position changes are updated.
--
-- =============================================================================================
-- ERROR CONTRACT additions (full contract: 20261112140400_m1_hardening.sql + later headers).
-- | message        | SQLSTATE | details                                                        |
-- |----------------|----------|----------------------------------------------------------------|
-- | TP_LIMIT       | P0001    | 'too_many_lists' (> 30 per trip) |                             |
-- |                |          | 'too_many_list_items' (> 300 per list)                         |
-- | TP_NOT_FOUND   | P0001    | 'trip' | 'list'                                              |
-- | TP_VALIDATION  | P0001    | copy:    'list_id' | 'target_trip_id'                          |
-- |                |          | import:  'trip_id' | 'lists' (not an array, or empty) |         |
-- |                |          |          'list:<n>' (not an object) | 'list:<n>:title' |       |
-- |                |          |          'list:<n>:kind' | 'list:<n>:color' |                  |
-- |                |          |          'list:<n>:checkable' | 'list:<n>:items' |             |
-- |                |          |          'list:<n>:item:<m>' (not an object) |                 |
-- |                |          |          'list:<n>:item:<m>:text' | 'list:<n>:item:<m>:checked' |
-- |                |          | reorder: 'trip_id' | 'list_id' | 'list_ids' | 'item_ids'       |
-- <n>, <m> are 1-based. import TP_LIMIT: > 30 lists in the array, or existing + new > 30
-- ('too_many_lists'); > 300 items in one list ('too_many_list_items', hint names list:<n>).
-- Plain writes: 23514 check_violation with constraint trip_lists_title_valid |
--   trip_lists_kind_valid | trip_lists_color_format | trip_list_items_text_valid;
--   TP_LIMIT / TP_NOT_FOUND from the insert triggers; 42501 for rows of other users.

-- ---------------------------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------------------------

-- A stored list title / item text: trimmed, 1..max_len characters, no control characters.
create function private.list_text_is_valid(value text, max_len integer)
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select coalesce(
    list_text_is_valid.value is not null
      and char_length(list_text_is_valid.value) between 1 and list_text_is_valid.max_len
      and list_text_is_valid.value !~ '[\u0001-\u001f\u007f-\u009f]'
      and list_text_is_valid.value = private.normalize_tag(list_text_is_valid.value),
    false
  );
$$;

revoke all on function private.list_text_is_valid(text, integer) from public, anon;
grant execute on function private.list_text_is_valid(text, integer) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------
create table public.trip_lists (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  title text not null
    constraint trip_lists_title_valid check (private.list_text_is_valid(title, 60)),
  kind text not null
    constraint trip_lists_kind_valid check (kind in ('todo', 'packing', 'notes')),
  color text not null default private.filled_by_trigger()
    constraint trip_lists_color_format check (color ~ '^#[0-9A-Fa-f]{6}$'),
  checkable boolean not null default private.filled_by_trigger()::boolean,
  position integer not null default private.filled_by_trigger()::integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.trip_lists is
  'LIST-2: to-do / packing / notes lists of a trip. At most 30 per trip (TP_LIMIT).';
comment on column public.trip_lists.color is
  '#RRGGBB from the activity palette (client-enforced). Omitted → palette colour by list count.';
comment on column public.trip_lists.checkable is
  'Items have checkboxes. Omitted → kind <> ''notes''. Changing kind does not change it.';
comment on column public.trip_lists.position is
  'Order of the lists on the trip page. Omitted → appended (max + 1).';

create index trip_lists_trip_position_idx on public.trip_lists (trip_id, position);

create table public.trip_list_items (
  id uuid primary key default gen_random_uuid(),
  list_id uuid not null references public.trip_lists (id) on delete cascade,
  text text not null
    constraint trip_list_items_text_valid check (private.list_text_is_valid(text, 300)),
  checked boolean not null default false,
  position integer not null default private.filled_by_trigger()::integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.trip_list_items is
  'LIST-2: items of a trip list. At most 300 per list (TP_LIMIT).';
comment on column public.trip_list_items.position is
  'Original order in the list; unchanged by checking. Omitted → appended (max + 1).';

create index trip_list_items_list_position_idx on public.trip_list_items (list_id, position);

alter table public.trip_lists enable row level security;
alter table public.trip_lists force row level security;
alter table public.trip_list_items enable row level security;
alter table public.trip_list_items force row level security;

-- ---------------------------------------------------------------------------------------------
-- 3. Privileges: nothing for anon / service_role; explicit grants for authenticated.
-- ---------------------------------------------------------------------------------------------
revoke all on table public.trip_lists, public.trip_list_items
  from public, anon, authenticated, service_role;

grant select, insert, delete on table public.trip_lists to authenticated;
grant update (title, kind, color, checkable, position) on table public.trip_lists to authenticated;

grant select, insert, delete on table public.trip_list_items to authenticated;
grant update (text, checked, position) on table public.trip_list_items to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. RLS
-- ---------------------------------------------------------------------------------------------

-- The caller may access the list's trip. SECURITY INVOKER: it reads trip_lists under the
-- caller's RLS (whose policies use only can_access_trip, so there is no recursion) and then
-- checks the role with can_access_trip. can_access_trip and handle_new_user stay the only
-- SECURITY DEFINER functions (asserted by 05_hardening.test.sql).
create function private.can_access_list(list_id uuid, min_role text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from public.trip_lists l
    where l.id = can_access_list.list_id
      and private.can_access_trip(l.trip_id, can_access_list.min_role)
  );
$$;

revoke all on function private.can_access_list(uuid, text) from public, anon;
grant execute on function private.can_access_list(uuid, text) to authenticated;

create policy trip_lists_select on public.trip_lists
  for select to authenticated
  using (private.can_access_trip(trip_id, 'viewer'));

create policy trip_lists_insert on public.trip_lists
  for insert to authenticated
  with check (private.can_access_trip(trip_id, 'editor'));

create policy trip_lists_update on public.trip_lists
  for update to authenticated
  using (private.can_access_trip(trip_id, 'editor'))
  with check (private.can_access_trip(trip_id, 'editor'));

create policy trip_lists_delete on public.trip_lists
  for delete to authenticated
  using (private.can_access_trip(trip_id, 'editor'));

create policy trip_list_items_select on public.trip_list_items
  for select to authenticated
  using (private.can_access_list(list_id, 'viewer'));

create policy trip_list_items_insert on public.trip_list_items
  for insert to authenticated
  with check (private.can_access_list(list_id, 'editor'));

create policy trip_list_items_update on public.trip_list_items
  for update to authenticated
  using (private.can_access_list(list_id, 'editor'))
  with check (private.can_access_list(list_id, 'editor'));

create policy trip_list_items_delete on public.trip_list_items
  for delete to authenticated
  using (private.can_access_list(list_id, 'editor'));

-- ---------------------------------------------------------------------------------------------
-- 5. Triggers (fire in name order). All SECURITY INVOKER: RLS applies to the caller.
--   trip_lists:      05_normalize (I/U of title), 10_assign_defaults (I), 90_set_updated_at (U)
--   trip_list_items: 05_normalize (I/U of text),  10_assign_defaults (I), 90_set_updated_at (U)
-- ---------------------------------------------------------------------------------------------
create function private.normalize_trip_list()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.title is not null then
    new.title := coalesce(private.normalize_tag(new.title), '');
  end if;
  return new;
end;
$$;

create function private.normalize_trip_list_item()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.text is not null then
    new.text := coalesce(private.normalize_tag(new.text), '');
  end if;
  return new;
end;
$$;

-- BEFORE INSERT on trip_lists: lock the trip, enforce 30 lists, fill colour / checkable /
-- position. A trip the caller cannot edit is invisible → TP_NOT_FOUND 'trip'.
create function private.assign_trip_list_defaults()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform 1 from public.trips t where t.id = new.trip_id for update;
  if not found then
    perform private.raise_tp('TP_NOT_FOUND', 'trip', 'The trip does not exist or is not accessible.');
  end if;

  select count(*) into v_count from public.trip_lists l where l.trip_id = new.trip_id;
  if v_count >= 30 then
    perform private.raise_tp('TP_LIMIT', 'too_many_lists',
      format('trip %s already has %s lists; at most 30', new.trip_id, v_count));
  end if;

  if new.color is null then
    new.color := private.palette_color(v_count);
  end if;
  if new.checkable is null then
    new.checkable := new.kind is distinct from 'notes';
  end if;
  if new.position is null then
    select coalesce(max(l.position), 0) + 1 into new.position
    from public.trip_lists l
    where l.trip_id = new.trip_id;
  end if;

  return new;
end;
$$;

-- BEFORE INSERT on trip_list_items: lock the list, enforce 300 items, fill position.
create function private.assign_trip_list_item_defaults()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform 1 from public.trip_lists l where l.id = new.list_id for update;
  if not found then
    perform private.raise_tp('TP_NOT_FOUND', 'list', 'The list does not exist or is not accessible.');
  end if;

  select count(*) into v_count from public.trip_list_items i where i.list_id = new.list_id;
  if v_count >= 300 then
    perform private.raise_tp('TP_LIMIT', 'too_many_list_items',
      format('list %s already has %s items; at most 300', new.list_id, v_count));
  end if;

  if new.position is null then
    select coalesce(max(i.position), 0) + 1 into new.position
    from public.trip_list_items i
    where i.list_id = new.list_id;
  end if;

  return new;
end;
$$;

revoke all on function private.normalize_trip_list() from public, anon;
revoke all on function private.normalize_trip_list_item() from public, anon;
revoke all on function private.assign_trip_list_defaults() from public, anon;
revoke all on function private.assign_trip_list_item_defaults() from public, anon;

create trigger trip_lists_05_normalize
  before insert or update of title on public.trip_lists
  for each row execute function private.normalize_trip_list();

create trigger trip_lists_10_assign_defaults
  before insert on public.trip_lists
  for each row execute function private.assign_trip_list_defaults();

create trigger trip_lists_90_set_updated_at
  before update on public.trip_lists
  for each row execute function private.set_updated_at();

create trigger trip_list_items_05_normalize
  before insert or update of text on public.trip_list_items
  for each row execute function private.normalize_trip_list_item();

create trigger trip_list_items_10_assign_defaults
  before insert on public.trip_list_items
  for each row execute function private.assign_trip_list_item_defaults();

create trigger trip_list_items_90_set_updated_at
  before update on public.trip_list_items
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------------------------
-- 6. copy_trip_list
-- ---------------------------------------------------------------------------------------------
create function public.copy_trip_list(list_id uuid, target_trip_id uuid)
returns public.trip_lists
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_source public.trip_lists;
  v_new public.trip_lists;
begin
  if copy_trip_list.list_id is null then
    perform private.raise_tp('TP_VALIDATION', 'list_id', 'list_id is required');
  end if;
  if copy_trip_list.target_trip_id is null then
    perform private.raise_tp('TP_VALIDATION', 'target_trip_id', 'target_trip_id is required');
  end if;

  select * into v_source from public.trip_lists l where l.id = copy_trip_list.list_id;
  if not found then
    perform private.raise_tp('TP_NOT_FOUND', 'list', 'The list does not exist or is not accessible.');
  end if;

  -- The insert trigger locks the target trip, checks access (TP_NOT_FOUND 'trip') and the
  -- 30-list limit (TP_LIMIT), and appends the list.
  insert into public.trip_lists (trip_id, title, kind, color, checkable)
  values (copy_trip_list.target_trip_id, v_source.title, v_source.kind, v_source.color,
          v_source.checkable)
  returning * into v_new;

  insert into public.trip_list_items (list_id, text, checked, position)
  select v_new.id, i.text, false,
         row_number() over (order by i.position, i.created_at, i.id)::integer
  from public.trip_list_items i
  where i.list_id = v_source.id
  order by i.position, i.created_at, i.id;

  return v_new;
end;
$$;

revoke all on function public.copy_trip_list(uuid, uuid) from public, anon;
grant execute on function public.copy_trip_list(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. import_trip_lists
-- ---------------------------------------------------------------------------------------------
create function public.import_trip_lists(trip_id uuid, lists jsonb)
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
      perform private.raise_tp('TP_LIMIT', 'too_many_list_items',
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

revoke all on function public.import_trip_lists(uuid, jsonb) from public, anon;
grant execute on function public.import_trip_lists(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. Reorder helpers
-- ---------------------------------------------------------------------------------------------
create function public.reorder_trip_lists(trip_id uuid, list_ids uuid[])
returns setof public.trip_lists
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if reorder_trip_lists.trip_id is null then
    perform private.raise_tp('TP_VALIDATION', 'trip_id', 'trip_id is required');
  end if;
  if reorder_trip_lists.list_ids is null
     or coalesce(cardinality(reorder_trip_lists.list_ids), 0) > 1000 then
    perform private.raise_tp('TP_VALIDATION', 'list_ids', 'list_ids must be an array of at most 1000 ids');
  end if;

  perform 1 from public.trips t where t.id = reorder_trip_lists.trip_id for update;
  if not found then
    perform private.raise_tp('TP_NOT_FOUND', 'trip', 'The trip does not exist or is not accessible.');
  end if;

  with wanted as (
    select u.id, min(u.ord) as ord
    from unnest(reorder_trip_lists.list_ids) with ordinality as u(id, ord)
    where u.id is not null
    group by u.id
  ),
  ranked as (
    select l.id,
           row_number() over (
             order by (w.ord is null), w.ord, l.position, l.created_at, l.id
           )::integer as pos
    from public.trip_lists l
    left join wanted w on w.id = l.id
    where l.trip_id = reorder_trip_lists.trip_id
  )
  update public.trip_lists l
  set position = r.pos
  from ranked r
  where l.id = r.id
    and l.position is distinct from r.pos;

  return query
    select l.*
    from public.trip_lists l
    where l.trip_id = reorder_trip_lists.trip_id
    order by l.position, l.id;
end;
$$;

create function public.reorder_trip_list_items(list_id uuid, item_ids uuid[])
returns setof public.trip_list_items
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if reorder_trip_list_items.list_id is null then
    perform private.raise_tp('TP_VALIDATION', 'list_id', 'list_id is required');
  end if;
  if reorder_trip_list_items.item_ids is null
     or coalesce(cardinality(reorder_trip_list_items.item_ids), 0) > 1000 then
    perform private.raise_tp('TP_VALIDATION', 'item_ids', 'item_ids must be an array of at most 1000 ids');
  end if;

  perform 1 from public.trip_lists l where l.id = reorder_trip_list_items.list_id for update;
  if not found then
    perform private.raise_tp('TP_NOT_FOUND', 'list', 'The list does not exist or is not accessible.');
  end if;

  with wanted as (
    select u.id, min(u.ord) as ord
    from unnest(reorder_trip_list_items.item_ids) with ordinality as u(id, ord)
    where u.id is not null
    group by u.id
  ),
  ranked as (
    select i.id,
           row_number() over (
             order by (w.ord is null), w.ord, i.position, i.created_at, i.id
           )::integer as pos
    from public.trip_list_items i
    left join wanted w on w.id = i.id
    where i.list_id = reorder_trip_list_items.list_id
  )
  update public.trip_list_items i
  set position = r.pos
  from ranked r
  where i.id = r.id
    and i.position is distinct from r.pos;

  return query
    select i.*
    from public.trip_list_items i
    where i.list_id = reorder_trip_list_items.list_id
    order by i.position, i.id;
end;
$$;

revoke all on function public.reorder_trip_lists(uuid, uuid[]) from public, anon;
revoke all on function public.reorder_trip_list_items(uuid, uuid[]) from public, anon;
grant execute on function public.reorder_trip_lists(uuid, uuid[]) to authenticated;
grant execute on function public.reorder_trip_list_items(uuid, uuid[]) to authenticated;
