// Trip lists in the fake Supabase backend (LIST-7, DEC-028).
//
// Mirrors supabase/migrations/20261130120000_list2_trip_lists.sql and
// 20261130130000_list2_followups.sql (spec docs/specs/trip-lists.md):
//   - tables trip_lists / trip_list_items with the BEFORE triggers (trim title / text; lock the
//     parent → TP_NOT_FOUND 'trip' | 'list'; 30 lists / 300 items → TP_LIMIT; colour = palette
//     colour #(lists in trip), checkable = kind <> 'notes', position = max + 1);
//   - NOT NULL (23502) and check constraints (23514, evaluated in constraint-name order like
//     Postgres), UPDATE only on the granted columns (42501 otherwise);
//   - RLS: owner-only through trips.owner_id (other users' rows are invisible);
//   - ON DELETE CASCADE trips → trip_lists → trip_list_items;
//   - RPCs copy_trip_list, import_trip_lists (atomic, list-indexed errors), reorder_trip_lists and
//     reorder_trip_list_items (unknown / foreign / NULL ids ignored, duplicates count once, at
//     most 1000 ids). Argument names have no p_ prefix; a missing or extra argument is PGRST202,
//     a malformed uuid 22P02, as with PostgREST.
// TP_* errors: SQLSTATE P0001, message = code, details = reason, hint = the info text
// (private.raise_tp: coalesce(info, '')).
//
// Pure Node code: no Playwright imports.

import { DbFailure, PALETTE, isUuid, nextUuid, type TripRow } from './db';

export type ListKind = 'todo' | 'packing' | 'notes';

export interface TripListRow {
  id: string;
  trip_id: string;
  title: string;
  kind: string;
  color: string;
  checkable: boolean;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface TripListItemRow {
  id: string;
  list_id: string;
  text: string;
  checked: boolean;
  position: number;
  created_at: string;
  updated_at: string;
}

export const MAX_LISTS_PER_TRIP = 30;
export const MAX_ITEMS_PER_LIST = 300;
export const MAX_TITLE_LENGTH = 60;
export const MAX_ITEM_TEXT_LENGTH = 300;
export const MAX_REORDER_IDS = 1000;
const MAX_POSITION = 1_000_000;

const LIST_KINDS: readonly string[] = ['todo', 'packing', 'notes'];
const COLOR = /^#[0-9A-Fa-f]{6}$/;
// eslint-disable-next-line no-control-regex -- the DB rule rejects control characters.
const CONTROL_CHARS = /[\u0001-\u001f\u007f-\u009f]/;

const LIST_COLUMNS = [
  'id',
  'trip_id',
  'title',
  'kind',
  'color',
  'checkable',
  'position',
  'created_at',
  'updated_at',
] as const;
const ITEM_COLUMNS = [
  'id',
  'list_id',
  'text',
  'checked',
  'position',
  'created_at',
  'updated_at',
] as const;
/** Column-level UPDATE grants. */
const LIST_UPDATABLE = new Set(['title', 'kind', 'color', 'checkable', 'position']);
const ITEM_UPDATABLE = new Set(['text', 'checked', 'position']);

// --- errors ---------------------------------------------------------------------------------

/** private.raise_tp: P0001 (PostgREST → 400), hint = info or ''. */
export function listTpError(code: string, details: string, hint = ''): DbFailure {
  return new DbFailure(400, { code: 'P0001', message: code, details, hint });
}

function checkViolation(table: string, constraint: string): DbFailure {
  return new DbFailure(400, {
    code: '23514',
    message: `new row for relation "${table}" violates check constraint "${constraint}"`,
    details: null,
    hint: null,
  });
}

function notNullViolation(table: string, column: string): DbFailure {
  return new DbFailure(400, {
    code: '23502',
    message: `null value in column "${column}" of relation "${table}" violates not-null constraint`,
    details: null,
    hint: null,
  });
}

function invalidInput(type: string, value: unknown): DbFailure {
  return new DbFailure(400, {
    code: '22P02',
    message: `invalid input syntax for type ${type}: "${String(value)}"`,
    details: null,
    hint: null,
  });
}

function unknownColumn(table: string, column: string): DbFailure {
  return new DbFailure(400, {
    code: 'PGRST204',
    message: `Could not find the '${column}' column of '${table}' in the schema cache`,
    details: null,
    hint: null,
  });
}

function permissionDeniedFor(table: string): DbFailure {
  return new DbFailure(403, {
    code: '42501',
    message: `permission denied for table ${table}`,
    details: null,
    hint: null,
  });
}

function duplicateKey(table: string): DbFailure {
  return new DbFailure(409, {
    code: '23505',
    message: `duplicate key value violates unique constraint "${table}_pkey"`,
    details: null,
    hint: null,
  });
}

function functionNotFound(fn: string, names: readonly string[]): DbFailure {
  return new DbFailure(404, {
    code: 'PGRST202',
    message: `Could not find the function public.${fn}(${[...names].sort().join(', ')}) in the schema cache`,
    details: null,
    hint: null,
  });
}

// --- text rules -----------------------------------------------------------------------------

/** private.normalize_tag as used by the normalise triggers: trimmed (JS trim() set). */
function trimText(value: string): string {
  return value.trim();
}

/** private.list_text_is_valid: trimmed, 1..max code points, no control characters. */
export function listTextIsValid(value: string | null, maxLength: number): boolean {
  if (value === null) return false;
  const length = [...value].length;
  return (
    length >= 1 && length <= maxLength && !CONTROL_CHARS.test(value) && value === trimText(value)
  );
}

/** jsonb_typeof, with SQL NULL (a missing key) as `undefined`. */
function jsonType(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value === 'object' ? 'object' : typeof value;
}

/** A JSON value bound to a text column (PostgREST casts scalars to text). */
function asText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function asBoolean(value: unknown): boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw invalidInput('boolean', value);
}

