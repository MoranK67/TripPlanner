// Trip lists (LIST-1..8, docs/specs/trip-lists.md): to-do, packing and important-notes lists that
// belong to one trip. Types mirror the DB tables `trip_lists` / `trip_list_items` (LIST-2) in
// camelCase; the limits mirror their check constraints and count triggers. Pure helpers only:
// validation, the "checked items go to the end" order, keyboard reorder and default colours.

import { isPaletteColor, nameLength, normalizeHexColor, paletteColorAt } from './guards';
import type { HexColor, PaletteColor } from './types';

// --- Types ---------------------------------------------------------------------------------

/** List kind, chosen at creation and changeable later. DB: `trip_lists.kind`. */
export type ListKind = 'todo' | 'packing' | 'notes';

/** Every kind, in the order the UI offers them. */
export const LIST_KINDS: readonly ListKind[] = ['todo', 'packing', 'notes'];

/** DB: `trip_lists` row. */
export interface TripList {
  id: string;
  tripId: string;
  /** Trimmed, 1..LIST_TITLE_MAX characters. */
  title: string;
  kind: ListKind;
  /** One of the activity palette colours (upper-case hex, as `PALETTE`). */
  color: HexColor;
  /** Items have checkboxes. Defaults from the kind (`defaultCheckable`), then a per-list toggle. */
  checkable: boolean;
  /** Order of the lists on the trip's lists page (ascending). */
  position: number;
}

/** DB: `trip_list_items` row. */
export interface TripListItem {
  id: string;
  listId: string;
  /** Trimmed, 1..LIST_ITEM_TEXT_MAX characters. */
  text: string;
  checked: boolean;
  /** Order within the list (ascending). Kept when checked, so unchecking restores the place. */
  position: number;
}

/** A list with its items, e.g. for export or copy. */
export interface TripListWithItems {
  list: TripList;
  items: TripListItem[];
}

// --- Limits (mirrored by the DB, LIST-2) ---------------------------------------------------

export const MAX_LISTS_PER_TRIP = 30;
export const MAX_ITEMS_PER_LIST = 300;
export const LIST_TITLE_MAX = 60;
export const LIST_ITEM_TEXT_MAX = 300;

/** Hebrew name of each kind, also the default title of a new list (and of an untitled import). */
export const LIST_KIND_DEFAULT_TITLES: Readonly<Record<ListKind, string>> = {
  todo: 'משימות',
  packing: 'ציוד לטיול',
  notes: 'נקודות חשובות',
};

/** Whether a new list of `kind` has checkboxes: to-do and packing do, notes do not. */
export function defaultCheckable(kind: ListKind): boolean {
  return kind !== 'notes';
}

export function isListKind(value: unknown): value is ListKind {
  return typeof value === 'string' && (LIST_KINDS as readonly string[]).includes(value);
}

// --- Text validation -----------------------------------------------------------------------

// Bidi controls, zero-width characters and BOM that sneak in when copying from RTL documents.
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

// C0, DEL and C1 control characters: the DB rejects them (U+0001..U+001F, U+007F..U+009F).
// eslint-disable-next-line no-control-regex -- matching control characters is the point.
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;

/**
 * Canonical form of a typed or imported title / item text: invisible bidi marks removed,
 * whitespace runs (including tabs and line breaks) collapsed to one space, trimmed. Other control
 * characters are kept, so the validators can report them. Send this form to the DB.
 */
export function normalizeListText(raw: string): string {
  return raw.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
}

/**
 * Why a title or item text cannot be stored. The UI maps every code to a Hebrew message.
 * - `empty`: nothing left after trimming (bidi marks alone count as empty);
 * - `control_char`: contains a control character (tab and newline included), as the DB rejects;
 * - `too_long`: longer than the limit after trimming (code points, as Postgres `char_length`).
 */
export type ListTextError = 'empty' | 'control_char' | 'too_long';

