import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { AppError } from '@/data';
import type { TripListWithItems } from '@/domain';
import {
  isPendingItem,
  withoutPendingListItems,
  listKeys,
  useCreateItem,
  useDeleteList,
  useReorderItems,
  useReorderLists,
  useTripListsQuery,
  useUpdateItem,
  useUpdateList,
} from './hooks';
import { createTestQueryClient, makeItem, notesList, packingList, trip } from './testData';

const repo = vi.hoisted(() => ({
  listByTrip: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  createItem: vi.fn(),
  updateItem: vi.fn(),
  deleteItem: vi.fn(),
  reorderLists: vi.fn(),
  reorderItems: vi.fn(),
  copy: vi.fn(),
  importMany: vi.fn(),
}));

vi.mock('@/data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/data')>();
  return { ...actual, listsRepo: repo };
});

const key = listKeys.byTrip(trip.id);

function setup(lists: TripListWithItems[] = [packingList(), notesList()]) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(key, lists);
  // A refetch returns what the "server" has: the cache as it is then.
  repo.listByTrip.mockImplementation(async () => queryClient.getQueryData(key));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const cached = () => queryClient.getQueryData<TripListWithItems[]>(key) ?? [];
  return { queryClient, wrapper, cached };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // The hook handles the rejection; this keeps the test's own copy from being "unhandled".
  promise.catch(() => {});
  return { promise, resolve, reject };
}

beforeEach(() => {
  for (const fn of Object.values(repo)) fn.mockReset();
});