function asInteger(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || Math.abs(n) > 2_147_483_647) {
    throw invalidInput('integer', value);
  }
  return n;
}

function asUuid(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (!isUuid(value)) throw invalidInput('uuid', value);
  return value.toLowerCase();
}

function nowIso(): string {
  return new Date().toISOString();
}

function byPosition<T extends { position: number; created_at: string; id: string }>(a: T, b: T) {
  return (
    a.position - b.position ||
    (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

function remove<T>(list: T[], predicate: (item: T) => boolean): void {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (predicate(list[i]!)) list.splice(i, 1);
  }
}

// --- seeding --------------------------------------------------------------------------------

export interface SeedListItem {
  text: string;
  checked?: boolean;
}

export interface SeedList {
  id?: string;
  title: string;
  kind: ListKind;
  color?: string;
  checkable?: boolean;
  items?: (string | SeedListItem)[];
}

/** What FakeDb gives the list store: the trips visible to a user (RLS). */
export interface ListStoreHost {
  visibleTrips(userId: string | null): TripRow[];
}

/**
 * trip_lists + trip_list_items. Owned by a FakeDb (`db.tripLists`); one per test.
 */
export class FakeListStore {
  readonly lists: TripListRow[] = [];
  readonly items: TripListItemRow[] = [];

  constructor(private readonly host: ListStoreHost) {}

  /** Lists of a trip in position order, each with its items in position order (test helper). */
  listsOfTrip(tripId: string): (TripListRow & { items: TripListItemRow[] })[] {
    return this.lists
      .filter((l) => l.trip_id === tripId)
      .sort(byPosition)
      .map((l) => ({ ...l, items: this.itemsOfList(l.id) }));
  }

  itemsOfList(listId: string): TripListItemRow[] {
    return this.items
      .filter((i) => i.list_id === listId)
      .sort(byPosition)
      .map((i) => ({ ...i }));
  }

  /** Adds a list (and its items) to a trip through the same rules as a write by the owner. */
  seedList(trip: TripRow, seed: SeedList): TripListRow {
    const list = this.insertList(trip.owner_id, {
      ...(seed.id ? { id: seed.id } : {}),
      trip_id: trip.id,
      title: seed.title,
      kind: seed.kind,
      ...(seed.color ? { color: seed.color } : {}),
      ...(seed.checkable !== undefined ? { checkable: seed.checkable } : {}),
    });
    for (const item of seed.items ?? []) {
      const { text, checked } = typeof item === 'string' ? { text: item, checked: false } : item;
      this.insertItem(trip.owner_id, { list_id: list.id, text, checked: checked ?? false });
    }
    return list;
  }

  // --- access (RLS) -------------------------------------------------------------------------

  visibleLists(userId: string | null): TripListRow[] {
    const tripIds = new Set(this.host.visibleTrips(userId).map((t) => t.id));
    return this.lists.filter((l) => tripIds.has(l.trip_id));
  }

  visibleItems(userId: string | null): TripListItemRow[] {
    const listIds = new Set(this.visibleLists(userId).map((l) => l.id));
    return this.items.filter((i) => listIds.has(i.list_id));
  }

  /** ON DELETE CASCADE from trips. */
  cascadeTripsDeleted(tripIds: ReadonlySet<string>): void {
    const lists = new Set(this.lists.filter((l) => tripIds.has(l.trip_id)).map((l) => l.id));
    remove(this.lists, (l) => lists.has(l.id));
    remove(this.items, (i) => lists.has(i.list_id));
  }

  /** Runs `fn` as one transaction: on an error every list / item change is rolled back. */
  atomic<T>(fn: () => T): T {
    const lists = this.lists.map((l) => ({ ...l }));
    const items = this.items.map((i) => ({ ...i }));
    try {
      return fn();
    } catch (error) {
      this.lists.splice(0, this.lists.length, ...lists);
      this.items.splice(0, this.items.length, ...items);
      throw error;
    }
  }

  // --- trip_lists writes ----------------------------------------------------------------------

  /** INSERT: normalise (05) → defaults / limit (10) → NOT NULL → checks (by name) → RLS. */
  insertList(userId: string, body: Record<string, unknown>): TripListRow {
    for (const key of Object.keys(body)) {
      if (!(LIST_COLUMNS as readonly string[]).includes(key))
        throw unknownColumn('trip_lists', key);
    }
    const id = asUuid(body.id) ?? nextUuid();
    const tripId = asUuid(body.trip_id);
    let title = asText(body.title);
    const kind = asText(body.kind);
    let color = asText(body.color);
    let checkable = asBoolean(body.checkable);
    let position = asInteger(body.position);

    // trip_lists_05_normalize
    if (title !== null) title = trimText(title);

    // trip_lists_10_assign_defaults: the trip must be visible to the caller.
    const trip = this.host.visibleTrips(userId).find((t) => t.id === tripId);
    if (!trip) {
      throw listTpError('TP_NOT_FOUND', 'trip', 'The trip does not exist or is not accessible.');
    }
    const count = this.lists.filter((l) => l.trip_id === trip.id).length;
    if (count >= MAX_LISTS_PER_TRIP) {
      throw listTpError(
        'TP_LIMIT',
        'too_many_lists',
        `trip ${trip.id} already has ${count} lists; at most ${MAX_LISTS_PER_TRIP}`,
      );
    }
    color ??= PALETTE[count % PALETTE.length]!;
    checkable ??= kind !== 'notes';
    position ??= this.maxListPosition(trip.id) + 1;

    if (title === null) throw notNullViolation('trip_lists', 'title');
    if (kind === null) throw notNullViolation('trip_lists', 'kind');
    const row: TripListRow = {
      id,
      trip_id: trip.id,
      title,
      kind,
      color,
      checkable,
      position,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    validateList(row);
    if (this.lists.some((l) => l.id === id)) throw duplicateKey('trip_lists');
    this.lists.push(row);
    return row;
  }

  /** PATCH: only the granted columns; rows of other users are not matched (RLS). */
  updateLists(
    userId: string,
    matches: (row: TripListRow) => boolean,
    body: Record<string, unknown>,
  ): TripListRow[] {
    for (const key of Object.keys(body)) {
      if (!(LIST_COLUMNS as readonly string[]).includes(key))
        throw unknownColumn('trip_lists', key);
    }
    for (const key of Object.keys(body)) {
      if (!LIST_UPDATABLE.has(key)) throw permissionDeniedFor('trip_lists');
    }
    const targets = this.visibleLists(userId).filter(matches);
    const changes = targets.map((row) => {
      const next = { ...row };
      if ('title' in body) {
        const title = asText(body.title);
        if (title === null) throw notNullViolation('trip_lists', 'title');
        next.title = trimText(title);
      }
      if ('kind' in body) {
        const kind = asText(body.kind);
        if (kind === null) throw notNullViolation('trip_lists', 'kind');
        next.kind = kind;
      }
      if ('color' in body) {
        const color = asText(body.color);
        if (color === null) throw notNullViolation('trip_lists', 'color');
        next.color = color;
      }
      if ('checkable' in body) {
        const checkable = asBoolean(body.checkable);
        if (checkable === null) throw notNullViolation('trip_lists', 'checkable');
        next.checkable = checkable;
      }
      if ('position' in body) {
        const position = asInteger(body.position);
        if (position === null) throw notNullViolation('trip_lists', 'position');
        next.position = position;
      }
      next.updated_at = nowIso();
      validateList(next);
      return { row, next };
    });
    for (const { row, next } of changes) Object.assign(row, next);
    return targets.map((r) => ({ ...r }));
  }

  deleteLists(userId: string, matches: (row: TripListRow) => boolean): void {
    const doomed = new Set(
      this.visibleLists(userId)
        .filter(matches)
        .map((l) => l.id),
    );
    remove(this.lists, (l) => doomed.has(l.id));
    remove(this.items, (i) => doomed.has(i.list_id));
  }

  // --- trip_list_items writes -----------------------------------------------------------------

  insertItem(userId: string, body: Record<string, unknown>): TripListItemRow {
    for (const key of Object.keys(body)) {
      if (!(ITEM_COLUMNS as readonly string[]).includes(key)) {
        throw unknownColumn('trip_list_items', key);
      }
    }
    const id = asUuid(body.id) ?? nextUuid();
    const listId = asUuid(body.list_id);
    let text = asText(body.text);
    // The column default applies only when the key is missing; an explicit null is NULL.
    const checked = 'checked' in body ? asBoolean(body.checked) : false;
    let position = asInteger(body.position);

    if (text !== null) text = trimText(text);

    const list = this.visibleLists(userId).find((l) => l.id === listId);
    if (!list) {
      throw listTpError('TP_NOT_FOUND', 'list', 'The list does not exist or is not accessible.');
    }
    const count = this.items.filter((i) => i.list_id === list.id).length;
    if (count >= MAX_ITEMS_PER_LIST) {
      throw listTpError(
        'TP_LIMIT',
        'too_many_list_items',
        `list ${list.id} already has ${count} items; at most ${MAX_ITEMS_PER_LIST}`,
      );
    }
    position ??= this.maxItemPosition(list.id) + 1;

    if (text === null) throw notNullViolation('trip_list_items', 'text');
    if (checked === null) throw notNullViolation('trip_list_items', 'checked');
    const row: TripListItemRow = {
      id,
      list_id: list.id,
      text,
      checked,
      position,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    validateItem(row);
    if (this.items.some((i) => i.id === id)) throw duplicateKey('trip_list_items');
    this.items.push(row);
    return row;
  }

  updateItems(
    userId: string,
    matches: (row: TripListItemRow) => boolean,
    body: Record<string, unknown>,
  ): TripListItemRow[] {
    for (const key of Object.keys(body)) {
      if (!(ITEM_COLUMNS as readonly string[]).includes(key)) {
        throw unknownColumn('trip_list_items', key);
      }
    }
    for (const key of Object.keys(body)) {
      if (!ITEM_UPDATABLE.has(key)) throw permissionDeniedFor('trip_list_items');
    }
    const targets = this.visibleItems(userId).filter(matches);
    const changes = targets.map((row) => {
      const next = { ...row };
      if ('text' in body) {
        const text = asText(body.text);
        if (text === null) throw notNullViolation('trip_list_items', 'text');
        next.text = trimText(text);
      }
      if ('checked' in body) {
        const checked = asBoolean(body.checked);
        if (checked === null) throw notNullViolation('trip_list_items', 'checked');
        next.checked = checked;
      }
      if ('position' in body) {
        const position = asInteger(body.position);
        if (position === null) throw notNullViolation('trip_list_items', 'position');
        next.position = position;
      }
      next.updated_at = nowIso();
      validateItem(next);
      return { row, next };
    });
    for (const { row, next } of changes) Object.assign(row, next);
    return targets.map((r) => ({ ...r }));
  }

  deleteItems(userId: string, matches: (row: TripListItemRow) => boolean): void {
    const doomed = new Set(
      this.visibleItems(userId)
        .filter(matches)
        .map((i) => i.id),
    );
    remove(this.items, (i) => doomed.has(i.id));
  }

  private maxListPosition(tripId: string): number {
    return this.lists
      .filter((l) => l.trip_id === tripId)
      .reduce((max, l) => Math.max(max, l.position), 0);
  }

  private maxItemPosition(listId: string): number {
    return this.items
      .filter((i) => i.list_id === listId)
      .reduce((max, i) => Math.max(max, i.position), 0);
  }

  // --- RPCs -----------------------------------------------------------------------------------

  static readonly RPCS = new Set([
    'copy_trip_list',
    'import_trip_lists',
    'reorder_trip_lists',
    'reorder_trip_list_items',
  ]);

  rpc(userId: string, fn: string, args: Record<string, unknown>): unknown {
    switch (fn) {
      case 'copy_trip_list':
        expectArgs(fn, args, ['list_id', 'target_trip_id']);
        return this.atomic(() => this.copyTripList(userId, args));
      case 'import_trip_lists':
        expectArgs(fn, args, ['trip_id', 'lists']);
        return this.atomic(() => this.importTripLists(userId, args));
      case 'reorder_trip_lists':
        expectArgs(fn, args, ['trip_id', 'list_ids']);
        return this.atomic(() => this.reorderTripLists(userId, args));
      case 'reorder_trip_list_items':
        expectArgs(fn, args, ['list_id', 'item_ids']);
        return this.atomic(() => this.reorderTripListItems(userId, args));
      default:
        throw functionNotFound(fn, Object.keys(args));
    }
  }

  private copyTripList(userId: string, args: Record<string, unknown>): TripListRow {
    const listId = asUuid(args.list_id);
    const targetTripId = asUuid(args.target_trip_id);
    if (listId === null) throw listTpError('TP_VALIDATION', 'list_id', 'list_id is required');
    if (targetTripId === null) {
      throw listTpError('TP_VALIDATION', 'target_trip_id', 'target_trip_id is required');
    }
    const source = this.visibleLists(userId).find((l) => l.id === listId);
    if (!source) {
      throw listTpError('TP_NOT_FOUND', 'list', 'The list does not exist or is not accessible.');
    }
    const copy = this.insertList(userId, {
      trip_id: targetTripId,
      title: source.title,
      kind: source.kind,
      color: source.color,
      checkable: source.checkable,
    });
    this.items
      .filter((i) => i.list_id === source.id)
      .sort(byPosition)
      .forEach((item, index) => {
        this.insertItem(userId, {
          list_id: copy.id,
          text: item.text,
          checked: false,
          position: index + 1,
        });
      });
    return { ...copy };
  }

  private importTripLists(userId: string, args: Record<string, unknown>) {
    const tripId = asUuid(args.trip_id);
    const lists = args.lists;
    if (tripId === null) throw listTpError('TP_VALIDATION', 'trip_id', 'trip_id is required');
    if (!Array.isArray(lists)) {
      throw listTpError('TP_VALIDATION', 'lists', 'lists must be a JSON array');
    }
    if (lists.length === 0) {
      throw listTpError('TP_VALIDATION', 'lists', 'lists must not be empty');
    }

    // 1. Validate everything (> 30 lists, then each list and item).
    validateListPayload(lists, '');

    // 2. Trip access and the per-trip limit.
    const trip = this.host.visibleTrips(userId).find((t) => t.id === tripId);
    if (!trip) {
      throw listTpError('TP_NOT_FOUND', 'trip', 'The trip does not exist or is not accessible.');
    }
    const existing = this.lists.filter((l) => l.trip_id === trip.id).length;
    if (existing + lists.length > MAX_LISTS_PER_TRIP) {
      throw listTpError(
        'TP_LIMIT',
        'too_many_lists',
        `trip has ${existing} lists, importing ${lists.length}; at most ${MAX_LISTS_PER_TRIP} per trip`,
      );
    }

    // 3. Write.
    return { lists: this.insertListPayload(userId, trip.id, lists) };
  }

  /**
   * private.insert_list_payload (LIST-6): inserts an already validated `lists` payload into a
   * trip, in array order (the triggers trim, append positions and fill defaults; items get
   * positions 1..n and keep `checked`). Returns `[{ list, item_count }]` in input order. Used by
   * import_trip_lists and by FakeDb's import_trips.
   */
  insertListPayload(userId: string, tripId: string, lists: readonly unknown[]) {
    return (lists as Record<string, unknown>[]).map((l) => {
      const list = this.insertList(userId, {
        trip_id: tripId,
        title: l.title,
        kind: l.kind,
        color: l.color ?? null,
        checkable: l.checkable ?? null,
      });
      const items = (l.items ?? []) as Record<string, unknown>[];
      items.forEach((item, m) => {
        this.insertItem(userId, {
          list_id: list.id,
          text: item.text,
          checked: item.checked ?? false,
          position: m + 1,
        });
      });
      return { list: { ...list }, item_count: items.length };
    });
  }

  private reorderTripLists(userId: string, args: Record<string, unknown>): TripListRow[] {
    const tripId = asUuid(args.trip_id);
    const ids = uuidArrayArg(args.list_ids);
    if (tripId === null) throw listTpError('TP_VALIDATION', 'trip_id', 'trip_id is required');
    if (ids === null || ids.length > MAX_REORDER_IDS) {
      throw listTpError(
        'TP_VALIDATION',
        'list_ids',
        'list_ids must be an array of at most 1000 ids',
      );
    }
    const trip = this.host.visibleTrips(userId).find((t) => t.id === tripId);
    if (!trip) {
      throw listTpError('TP_NOT_FOUND', 'trip', 'The trip does not exist or is not accessible.');
    }
    renumber(
      this.lists.filter((l) => l.trip_id === trip.id),
      ids,
    );
    return this.lists
      .filter((l) => l.trip_id === trip.id)
      .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1))
      .map((l) => ({ ...l }));
  }

  private reorderTripListItems(userId: string, args: Record<string, unknown>): TripListItemRow[] {
    const listId = asUuid(args.list_id);
    const ids = uuidArrayArg(args.item_ids);
    if (listId === null) throw listTpError('TP_VALIDATION', 'list_id', 'list_id is required');
    if (ids === null || ids.length > MAX_REORDER_IDS) {
      throw listTpError(
        'TP_VALIDATION',
        'item_ids',
        'item_ids must be an array of at most 1000 ids',
      );
    }
    const list = this.visibleLists(userId).find((l) => l.id === listId);
    if (!list) {
      throw listTpError('TP_NOT_FOUND', 'list', 'The list does not exist or is not accessible.');
    }
    renumber(
      this.items.filter((i) => i.list_id === list.id),
      ids,
    );
    return this.items
      .filter((i) => i.list_id === list.id)
      .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1))
      .map((i) => ({ ...i }));
  }
}

