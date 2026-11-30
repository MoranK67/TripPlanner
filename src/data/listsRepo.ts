// listsRepo (LIST-3, docs/specs/trip-lists.md). All methods throw AppError.
//
// DB realities (supabase/migrations/20261130120000_list2_trip_lists.sql):
//   - plain table CRUD under RLS (owner only, through the trip), as for activities;
//   - the insert triggers fill colour (palette by list count), checkable (kind ≠ notes) and
//     position (appended); they enforce 30 lists per trip / 300 items per list (TP_LIMIT);
//   - checking an item never changes its position: the client sorts (`orderListItems`);
//   - reorder, copy and import go through RPCs; reorders ignore unknown ids, so they are safe to
//     replay from the offline queue.
//
// Text: titles and item texts are sent as `normalizeListText` output (bidi marks removed,
// whitespace collapsed, trimmed). The UI must use that same form for its optimistic values (and
// validate it with `validateListTitle` / `validateListItemText`), so the cache matches the DB.

import type {
  TripList,
  TripListImportInput,
  TripListInput,
  TripListItem,
  TripListItemInput,
  TripListItemPatch,
  TripListPatch,
  TripListWithItems,
} from '@/domain';
import { AppError } from './errors';
import { runDb, runDbRequired, safeClientGetter } from './execute';
import {
  importedListsFromJson,
  importListsFromInputs,
  tripListFromRow,
  tripListInsertFromInput,
  tripListItemFromRow,
  tripListItemInsertFromInput,
  tripListItemUpdateFromPatch,
  tripListUpdateFromPatch,
  tripListWithItemsFromRow,
  type ImportedTripList,
} from './listMapping';
import { getSupabase, type TypedSupabaseClient } from './supabaseClient';
import {
  assertImportLists,
  assertListInput,
  assertListItemInput,
  assertListItemPatch,
  assertListPatch,
} from './validation';

export interface ListsRepo {
  /**
   * Every list of a trip with its items: lists by `position`, items by `position` (apply
   * `orderListItems` for display). An unknown or inaccessible trip gives `[]`.
   */
  listByTrip(tripId: string): Promise<TripListWithItems[]>;
  /**
   * New list at the end of the trip's lists. Colour and checkable default in the DB when omitted
   * (`nextListColor`, `defaultCheckable`). Errors: validation (reason title / kind / color, or
   * `too_many_lists`), not_found (trip).
   */
  create(tripId: string, input: TripListInput): Promise<TripList>;
  /**
   * Title / kind / colour / checkable; missing fields keep their value. Changing the kind does
   * not change checkable. Errors: validation (title / kind / color), not_found (list).
   */
  update(id: string, patch: TripListPatch): Promise<TripList>;
  /** Deletes the list and its items. Deleting a missing list is a no-op. */
  delete(id: string): Promise<void>;
  /**
   * New item at the end of the list. Errors: validation (text, or `too_many_list_items`),
   * not_found (list).
   */
  createItem(listId: string, input: TripListItemInput): Promise<TripListItem>;
  /** Text / checked; the position never changes. Errors: validation (text), not_found (list_item). */
  updateItem(id: string, patch: TripListItemPatch): Promise<TripListItem>;
  /** Deleting a missing item is a no-op. */
  deleteItem(id: string): Promise<void>;
  /**
   * RPC reorder_trip_lists: positions become 1..n in the order of `listIds` (lists not given
   * follow in their previous order; unknown ids are ignored). Returns all lists of the trip in
   * the new order. Errors: validation (trip_id / list_ids), not_found (trip).
   */
  reorderLists(tripId: string, listIds: readonly string[]): Promise<TripList[]>;
  /**
   * RPC reorder_trip_list_items: as `reorderLists`, for the items of one list (send the display
   * order, e.g. from `moveListItemBy`). Errors: validation (list_id / item_ids), not_found (list).
   */
  reorderItems(listId: string, itemIds: readonly string[]): Promise<TripListItem[]>;
  /**
   * RPC copy_trip_list: a copy at the end of `targetTripId` (may be the same trip) with every
   * item unchecked. Returns the new list (fetch the target trip's lists for its items).
   * Errors: validation (`too_many_lists`, list_id / target_trip_id), not_found (list / trip).
   */
  copy(listId: string, targetTripId: string): Promise<TripList>;
  /**
   * RPC import_trip_lists (AI import, LIST-8): all lists in one transaction, after the trip's
   * existing ones, items in order. Results in input order.
   * Errors (nothing stored): validation — 'lists', 'too_many_lists' (counting existing lists),
   * 'list:<n>:title|kind|color|checkable|items|too_many_items', 'list:<n>:item:<m>:text|checked'
   * (1-based); not_found (trip); network with `retryable: false` (it may have committed —
   * refetch the trip's lists before importing again).
   */
  importMany(tripId: string, lists: readonly TripListImportInput[]): Promise<ImportedTripList[]>;
}

/** `list:<n>` in a TP_LIMIT hint (the pre-follow-up form of the import error). */
const LIST_HINT = /\blist:(\d+)\b/;