/**
 * Mirrors the DB checks on `trip_lists.title` / `trip_list_items.text`: the DB trims with the
 * JS `trim()` whitespace set, then requires 1..max characters and no control characters.
 * Invisible-only text is also rejected (the DB would accept it, but it is useless).
 */
function validateText(text: string, max: number): ListTextError | null {
  const trimmed = text.trim();
  if (normalizeListText(trimmed) === '') return 'empty';
  if (CONTROL.test(trimmed)) return 'control_char';
  if (nameLength(trimmed) > max) return 'too_long';
  return null;
}

/** Validates a list title as the DB will (`ListTextError`); pass `normalizeListText` output. */
export function validateListTitle(title: string): ListTextError | null {
  return validateText(title, LIST_TITLE_MAX);
}

/** Validates an item text as the DB will (`ListTextError`); pass `normalizeListText` output. */
export function validateListItemText(text: string): ListTextError | null {
  return validateText(text, LIST_ITEM_TEXT_MAX);
}

export function isValidListTitle(title: string): boolean {
  return validateListTitle(title) === null;
}

export function isValidListItemText(text: string): boolean {
  return validateListItemText(text) === null;
}

// --- Ordering ------------------------------------------------------------------------------

type Ordered = Pick<TripListItem, 'id' | 'position'>;
type OrderedItem = Pick<TripListItem, 'id' | 'position' | 'checked'>;