describe('useUpdateItem', () => {
  it('checks at once and keeps the check when the server agrees', async () => {
    const { wrapper, cached } = setup();
    const pending = deferred<ReturnType<typeof makeItem>>();
    repo.updateItem.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useUpdateItem(trip.id), { wrapper });

    act(() => result.current.mutate({ id: 'i2', patch: { checked: true } }));
    await waitFor(() => expect(cached()[0]?.items.find((i) => i.id === 'i2')?.checked).toBe(true));

    await act(async () =>
      pending.resolve(makeItem({ id: 'i2', text: 'מטען', checked: true, position: 2 })),
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(cached()[0]?.items.find((i) => i.id === 'i2')?.checked).toBe(true);
  });

  it('undoes only its own field when the server refuses', async () => {
    const { wrapper, cached } = setup();
    repo.updateItem.mockRejectedValue(new AppError('network'));
    const { result } = renderHook(() => useUpdateItem(trip.id), { wrapper });

    act(() => result.current.mutate({ id: 'i2', patch: { text: 'מטען נייד' } }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(cached()[0]?.items.find((i) => i.id === 'i2')?.text).toBe('מטען');
  });
});

describe('useCreateItem', () => {
  it('shows a pending placeholder, then the stored item', async () => {
    const { wrapper, cached } = setup();
    const pending = deferred<ReturnType<typeof makeItem>>();
    repo.createItem.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useCreateItem(trip.id), { wrapper });

    act(() => result.current.mutate({ listId: 'list-1', text: 'כובע' }));
    await waitFor(() => expect(cached()[0]?.items).toHaveLength(4));
    const placeholder = cached()[0]?.items.at(-1);
    expect(placeholder && isPendingItem(placeholder)).toBe(true);
    expect(placeholder).toMatchObject({ text: 'כובע', checked: false, position: 4 });

    await act(async () => pending.resolve(makeItem({ id: 'i4', text: 'כובע', position: 4 })));
    await waitFor(() => expect(cached()[0]?.items.at(-1)?.id).toBe('i4'));
    expect(cached()[0]?.items.some(isPendingItem)).toBe(false);
    expect(repo.createItem).toHaveBeenCalledWith('list-1', { text: 'כובע' });
  });

  it('removes the placeholder when the create fails', async () => {
    const { wrapper, cached } = setup();
    repo.createItem.mockRejectedValue(
      new AppError('validation', { reason: 'too_many_list_items' }),
    );
    const { result } = renderHook(() => useCreateItem(trip.id), { wrapper });

    act(() => result.current.mutate({ listId: 'list-1', text: 'כובע' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(cached()[0]?.items).toHaveLength(3);
  });
});

describe('useDeleteList', () => {
  it('removes the list at once and puts it back in place on error', async () => {
    const { wrapper, cached } = setup();
    const pending = deferred<void>();
    repo.delete.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useDeleteList(trip.id), { wrapper });

    act(() => result.current.mutate('list-1'));
    await waitFor(() => expect(cached().map((l) => l.list.id)).toEqual(['list-2']));

    await act(async () => pending.reject(new AppError('network')));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(cached().map((l) => l.list.id)).toEqual(['list-1', 'list-2']);
  });
});

describe('useUpdateList', () => {
  it('applies a patch optimistically and restores it on error', async () => {
    const { wrapper, cached } = setup();
    const pending = deferred<never>();
    repo.update.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useUpdateList(trip.id), { wrapper });

    act(() => result.current.mutate({ id: 'list-1', patch: { checkable: false } }));
    await waitFor(() => expect(cached()[0]?.list.checkable).toBe(false));

    await act(async () => pending.reject(new AppError('unknown')));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(cached()[0]?.list.checkable).toBe(true);
  });
});

describe('reorder', () => {
  it('renumbers items 1..n in the given order', async () => {
    const { wrapper, cached } = setup();
    repo.reorderItems.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useReorderItems(trip.id), { wrapper });

    act(() => result.current.mutate({ listId: 'list-1', ids: ['i1', 'i3', 'i2'] }));
    await waitFor(() =>
      expect(cached()[0]?.items.map((i) => [i.id, i.position])).toEqual([
        ['i1', 1],
        ['i3', 2],
        ['i2', 3],
      ]),
    );
    expect(repo.reorderItems).toHaveBeenCalledWith('list-1', ['i1', 'i3', 'i2']);
  });

  it('restores the list order when the server refuses', async () => {
    const { wrapper, cached } = setup();
    repo.reorderLists.mockRejectedValue(new AppError('network'));
    const { result } = renderHook(() => useReorderLists(trip.id), { wrapper });

    act(() => result.current.mutate(['list-2', 'list-1']));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(cached().map((l) => l.list.id)).toEqual(['list-1', 'list-2']);
  });

  it('sends writes of a trip one at a time, in order', async () => {
    const { wrapper } = setup();
    const first = deferred<ReturnType<typeof makeItem>>();
    repo.updateItem.mockReturnValueOnce(first.promise);
    repo.reorderItems.mockResolvedValue([]);
    const { result } = renderHook(
      () => ({ update: useUpdateItem(trip.id), reorder: useReorderItems(trip.id) }),
      { wrapper },
    );

    act(() => result.current.update.mutate({ id: 'i2', patch: { checked: true } }));
    act(() => result.current.reorder.mutate({ listId: 'list-1', ids: ['i3', 'i2', 'i1'] }));
    await waitFor(() => expect(repo.updateItem).toHaveBeenCalled());
    expect(repo.reorderItems).not.toHaveBeenCalled();

    await act(async () => first.resolve(makeItem({ id: 'i2', checked: true, position: 2 })));
    await waitFor(() => expect(repo.reorderItems).toHaveBeenCalled());
  });
});

describe('withoutPendingListItems', () => {
  it('drops placeholders from cached lists and leaves other data alone', () => {
    const lists = [
      { ...packingList(), items: [makeItem({ id: 'i1' }), makeItem({ id: 'pending-x' })] },
    ];
    expect(withoutPendingListItems(lists)).toEqual([
      { ...lists[0], items: [makeItem({ id: 'i1' })] },
    ]);
    const clean = [packingList()];
    expect(withoutPendingListItems(clean)).toBe(clean);
    const other = [{ id: 'pending-trip' }];
    expect(withoutPendingListItems(other)).toBe(other);
    expect(withoutPendingListItems(undefined)).toBeUndefined();
  });

  it('is what the lists query keeps in the offline cache', async () => {
    const { wrapper, queryClient } = setup();
    renderHook(() => useTripListsQuery(trip.id), { wrapper });
    await waitFor(() =>
      expect(queryClient.getQueryCache().find({ queryKey: key })?.meta?.persistData).toBe(
        withoutPendingListItems,
      ),
    );
  });

  it('gives every placeholder its own id', async () => {
    const { wrapper, cached } = setup();
    repo.createItem.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useCreateItem(trip.id), { wrapper });
    act(() => result.current.mutate({ listId: 'list-1', text: 'א' }));
    act(() => result.current.mutate({ listId: 'list-1', text: 'ב' }));
    await waitFor(() => expect(cached()[0]?.items.filter(isPendingItem)).toHaveLength(2));
    const [a, b] = cached()[0]!.items.filter(isPendingItem);
    expect(a!.id).not.toBe(b!.id);
  });
});