function hintOf(cause: unknown): string | null {
  if (typeof cause !== 'object' || cause === null) return null;
  const hint = (cause as { hint?: unknown }).hint;
  return typeof hint === 'string' ? hint : null;
}

/**
 * Normalizes an `import_trip_lists` error: the over-300-items limit is always reported as
 * `list:<n>:too_many_items`. Current servers send that detail; earlier ones sent
 * `too_many_list_items` with `list:<n>` in the hint. A network error (or timeout) after the
 * request was sent may hide a commit, so it is never offered as a blind retry (as
 * `backupRepo.importAll`): `retryable: false`; the UI should refetch the lists first.
 */
export function toListImportError(error: AppError): AppError {
  if (error.kind === 'network' && error.retryable) {
    return new AppError(error.kind, {
      reason: error.reason,
      retryable: false,
      code: error.code,
      status: error.status,
      cause: error.cause,
    });
  }
  if (error.code !== 'TP_LIMIT' || error.reason !== 'too_many_list_items') return error;
  const list = LIST_HINT.exec(hintOf(error.cause) ?? '')?.[1];
  if (list === undefined) return error;
  return new AppError(error.kind, {
    reason: `list:${list}:too_many_items`,
    retryable: error.retryable,
    code: error.code,
    status: error.status,
    cause: error.cause,
  });
}

export function createListsRepo(getClient: () => TypedSupabaseClient): ListsRepo {
  const client = safeClientGetter(getClient);

  return {
    async listByTrip(tripId) {
      const db = client();
      const rows = await runDb(db, () =>
        db
          .from('trip_lists')
          .select('*, trip_list_items(*)')
          .eq('trip_id', tripId)
          .order('position', { ascending: true })
          .order('id', { ascending: true })
          .order('position', { referencedTable: 'trip_list_items', ascending: true }),
      );
      return (rows ?? []).map(tripListWithItemsFromRow);
    },

    async create(tripId, input) {
      assertListInput(input);
      const db = client();
      const row = await runDbRequired(
        db,
        () =>
          db.from('trip_lists').insert(tripListInsertFromInput(tripId, input)).select().single(),
        'list',
      );
      return tripListFromRow(row);
    },

    async update(id, patch) {
      assertListPatch(patch);
      const db = client();
      const update = tripListUpdateFromPatch(patch);
      // An empty patch still reads the row back, so the result is always the stored list.
      const row = await runDbRequired(
        db,
        () =>
          Object.keys(update).length === 0
            ? db.from('trip_lists').select().eq('id', id).maybeSingle()
            : db.from('trip_lists').update(update).eq('id', id).select().maybeSingle(),
        'list',
      );
      return tripListFromRow(row);
    },

    async delete(id) {
      const db = client();
      await runDb(db, () => db.from('trip_lists').delete().eq('id', id));
    },

    async createItem(listId, input) {
      assertListItemInput(input);
      const db = client();
      const row = await runDbRequired(
        db,
        () =>
          db
            .from('trip_list_items')
            .insert(tripListItemInsertFromInput(listId, input))
            .select()
            .single(),
        'list',
      );
      return tripListItemFromRow(row);
    },

    async updateItem(id, patch) {
      assertListItemPatch(patch);
      const db = client();
      const update = tripListItemUpdateFromPatch(patch);
      const row = await runDbRequired(
        db,
        () =>
          Object.keys(update).length === 0
            ? db.from('trip_list_items').select().eq('id', id).maybeSingle()
            : db.from('trip_list_items').update(update).eq('id', id).select().maybeSingle(),
        'list_item',
      );
      return tripListItemFromRow(row);
    },

    async deleteItem(id) {
      const db = client();
      await runDb(db, () => db.from('trip_list_items').delete().eq('id', id));
    },

    async reorderLists(tripId, listIds) {
      const db = client();
      const rows = await runDb(db, () =>
        db.rpc('reorder_trip_lists', { trip_id: tripId, list_ids: [...listIds] }),
      );
      return (rows ?? []).map(tripListFromRow);
    },

    async reorderItems(listId, itemIds) {
      const db = client();
      const rows = await runDb(db, () =>
        db.rpc('reorder_trip_list_items', { list_id: listId, item_ids: [...itemIds] }),
      );
      return (rows ?? []).map(tripListItemFromRow);
    },

    async copy(listId, targetTripId) {
      const db = client();
      const row = await runDbRequired(
        db,
        () => db.rpc('copy_trip_list', { list_id: listId, target_trip_id: targetTripId }),
        'list',
      );
      return tripListFromRow(row);
    },

    async importMany(tripId, lists) {
      assertImportLists(lists);
      const db = client();
      const json = await runDb(db, () =>
        db.rpc('import_trip_lists', { trip_id: tripId, lists: importListsFromInputs(lists) }),
      ).catch((error: unknown) => {
        throw error instanceof AppError ? toListImportError(error) : error;
      });
      return importedListsFromJson(json);
    },
  };
}

export const listsRepo: ListsRepo = createListsRepo(getSupabase);