// --- helpers --------------------------------------------------------------------------------

/**
 * private.validate_list_payload (LIST-6): validates a `lists` payload; `prefix` ('' or
 * 'trip:<t>:') is prepended to every detail. Not an array → TP_VALIDATION '<prefix>lists';
 * more than 30 → TP_LIMIT '<prefix>too_many_lists'; then each list and item, 1-based, in the
 * same order as the SQL. An empty array is accepted (callers decide).
 */
export function validateListPayload(lists: unknown, prefix: string): void {
  if (!Array.isArray(lists)) {
    throw listTpError('TP_VALIDATION', `${prefix}lists`, 'lists must be a JSON array');
  }
  if (lists.length > MAX_LISTS_PER_TRIP) {
    throw listTpError(
      'TP_LIMIT',
      `${prefix}too_many_lists`,
      `${lists.length} lists; at most ${MAX_LISTS_PER_TRIP} per trip`,
    );
  }
  lists.forEach((raw: unknown, i) => {
    const p = `${prefix}list:${i + 1}`;
    if (jsonType(raw) !== 'object') {
      throw listTpError('TP_VALIDATION', p, 'each list must be a JSON object');
    }
    const l = raw as Record<string, unknown>;
    if (jsonType(l.title) !== 'string') {
      throw listTpError('TP_VALIDATION', `${p}:title`, 'title must be a string');
    }
    if (!listTextIsValid(trimText(l.title as string), MAX_TITLE_LENGTH)) {
      throw listTpError(
        'TP_VALIDATION',
        `${p}:title`,
        'title must be 1..60 characters after trimming, without control characters',
      );
    }
    if (jsonType(l.kind) !== 'string' || !LIST_KINDS.includes(l.kind as string)) {
      throw listTpError('TP_VALIDATION', `${p}:kind`, 'kind must be todo, packing or notes');
    }
    const colorType = jsonType(l.color) ?? 'null';
    if (colorType !== 'null' && (colorType !== 'string' || !COLOR.test(l.color as string))) {
      throw listTpError('TP_VALIDATION', `${p}:color`, 'color must be #RRGGBB or omitted');
    }
    if (!['null', 'boolean'].includes(jsonType(l.checkable) ?? 'null')) {
      throw listTpError(
        'TP_VALIDATION',
        `${p}:checkable`,
        'checkable must be a boolean or omitted',
      );
    }
    if (!['null', 'array'].includes(jsonType(l.items) ?? 'null')) {
      throw listTpError('TP_VALIDATION', `${p}:items`, 'items must be a JSON array or omitted');
    }
    const items = (l.items ?? []) as unknown[];
    if (items.length > MAX_ITEMS_PER_LIST) {
      throw listTpError(
        'TP_LIMIT',
        `${p}:too_many_items`,
        `${p}: ${items.length} items; at most ${MAX_ITEMS_PER_LIST} per list`,
      );
    }
    items.forEach((rawItem: unknown, m) => {
      const q = `${p}:item:${m + 1}`;
      if (jsonType(rawItem) !== 'object') {
        throw listTpError('TP_VALIDATION', q, 'each item must be a JSON object');
      }
      const item = rawItem as Record<string, unknown>;
      if (jsonType(item.text) !== 'string') {
        throw listTpError('TP_VALIDATION', `${q}:text`, 'text must be a string');
      }
      if (!listTextIsValid(trimText(item.text as string), MAX_ITEM_TEXT_LENGTH)) {
        throw listTpError(
          'TP_VALIDATION',
          `${q}:text`,
          'text must be 1..300 characters after trimming, without control characters',
        );
      }
      if (!['null', 'boolean'].includes(jsonType(item.checked) ?? 'null')) {
        throw listTpError('TP_VALIDATION', `${q}:checked`, 'checked must be a boolean or omitted');
      }
    });
  });
}

