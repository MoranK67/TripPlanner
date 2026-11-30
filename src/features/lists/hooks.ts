// TanStack Query hooks for trip lists (LIST-4, docs/specs/trip-lists.md). One cached query per
// trip (`listKeys.byTrip`) holds `TripListWithItems[]` exactly as `listsRepo.listByTrip` returns
// it; screens sort for display with `orderLists` / `orderListItems`. The cache is persisted with
// the rest of the query cache (M7.3), so lists stay readable offline.
//
// Writes of one trip share a mutation `scope`, so they reach the server one at a time and in
// order (a reorder never overtakes the create it depends on). Item and list edits are optimistic:
// the cache changes at once and the change is undone if the server refuses it (as the bank's
// delete, FR-5.7). The trip's lists are refetched once the last pending write has settled, so a
// refetch never overwrites optimistic changes that are still on their way.

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { listsRepo, type ImportedTripList } from '@/data';
import type {
  TripList,
  TripListImportInput,
  TripListInput,
  TripListItem,
  TripListItemPatch,
  TripListPatch,
  TripListWithItems,
} from '@/domain';

export const listKeys = {
  all: ['lists'] as const,
  byTrip: (tripId: string) => [...listKeys.all, 'trip', tripId] as const,
};

/** Mutation keys: every list write of a trip starts with `listMutationKeys.trip(tripId)`. */
export const listMutationKeys = {
  trip: (tripId: string) => ['lists', tripId] as const,
  createList: (tripId: string) => ['lists', tripId, 'create'] as const,
  importLists: (tripId: string) => ['lists', tripId, 'import'] as const,
  copyList: (tripId: string) => ['lists', tripId, 'copy'] as const,
};

/** All list writes of a trip run one after another, in order. */
const listScope = (tripId: string) => ({ id: `lists:${tripId}` });

/** Prefix of the id of an item that is still being created (not on the server yet). */
export const PENDING_ITEM_PREFIX = 'pending-';

/** True for an item added optimistically whose create has not returned yet. */
export function isPendingItem(item: Pick<TripListItem, 'id'>): boolean {
  return item.id.startsWith(PENDING_ITEM_PREFIX);
}

/**
 * A unique placeholder id (a counter would restart at 1 after a reload). `randomUUID` needs a
 * secure context (https / localhost); elsewhere (e.g. a phone on the LAN dev server) a random
 * fallback is unique enough for a short-lived placeholder.
 */
function uniqueId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Removes optimistic placeholders from a cached lists value; any other value is returned as is.
 * The lists query declares it as `meta.persistData`, so the saved offline cache (M7.3) never
 * holds a placeholder whose create did not finish (e.g. the tab was closed mid-save).
 */
export function withoutPendingListItems(data: unknown): unknown {
  if (!Array.isArray(data)) return data;
  const isListEntry = (entry: unknown): entry is TripListWithItems =>
    typeof entry === 'object' &&
    entry !== null &&
    'list' in entry &&
    Array.isArray((entry as { items?: unknown }).items);
  if (data.length === 0 || !data.every(isListEntry)) return data;
  if (!data.some((entry) => entry.items.some(isPendingItem))) return data;
  return data.map((entry) => ({ ...entry, items: entry.items.filter((i) => !isPendingItem(i)) }));
}

type Lists = TripListWithItems[];

/** All lists of a trip with their items (lists and items by position). */
export function useTripListsQuery(tripId: string) {
  return useQuery({
    queryKey: listKeys.byTrip(tripId),
    queryFn: () => listsRepo.listByTrip(tripId),
    // The offline cache (M7.3) saves the lists without items still being created.
    meta: { persistData: withoutPendingListItems },
  });
}

/** Shared plumbing of the list mutations of one trip. */
function useListCache(tripId: string) {
  const queryClient = useQueryClient();
  const key = listKeys.byTrip(tripId);
  return {
    queryClient,
    key,
    /** Stops in-flight reads (they would overwrite the optimistic change), then edits the cache. */
    async update(change: (lists: Lists) => Lists) {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<Lists>(key, (old) => (old ? change(old) : old));
    },
    edit(change: (lists: Lists) => Lists) {
      queryClient.setQueryData<Lists>(key, (old) => (old ? change(old) : old));
    },
    /** Refetch once no other write of this trip is pending (this one is still counted). */
    settle() {
      refetchWhenIdle(queryClient, tripId);
    },
  };
}

