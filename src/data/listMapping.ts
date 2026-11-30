// Row ⇄ domain mapping for trip lists (LIST-2/LIST-3). Writes only ever contain columns the
// `authenticated` role may write: trip_lists (title, kind, color, checkable, position) and
// trip_list_items (text, checked, position); the insert triggers fill colour, checkable and
// position when they are omitted. Titles and texts are sent as `normalizeListText` output: the
// DB only trims, and the client previews the normalized form.

import {
  isListKind,
  normalizeHexColor,
  normalizeListText,
  type BackupList,
  type TripList,
  type TripListImportInput,
  type TripListInput,
  type TripListItem,
  type TripListItemInput,
  type TripListItemPatch,
  type TripListPatch,
  type TripListWithItems,
} from '@/domain';
import type { Database, Json } from './database.types';
import { AppError } from './errors';

type PublicSchema = Database['public'];
export type TripListRow = PublicSchema['Tables']['trip_lists']['Row'];
export type TripListInsert = PublicSchema['Tables']['trip_lists']['Insert'];
export type TripListUpdate = PublicSchema['Tables']['trip_lists']['Update'];
export type TripListItemRow = PublicSchema['Tables']['trip_list_items']['Row'];
export type TripListItemInsert = PublicSchema['Tables']['trip_list_items']['Insert'];
export type TripListItemUpdate = PublicSchema['Tables']['trip_list_items']['Update'];

/** A `trip_lists` row with its embedded items (`select('*, trip_list_items(*)')`). */
export type TripListWithItemsRow = TripListRow & { trip_list_items: TripListItemRow[] };

/** One item of an `import_trip_lists` list (snake_case, as the RPC expects). */
export interface ImportListItemJson {
  [key: string]: Json;
  text: string;
  checked: boolean;
}

/** One list of the `import_trip_lists` payload. Colour / checkable only when given. */
export interface ImportListJson {
  [key: string]: Json | undefined;
  title: string;
  kind: string;
  color?: string;
  checkable?: boolean;
  items: ImportListItemJson[];
}

/** One created list of `listsRepo.importMany`, in input order. */
export interface ImportedTripList {
  list: TripList;
  /** Items created in the list. */
  itemCount: number;
}

function invalidResponse(cause: unknown): AppError {
  return new AppError('unknown', { reason: 'invalid_response', cause });
}

// --- Reads ----------------------------------------------------------------------------------

export function tripListFromRow(row: TripListRow): TripList {
  // `kind` is a text column with a check constraint; anything else means an unexpected row.
  if (!isListKind(row.kind)) throw invalidResponse(row);
  return {
    id: row.id,
    tripId: row.trip_id,
    title: row.title,
    kind: row.kind,
    // The DB accepts any hex case; the domain's canonical form is upper-case (DEC-009).
    color: normalizeHexColor(row.color),
    checkable: row.checkable,
    position: row.position,
  };
}

export function tripListItemFromRow(row: TripListItemRow): TripListItem {
  return {
    id: row.id,
    listId: row.list_id,
    text: row.text,
    checked: row.checked,
    position: row.position,
  };
}

/** Items in `position` order (the UI applies `orderListItems` for display). */
export function tripListWithItemsFromRow(row: TripListWithItemsRow): TripListWithItems {
  const { trip_list_items: items, ...listRow } = row;
  return {
    list: tripListFromRow(listRow),
    items: items
      .map(tripListItemFromRow)
      .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}

// --- Writes ---------------------------------------------------------------------------------

/** Colour / checkable are left out unless given: the insert trigger fills the defaults. */
export function tripListInsertFromInput(tripId: string, input: TripListInput): TripListInsert {
  const insert: TripListInsert = {
    trip_id: tripId,
    title: normalizeListText(input.title),
    kind: input.kind,
  };
  if (input.color !== undefined) insert.color = normalizeHexColor(input.color);
  if (input.checkable !== undefined) insert.checkable = input.checkable;
  return insert;
}

/** Only the given fields; an empty patch gives `{}`. */
export function tripListUpdateFromPatch(patch: TripListPatch): TripListUpdate {
  const update: TripListUpdate = {};
  if (patch.title !== undefined) update.title = normalizeListText(patch.title);
  if (patch.kind !== undefined) update.kind = patch.kind;
  if (patch.color !== undefined) update.color = normalizeHexColor(patch.color);
  if (patch.checkable !== undefined) update.checkable = patch.checkable;
  return update;
}

/** The position is left out: the insert trigger appends the item. */
export function tripListItemInsertFromInput(
  listId: string,
  input: TripListItemInput,
): TripListItemInsert {
  const insert: TripListItemInsert = { list_id: listId, text: normalizeListText(input.text) };
  if (input.checked !== undefined) insert.checked = input.checked;
  return insert;
}

export function tripListItemUpdateFromPatch(patch: TripListItemPatch): TripListItemUpdate {
  const update: TripListItemUpdate = {};
  if (patch.text !== undefined) update.text = normalizeListText(patch.text);
  if (patch.checked !== undefined) update.checked = patch.checked;
  return update;
}

/** RPC `import_trip_lists` payload, camelCase → snake_case, in input order. */
export function importListsFromInputs(
  lists: readonly (TripListImportInput | BackupList)[],
): ImportListJson[] {
  return lists.map((list) => {
    const json: ImportListJson = {
      title: normalizeListText(list.title),
      kind: list.kind,
      items: list.items.map((item) => ({
        text: normalizeListText(item.text),
        checked: item.checked ?? false,
      })),
    };
    if (list.color !== undefined) json.color = normalizeHexColor(list.color);
    if (list.checkable !== undefined) json.checkable = list.checkable;
    return json;
  });
}

// --- RPC results (jsonb) --------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isTripListRowJson(value: unknown): value is TripListRow {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.trip_id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.kind === 'string' &&
    typeof value.color === 'string' &&
    typeof value.checkable === 'boolean' &&
    isInteger(value.position)
  );
}

/**
 * `import_trip_lists` returns jsonb `{ lists: [{ list: <trip_lists row>, item_count: <int> }] }`
 * in input order.
 */
export function importedListsFromJson(json: Json | null): ImportedTripList[] {
  if (!isRecord(json) || !Array.isArray(json.lists)) throw invalidResponse(json);
  return json.lists.map((entry) => {
    if (!isRecord(entry) || !isTripListRowJson(entry.list) || !isInteger(entry.item_count)) {
      throw invalidResponse(json);
    }
    return { list: tripListFromRow(entry.list), itemCount: entry.item_count };
  });
}