/** Check constraints in constraint-name order (as Postgres evaluates them). */
function validateList(row: TripListRow): void {
  if (!COLOR.test(row.color)) throw checkViolation('trip_lists', 'trip_lists_color_format');
  if (!LIST_KINDS.includes(row.kind)) throw checkViolation('trip_lists', 'trip_lists_kind_valid');
  if (row.position < 0 || row.position > MAX_POSITION) {
    throw checkViolation('trip_lists', 'trip_lists_position_range');
  }
  if (!listTextIsValid(row.title, MAX_TITLE_LENGTH)) {
    throw checkViolation('trip_lists', 'trip_lists_title_valid');
  }
}

function validateItem(row: TripListItemRow): void {
  if (row.position < 0 || row.position > MAX_POSITION) {
    throw checkViolation('trip_list_items', 'trip_list_items_position_range');
  }
  if (!listTextIsValid(row.text, MAX_ITEM_TEXT_LENGTH)) {
    throw checkViolation('trip_list_items', 'trip_list_items_text_valid');
  }
}

/** PostgREST resolves an RPC by its argument names: missing or extra names → PGRST202. */
function expectArgs(fn: string, args: Record<string, unknown>, names: readonly string[]): void {
  const given = Object.keys(args);
  if (given.length !== names.length || !names.every((n) => given.includes(n))) {
    throw functionNotFound(fn, given);
  }
}