function refetchWhenIdle(queryClient: QueryClient, tripId: string) {
  if (queryClient.isMutating({ mutationKey: listMutationKeys.trip(tripId) }) <= 1) {
    void queryClient.invalidateQueries({ queryKey: listKeys.byTrip(tripId) });
  }
}

function mapList(
  lists: Lists,
  listId: string,
  change: (entry: TripListWithItems) => TripListWithItems,
) {
  return lists.map((entry) => (entry.list.id === listId ? change(entry) : entry));
}

function mapItem(lists: Lists, itemId: string, change: (item: TripListItem) => TripListItem) {
  return lists.map((entry) =>
    entry.items.some((i) => i.id === itemId)
      ? { ...entry, items: entry.items.map((i) => (i.id === itemId ? change(i) : i)) }
      : entry,
  );
}

function findItem(lists: Lists | undefined, itemId: string): TripListItem | undefined {
  for (const entry of lists ?? []) {
    const item = entry.items.find((i) => i.id === itemId);
    if (item) return item;
  }
  return undefined;
}

// --- Lists ---------------------------------------------------------------------------------

/** New list at the end of the page. Not optimistic: the dialog waits for the stored list. */
export function useCreateList(tripId: string) {
  const cache = useListCache(tripId);
  return useMutation({
    mutationKey: listMutationKeys.createList(tripId),
    scope: listScope(tripId),
    mutationFn: (input: TripListInput) => listsRepo.create(tripId, input),
    onSuccess: (list) => {
      cache.edit((lists) =>
        lists.some((l) => l.list.id === list.id) ? lists : [...lists, { list, items: [] }],
      );
    },
    // Also after an error: a timed-out create may have been saved (UX-3).
    onSettled: () => cache.settle(),
  });
}

/** Title / kind / colour / checkbox toggle. Optimistic, undone on error. */
export function useUpdateList(tripId: string) {
  const cache = useListCache(tripId);
  return useMutation({
    mutationKey: listMutationKeys.trip(tripId),
    scope: listScope(tripId),
    mutationFn: ({ id, patch }: { id: string; patch: TripListPatch }) =>
      listsRepo.update(id, patch),
    onMutate: async ({ id, patch }) => {
      const before = cache.queryClient
        .getQueryData<Lists>(cache.key)
        ?.find((l) => l.list.id === id)?.list;
      await cache.update((lists) =>
        mapList(lists, id, (entry) => ({ ...entry, list: { ...entry.list, ...patch } })),
      );
      return { before };
    },
    onSuccess: (list) => {
      cache.edit((lists) => mapList(lists, list.id, (entry) => ({ ...entry, list })));
    },
    onError: (_error, { id, patch }, context) => {
      const before = context?.before;
      if (!before) return;
      // Only the fields this edit changed go back, so a later edit of another field survives.
      const restore: Partial<TripList> = {};
      for (const field of Object.keys(patch) as (keyof TripListPatch)[]) {
        Object.assign(restore, { [field]: before[field] });
      }
      cache.edit((lists) =>
        mapList(lists, id, (entry) => ({ ...entry, list: { ...entry.list, ...restore } })),
      );
    },
    onSettled: () => cache.settle(),
  });
}

/** Deletes a list with its items. Optimistic: it comes back (in place) if the server fails. */
export function useDeleteList(tripId: string) {
  const cache = useListCache(tripId);
  return useMutation({
    mutationKey: listMutationKeys.trip(tripId),
    scope: listScope(tripId),
    mutationFn: (id: string) => listsRepo.delete(id),
    onMutate: async (id) => {
      const lists = cache.queryClient.getQueryData<Lists>(cache.key);
      const index = lists?.findIndex((l) => l.list.id === id) ?? -1;
      const removed = index >= 0 ? lists?.[index] : undefined;
      await cache.update((current) => current.filter((l) => l.list.id !== id));
      return { removed, index };
    },
    onError: (_error, _id, context) => {
      const removed = context?.removed;
      if (!removed) return;
      cache.edit((lists) => {
        if (lists.some((l) => l.list.id === removed.list.id)) return lists;
        const next = [...lists];
        next.splice(Math.min(context.index, next.length), 0, removed);
        return next;
      });
    },
    onSettled: () => cache.settle(),
  });
}