function byPosition(a: Ordered, b: Ordered): number {
  return a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Display order of a list's items (spec "checked items move to the end"): when `checkable`,
 * unchecked items by `position`, then checked items by `position`; otherwise all by `position`.
 * Ties are broken by id so the order is stable. Returns a new array.
 */
export function orderListItems<T extends OrderedItem>(
  items: readonly T[],
  checkable: boolean,
): T[] {
  const sorted = [...items].sort(byPosition);
  if (!checkable) return sorted;
  return [...sorted.filter((i) => !i.checked), ...sorted.filter((i) => i.checked)];
}

/** Lists of a trip in page order (by `position`, then id). Returns a new array. */
export function orderLists<T extends Ordered>(lists: readonly T[]): T[] {
  return [...lists].sort(byPosition);
}

/** `{ checked, total }` for the "7 מתוך 12" progress of a checkable list. */
export function listProgress(items: readonly Pick<TripListItem, 'checked'>[]): {
  checked: number;
  total: number;
} {
  return { checked: items.filter((i) => i.checked).length, total: items.length };
}

/** Position for a new list or item appended at the end: one above the current maximum. */
export function nextListPosition(entries: readonly Pick<TripListItem, 'position'>[]): number {
  let max = 0;
  for (const e of entries) if (Number.isFinite(e.position)) max = Math.max(max, e.position);
  return Math.floor(max) + 1;
}

// --- Reorder (drag and keyboard) -----------------------------------------------------------

/**
 * Moves `id` to `toIndex` (clamped to the ends) and returns the new id order. Returns an
 * unchanged copy when `id` is not in `ids`.
 */
export function moveIdTo(ids: readonly string[], id: string, toIndex: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return [...ids];
  const rest = ids.filter((_, i) => i !== from);
  const target = Number.isFinite(toIndex)
    ? Math.min(Math.max(Math.trunc(toIndex), 0), rest.length)
    : from;
  rest.splice(target, 0, id);
  return rest;
}

/** Moves `id` by `offset` places (−1 = up, +1 = down), stopping at the ends. */
export function moveIdBy(ids: readonly string[], id: string, offset: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return [...ids];
  return moveIdTo(ids, id, from + offset);
}

/**
 * Reorders `id` inside its group and keeps the other group's position slots (spec: unchecking
 * restores an item's original place). The group is the items with the same check state when
 * `checkable` (an unchecked item can never sit among the checked ones), else every item.
 * `move` gets the group's ids in position order and returns their new order; the group then
 * fills its own slots in turn. Returns every item id in the new position order.
 */
function reorderInGroup(
  items: readonly OrderedItem[],
  checkable: boolean,
  id: string,
  move: (groupIds: readonly string[]) => string[],
): string[] {
  const sorted = [...items].sort(byPosition);
  const item = sorted.find((i) => i.id === id);
  if (!item) return sorted.map((i) => i.id);
  const inGroup = (i: OrderedItem) => !checkable || i.checked === item.checked;
  const reordered = move(sorted.filter(inGroup).map((i) => i.id));
  let next = 0;
  return sorted.map((i) => {
    if (!inGroup(i)) return i.id;
    const moved = reordered[next] ?? i.id;
    next += 1;
    return moved;
  });
}

/**
 * Keyboard "move up / move down" of an item (spec LIST-1): moves it by `offset` places inside
 * its group (unchecked or checked, when `checkable`), keeping the other group's positions.
 * Returns every item id in the new position order: send it to the reorder call (positions become
 * 1..n), then display with `orderListItems`.
 */
export function moveListItemBy(
  items: readonly OrderedItem[],
  checkable: boolean,
  id: string,
  offset: number,
): string[] {
  return reorderInGroup(items, checkable, id, (ids) => moveIdBy(ids, id, offset));
}

/**
 * Drag of an item to `toGroupIndex`, its 0-based index inside its group (unchecked or checked,
 * when `checkable`; the whole list otherwise), as shown on screen. Same result as
 * `moveListItemBy`: every item id in the new position order.
 */
export function moveListItemTo(
  items: readonly OrderedItem[],
  checkable: boolean,
  id: string,
  toGroupIndex: number,
): string[] {
  return reorderInGroup(items, checkable, id, (ids) => moveIdTo(ids, id, toGroupIndex));
}

/** True if `moveListItemBy(items, checkable, id, offset)` would change the order. */
export function canMoveListItem(
  items: readonly OrderedItem[],
  checkable: boolean,
  id: string,
  offset: number,
): boolean {
  const before = [...items].sort(byPosition).map((i) => i.id);
  const after = moveListItemBy(items, checkable, id, offset);
  return before.some((v, i) => v !== after[i]);
}

// --- Colours -------------------------------------------------------------------------------

/** True if `value` (any case) is one of the activity palette colours, as the DB requires. */
export function isListColor(value: string): boolean {
  return isPaletteColor(normalizeHexColor(value));
}

/**
 * Colour for a new list, the same default as the DB (`trip_lists.color` omitted on insert): the
 * palette colour at the number of lists the trip already has, wrapping after 10.
 */
export function nextListColor(lists: readonly unknown[]): PaletteColor {
  return paletteColorAt(lists.length);
}

/**
 * Default colours for several new lists at once (AI import preview): continues `nextListColor`
 * after the trip's `existingCount` lists, one colour per new list.
 */
export function nextListColors(existingCount: number, count: number): PaletteColor[] {
  const start = Number.isFinite(existingCount) ? Math.max(0, Math.floor(existingCount)) : 0;
  return Array.from({ length: Math.max(0, Math.floor(count)) }, (_, i) =>
    paletteColorAt(start + i),
  );
}

// --- Write inputs (listsRepo, LIST-3) ------------------------------------------------------

/** Input for creating a list. Missing colour / checkable: the DB defaults (as `nextListColor`). */
export interface TripListInput {
  title: string;
  kind: ListKind;
  color?: HexColor;
  checkable?: boolean;
}

/** Editable list fields; missing fields keep their value. Changing `kind` keeps `checkable`. */
export interface TripListPatch {
  title?: string;
  kind?: ListKind;
  color?: HexColor;
  checkable?: boolean;
}

/** Input for adding an item; it is appended at the end of the list. */
export interface TripListItemInput {
  text: string;
  checked?: boolean;
}

/** Editable item fields; missing fields keep their value. Checking never changes the position. */
export interface TripListItemPatch {
  text?: string;
  checked?: boolean;
}

/** One list of an AI import or a backup restore (`import_trip_lists`), items in order. */
export interface TripListImportInput extends TripListInput {
  items: TripListItemInput[];
}