/** A uuid[] argument: NULL stays null; elements may be NULL; a malformed id is 22P02. */
function uuidArrayArg(value: unknown): (string | null)[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    throw new DbFailure(400, {
      code: '22P02',
      message: `malformed array literal: "${String(value)}"`,
      details: null,
      hint: null,
    });
  }
  return value.map((v) => asUuid(v));
}

/**
 * Positions 1..n: the given ids first (first occurrence counts), then the rest in their previous
 * order (position, created_at, id). Ids not among `rows` are ignored. Only changed rows are
 * touched (updated_at).
 */
function renumber<
  T extends { id: string; position: number; created_at: string; updated_at: string },
>(rows: T[], ids: readonly (string | null)[]): void {
  const wanted = new Map<string, number>();
  ids.forEach((id, index) => {
    if (id !== null && !wanted.has(id)) wanted.set(id, index);
  });
  const ranked = [...rows].sort((a, b) => {
    const wa = wanted.get(a.id);
    const wb = wanted.get(b.id);
    if (wa !== undefined && wb !== undefined) return wa - wb;
    if (wa !== undefined) return -1;
    if (wb !== undefined) return 1;
    return byPosition(a, b);
  });
  ranked.forEach((row, index) => {
    if (row.position !== index + 1) {
      row.position = index + 1;
      row.updated_at = nowIso();
    }
  });
}