/** Sets positions 1..n in `ids` order (the shape the reorder RPC stores). */
function withPositions<T extends { id: string; position: number }>(
  entries: readonly T[],
  ids: readonly string[],
): T[] {
  const rank = new Map(ids.map((id, i) => [id, i + 1]));
  const rest = entries.filter((e) => !rank.has(e.id)).sort((a, b) => a.position - b.position);
  // Entries not named keep their relative order after the named ones (as the RPC does).
  rest.forEach((e, i) => rank.set(e.id, ids.length + i + 1));
  return entries
    .map((e) => ({ ...e, position: rank.get(e.id) ?? e.position }))
    .sort((a, b) => a.position - b.position);
}

/** Moves lists on the page: `ids` is the new page order. Optimistic, undone on error. */
export function useReorderLists(tripId: string) {
  const cache = useListCache(tripId);
  return useMutation({
    mutationKey: listMutationKeys.trip(tripId),
    scope: listScope(tripId),
    mutationFn: (ids: readonly string[]) => listsRepo.reorderLists(tripId, ids),
    onMutate: async (ids) => {
      const before = cache.queryClient
        .getQueryData<Lists>(cache.key)
        ?.map((l) => ({ id: l.list.id, position: l.list.position }));
      await cache.update((lists) => {
        const placed = withPositions(
          lists.map((l) => ({ id: l.list.id, position: l.list.position })),
          ids,
        );
        const position = new Map(placed.map((p) => [p.id, p.position]));
        return lists
          .map((l) => ({ ...l, list: { ...l.list, position: position.get(l.list.id) ?? 0 } }))
          .sort((a, b) => a.list.position - b.list.position);
      });
      return { before };
    },
    onError: (_error, _ids, context) => {
      const before = context?.before;
      if (!before) return;
      const position = new Map(before.map((p) => [p.id, p.position]));
      cache.edit((lists) =>
        lists
          .map((l) => ({
            ...l,
            list: { ...l.list, position: position.get(l.list.id) ?? l.list.position },
          }))
          .sort((a, b) => a.list.position - b.list.position),
      );
    },
    onSettled: () => cache.settle(),
  });
}

/** Copies a list (items unchecked) to the end of another trip's lists. */
export function useCopyList(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: listMutationKeys.copyList(tripId),
    scope: listScope(tripId),
    mutationFn: ({ listId, targetTripId }: { listId: string; targetTripId: string }) =>
      listsRepo.copy(listId, targetTripId),
    // Also after an error: a timed-out copy may have been saved.
    onSettled: (_list, _error, { targetTripId }) => {
      void queryClient.invalidateQueries({ queryKey: listKeys.byTrip(targetTripId) });
    },
  });
}

/** AI import (LIST-8): every list in one atomic call. The trip's lists are refetched after. */
export function useImportLists(tripId: string) {
  const cache = useListCache(tripId);
  return useMutation<ImportedTripList[], Error, readonly TripListImportInput[]>({
    mutationKey: listMutationKeys.importLists(tripId),
    scope: listScope(tripId),
    mutationFn: (inputs) => listsRepo.importMany(tripId, inputs),
    // Also after an error: a timed-out import may have been saved.
    onSettled: () => cache.settle(),
  });
}

// --- Items ---------------------------------------------------------------------------------

/**
 * Adds an item at the end of a list. Optimistic, so fast typing (Enter, Enter, …) shows every
 * item at once: a placeholder with a `pending-` id stands in until the server returns the stored
 * item; it is removed again if the create fails.
 */
export function useCreateItem(tripId: string) {
  const cache = useListCache(tripId);
  return useMutation({
    mutationKey: listMutationKeys.trip(tripId),
    scope: listScope(tripId),
    mutationFn: ({ listId, text }: { listId: string; text: string }) =>
      listsRepo.createItem(listId, { text }),
    onMutate: async ({ listId, text }) => {
      const tempId = `${PENDING_ITEM_PREFIX}${uniqueId()}`;
      await cache.update((lists) =>
        mapList(lists, listId, (entry) => {
          const position = entry.items.reduce((max, i) => Math.max(max, i.position), 0) + 1;
          return {
            ...entry,
            items: [...entry.items, { id: tempId, listId, text, checked: false, position }],
          };
        }),
      );
      return { tempId };
    },
    onSuccess: (item, { listId }, context) => {
      cache.edit((lists) =>
        mapList(lists, listId, (entry) => ({
          ...entry,
          items: entry.items.some((i) => i.id === item.id)
            ? entry.items.filter((i) => i.id !== context.tempId)
            : entry.items.map((i) => (i.id === context.tempId ? item : i)),
        })),
      );
    },
    onError: (_error, { listId }, context) => {
      if (!context) return;
      cache.edit((lists) =>
        mapList(lists, listId, (entry) => ({
          ...entry,
          items: entry.items.filter((i) => i.id !== context.tempId),
        })),
      );
    },
    // Also after an error: a timed-out create may have been saved.
    onSettled: () => cache.settle(),
  });
}

/** Text / check of an item. Optimistic, undone on error. Checking never moves its position. */
export function useUpdateItem(tripId: string) {
  const cache = useListCache(tripId);
  return useMutation({
    mutationKey: listMutationKeys.trip(tripId),
    scope: listScope(tripId),
    mutationFn: ({ id, patch }: { id: string; patch: TripListItemPatch }) =>
      listsRepo.updateItem(id, patch),
    onMutate: async ({ id, patch }) => {
      const before = findItem(cache.queryClient.getQueryData<Lists>(cache.key), id);
      await cache.update((lists) => mapItem(lists, id, (item) => ({ ...item, ...patch })));
      return { before };
    },
    onSuccess: (item) => {
      cache.edit((lists) => mapItem(lists, item.id, () => item));
    },
    onError: (_error, { id, patch }, context) => {
      const before = context?.before;
      if (!before) return;
      const restore: Partial<TripListItem> = {};
      if (patch.text !== undefined) restore.text = before.text;
      if (patch.checked !== undefined) restore.checked = before.checked;
      cache.edit((lists) => mapItem(lists, id, (item) => ({ ...item, ...restore })));
    },
    onSettled: () => cache.settle(),
  });
}

/** Deletes an item. Optimistic: it comes back if the server fails. */
export function useDeleteItem(tripId: string) {
  const cache = useListCache(tripId);
  return useMutation({
    mutationKey: listMutationKeys.trip(tripId),
    scope: listScope(tripId),
    mutationFn: (id: string) => listsRepo.deleteItem(id),
    onMutate: async (id) => {
      const removed = findItem(cache.queryClient.getQueryData<Lists>(cache.key), id);
      await cache.update((lists) =>
        lists.map((entry) => ({ ...entry, items: entry.items.filter((i) => i.id !== id) })),
      );
      return { removed };
    },
    onError: (_error, _id, context) => {
      const removed = context?.removed;
      if (!removed) return;
      cache.edit((lists) =>
        mapList(lists, removed.listId, (entry) =>
          entry.items.some((i) => i.id === removed.id)
            ? entry
            : { ...entry, items: [...entry.items, removed] },
        ),
      );
    },
    onSettled: () => cache.settle(),
  });
}

/**
 * Reorders the items of a list: `ids` is every item id in the new POSITION order (from
 * `moveListItemBy` / `moveListItemTo`). Optimistic, undone on error.
 */
export function useReorderItems(tripId: string) {
  const cache = useListCache(tripId);
  return useMutation({
    mutationKey: listMutationKeys.trip(tripId),
    scope: listScope(tripId),
    mutationFn: ({ listId, ids }: { listId: string; ids: readonly string[] }) =>
      listsRepo.reorderItems(listId, ids),
    onMutate: async ({ listId, ids }) => {
      const before = cache.queryClient
        .getQueryData<Lists>(cache.key)
        ?.find((l) => l.list.id === listId)
        ?.items.map((i) => ({ id: i.id, position: i.position }));
      await cache.update((lists) =>
        mapList(lists, listId, (entry) => ({ ...entry, items: withPositions(entry.items, ids) })),
      );
      return { before };
    },
    onError: (_error, { listId }, context) => {
      const before = context?.before;
      if (!before) return;
      const position = new Map(before.map((p) => [p.id, p.position]));
      cache.edit((lists) =>
        mapList(lists, listId, (entry) => ({
          ...entry,
          items: entry.items
            .map((i) => ({ ...i, position: position.get(i.id) ?? i.position }))
            .sort((a, b) => a.position - b.position),
        })),
      );
    },
    onSettled: () => cache.settle(),
  });
}
