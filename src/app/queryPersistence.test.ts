import { onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  createQueryCachePersistence,
  QUERY_CACHE_MAX_AGE_MS,
  QUERY_CACHE_STORAGE_KEY,
  QUERY_CACHE_THROTTLE_MS,
  QUERY_CACHE_VERSION,
  queryCacheBuster,
  type CacheStorage,
} from './queryPersistence';
import { createQueryClient } from './queryClient';

function memoryStorage(): CacheStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

interface Saved {
  buster: string;
  timestamp: number;
  clientState: { queries: { queryKey: unknown[] }[]; mutations: unknown[] };
}

function saved(storage: CacheStorage): Saved | null {
  const raw = storage.getItem(QUERY_CACHE_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as Saved) : null;
}

/** A cache as the app would have saved it for `userId`. */
function seed(
  storage: CacheStorage,
  userId: string,
  options: { buster?: string; age?: number } = {},
) {
  const source = new QueryClient();
  source.setQueryData(['trips', 'list'], [{ id: 't1', name: 'רומא' }]);
  storage.setItem(
    QUERY_CACHE_STORAGE_KEY,
    JSON.stringify({
      buster: options.buster ?? queryCacheBuster(userId),
      timestamp: Date.now() - (options.age ?? 0),
      clientState: {
        mutations: [],
        queries: source
          .getQueryCache()
          .getAll()
          .map((q) => ({ queryKey: q.queryKey, queryHash: q.queryHash, state: q.state })),
      },
    }),
  );
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  vi.useRealTimers();
  onlineManager.setOnline(true);
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

describe('query cache persistence (M7.3)', () => {
  it('keeps data for 7 days in memory and in storage', () => {
    expect(QUERY_CACHE_MAX_AGE_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(createQueryClient().getDefaultOptions().queries?.gcTime).toBe(QUERY_CACHE_MAX_AGE_MS);
  });

  it('ties the buster to the format version and the user', () => {
    expect(queryCacheBuster('u1')).toBe(`${QUERY_CACHE_VERSION}:u1`);
    expect(queryCacheBuster('u1')).not.toBe(queryCacheBuster('u2'));
  });

  it("restores the same user's saved cache", async () => {
    const storage = memoryStorage();
    seed(storage, 'u1');
    const client = new QueryClient();
    await createQueryCachePersistence(client, storage).start('u1');
    expect(client.getQueryData(['trips', 'list'])).toEqual([{ id: 't1', name: 'רומא' }]);
  });

  it("never restores another user's cache, and deletes it", async () => {
    const storage = memoryStorage();
    seed(storage, 'u1');
    const client = new QueryClient();
    await createQueryCachePersistence(client, storage).start('u2');
    expect(client.getQueryData(['trips', 'list'])).toBeUndefined();
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });

  it('discards a cache from an older format version', async () => {
    const storage = memoryStorage();
    seed(storage, 'u1', { buster: '0:u1' });
    const client = new QueryClient();
    await createQueryCachePersistence(client, storage).start('u1');
    expect(client.getQueryData(['trips', 'list'])).toBeUndefined();
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });

  it('discards a cache older than maxAge', async () => {
    const storage = memoryStorage();
    seed(storage, 'u1', { age: QUERY_CACHE_MAX_AGE_MS + 1000 });
    const client = new QueryClient();
    await createQueryCachePersistence(client, storage).start('u1');
    expect(client.getQueryData(['trips', 'list'])).toBeUndefined();
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });

  it('discards an unreadable cache without failing', async () => {
    const storage = memoryStorage();
    storage.setItem(QUERY_CACHE_STORAGE_KEY, '{not json');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      createQueryCachePersistence(new QueryClient(), storage).start('u1'),
    ).resolves.toBeUndefined();
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });

  it('saves successful queries only — no errors, no server check, no mutations', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');

    client.setQueryData(['trips', 'list'], [{ id: 't1' }]);
    client.setQueryData(['server-health'], true);
    await client
      .fetchQuery({
        queryKey: ['trips', 'detail', 'x'],
        queryFn: () => Promise.reject(new Error('x')),
      })
      .catch(() => {});
    void client
      .getMutationCache()
      .build(client, { mutationFn: () => new Promise(() => {}) })
      .execute(undefined)
      .catch(() => {});
    await vi.advanceTimersByTimeAsync(QUERY_CACHE_THROTTLE_MS + 10);

    const state = saved(storage);
    expect(state?.buster).toBe(queryCacheBuster('u1'));
    expect(state?.clientState.queries.map((q) => q.queryKey)).toEqual([['trips', 'list']]);
    expect(state?.clientState.mutations).toEqual([]);
  });

  it("saves what a query's meta.persistData keeps (LIST-4: no unsaved list items)", async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const client = new QueryClient();
    const dropPending = (data: unknown) =>
      Array.isArray(data) ? data.filter((x: { id: string }) => !x.id.startsWith('pending-')) : data;
    client.setQueryDefaults(['lists'], { meta: { persistData: dropPending } });
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    client.setQueryData(['lists', 'trip', 't1'], [{ id: 'i1' }, { id: 'pending-abc' }]);
    client.setQueryData(['trips', 'list'], [{ id: 'pending-trip' }]);
    await vi.advanceTimersByTimeAsync(QUERY_CACHE_THROTTLE_MS + 10);

    const queries = saved(storage)?.clientState.queries as unknown as {
      queryKey: unknown[];
      state: { data: unknown };
    }[];
    expect(queries.find((q) => q.queryKey[0] === 'lists')?.state.data).toEqual([{ id: 'i1' }]);
    // Queries without the meta are saved as they are; the in-memory cache is untouched.
    expect(queries.find((q) => q.queryKey[0] === 'trips')?.state.data).toEqual([
      { id: 'pending-trip' },
    ]);
    expect(client.getQueryData(['lists', 'trip', 't1'])).toHaveLength(2);
  });

  it('clear() deletes the saved cache, and a save still pending afterwards is dropped', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    client.setQueryData(['trips', 'list'], [{ id: 't1' }]);
    await vi.advanceTimersByTimeAsync(QUERY_CACHE_THROTTLE_MS + 10);
    expect(saved(storage)).not.toBeNull();

    // A change right before sign-out schedules a throttled save…
    client.setQueryData(['trips', 'list'], [{ id: 't2' }]);
    persistence.clear();
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
    // …which must not re-create the cache once it fires.
    await vi.advanceTimersByTimeAsync(QUERY_CACHE_THROTTLE_MS + 10);
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();

    // And nothing is saved any more.
    client.setQueryData(['trips', 'list'], [{ id: 't3' }]);
    await vi.advanceTimersByTimeAsync(QUERY_CACHE_THROTTLE_MS + 10);
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });

  it("a pending save of the previous user never lands under the next user's session", async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    client.setQueryData(['trips', 'list'], [{ id: 'mine' }]);
    // Switch user before u1's throttled save fires.
    client.clear();
    await persistence.start('u2');
    await vi.advanceTimersByTimeAsync(QUERY_CACHE_THROTTLE_MS + 10);
    const state = saved(storage);
    expect(state === null || state.buster === queryCacheBuster('u2')).toBe(true);
    expect(JSON.stringify(state)).not.toContain('mine');
  });

  it('overlapping starts for the same user (StrictMode) leave no subscription behind', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const setItem = vi.spyOn(storage, 'setItem');
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    // Not awaited: the second start begins while the first restore is still pending.
    const first = persistence.start('u1');
    persistence.stop();
    const second = persistence.start('u1');
    await Promise.all([first, second]);
    persistence.stop();

    client.setQueryData(['trips', 'list'], [{ id: 't1' }]);
    await vi.advanceTimersByTimeAsync(QUERY_CACHE_THROTTLE_MS + 10);
    expect(setItem).not.toHaveBeenCalled();
  });

  it('only one subscription is active after overlapping starts', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    const subscribers = () =>
      (client.getQueryCache() as unknown as { listeners: Set<unknown> }).listeners.size;
    const before = subscribers();
    await Promise.all([persistence.start('u1'), persistence.start('u1')]);
    expect(subscribers()).toBe(before + 1);
    persistence.stop();
    expect(subscribers()).toBe(before);
  });

  it('does nothing without storage', async () => {
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, null);
    await expect(persistence.start('u1')).resolves.toBeUndefined();
    expect(() => persistence.clear()).not.toThrow();
  });
});

describe('reload right after a change (CACHE-1)', () => {
  it('saves at once on pagehide instead of waiting for the throttle', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    client.setQueryData(['trips', 'list'], [{ id: 'new' }]);
    expect(saved(storage)).toBeNull(); // throttled: not written yet

    window.dispatchEvent(new Event('pagehide'));
    const state = saved(storage) as unknown as {
      buster: string;
      clientState: { queries: { state: { data: unknown } }[]; mutations: unknown[] };
    };
    expect(state.buster).toBe(queryCacheBuster('u1'));
    expect(state.clientState.queries[0]?.state.data).toEqual([{ id: 'new' }]);
    expect(state.clientState.mutations).toEqual([]);
    persistence.stop();
  });

  it('saves at once when the page is hidden, not when it becomes visible', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    client.setQueryData(['trips', 'list'], [{ id: 'new' }]);

    setVisibility('visible');
    expect(saved(storage)).toBeNull();
    setVisibility('hidden');
    expect(saved(storage)?.clientState.queries.map((q) => q.queryKey)).toEqual([['trips', 'list']]);
    persistence.stop();
  });

  it('the immediate save applies meta.persistData and skips the server check', async () => {
    const storage = memoryStorage();
    const client = new QueryClient();
    client.setQueryDefaults(['lists'], {
      meta: {
        persistData: (data: unknown) =>
          (data as { id: string }[]).filter((x) => !x.id.startsWith('pending-')),
      },
    });
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    client.setQueryData(['lists', 'trip', 't1'], [{ id: 'i1' }, { id: 'pending-x' }]);
    client.setQueryData(['server-health'], true);
    window.dispatchEvent(new Event('pagehide'));

    const queries = saved(storage)?.clientState.queries as unknown as {
      queryKey: unknown[];
      state: { data: unknown };
    }[];
    expect(queries.map((q) => q.queryKey)).toEqual([['lists', 'trip', 't1']]);
    expect(queries[0]?.state.data).toEqual([{ id: 'i1' }]);
    persistence.stop();
  });

  it('nothing is flushed after clear()', async () => {
    const storage = memoryStorage();
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    client.setQueryData(['trips', 'list'], [{ id: 't1' }]);
    persistence.clear();
    window.dispatchEvent(new Event('pagehide'));
    setVisibility('hidden');
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });

  it('nothing is flushed after stop()', async () => {
    const storage = memoryStorage();
    const setItem = vi.spyOn(storage, 'setItem');
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    client.setQueryData(['trips', 'list'], [{ id: 't1' }]);
    persistence.stop();
    window.dispatchEvent(new Event('pagehide'));
    setVisibility('hidden');
    expect(setItem).not.toHaveBeenCalled();
  });

  it("after a user switch, a flush saves only the new user's cache", async () => {
    const storage = memoryStorage();
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    client.setQueryData(['trips', 'list'], [{ id: 'mine' }]);
    client.clear(); // AuthProvider clears the in-memory cache on a user change
    await persistence.start('u2');
    client.setQueryData(['trips', 'list'], [{ id: 'theirs' }]);
    window.dispatchEvent(new Event('pagehide'));

    const state = saved(storage);
    expect(state?.buster).toBe(queryCacheBuster('u2'));
    expect(JSON.stringify(state)).toContain('theirs');
    expect(JSON.stringify(state)).not.toContain('mine');
    persistence.stop();
  });

  it('start → stop → start (StrictMode) leaves exactly one pagehide listener', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const pagehide = (spy: typeof add) => spy.mock.calls.filter(([type]) => type === 'pagehide');
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, memoryStorage());
    const first = persistence.start('u1');
    persistence.stop();
    const second = persistence.start('u1');
    await Promise.all([first, second]);
    expect(pagehide(add).length - pagehide(remove).length).toBe(1);
    persistence.stop();
    expect(pagehide(add).length - pagehide(remove).length).toBe(0);
    add.mockRestore();
    remove.mockRestore();
  });

  it('a flush with no changes since the last save writes nothing', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    const setItem = vi.spyOn(storage, 'setItem');
    setVisibility('hidden'); // nothing changed since the start
    expect(setItem).not.toHaveBeenCalled();

    client.setQueryData(['trips', 'list'], [{ id: 't1' }]);
    setVisibility('hidden');
    expect(setItem).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    setVisibility('hidden'); // app switch again, nothing new
    expect(setItem).toHaveBeenCalledTimes(1);

    // The throttled save also counts: after it ran, a flush has nothing to add.
    client.setQueryData(['trips', 'list'], [{ id: 't2' }]);
    await vi.advanceTimersByTimeAsync(QUERY_CACHE_THROTTLE_MS + 10);
    const writes = setItem.mock.calls.length;
    window.dispatchEvent(new Event('pagehide'));
    expect(setItem).toHaveBeenCalledTimes(writes);
    persistence.stop();
  });

  it('storage full: the immediate save drops the oldest queries until it fits', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const client = new QueryClient();
    const persistence = createQueryCachePersistence(client, storage);
    await persistence.start('u1');
    client.setQueryData(['trips', 'list'], [{ id: 'old' }]);
    vi.setSystemTime(Date.now() + 1000);
    client.setQueryData(['trips', 'detail', 't1'], { id: 't1' });
    const setItem = vi.spyOn(storage, 'setItem').mockImplementationOnce(() => {
      throw new Error('QuotaExceededError');
    });
    window.dispatchEvent(new Event('pagehide'));
    expect(setItem).toHaveBeenCalledTimes(2);
    expect(saved(storage)?.clientState.queries.map((q) => q.queryKey)).toEqual([
      ['trips', 'detail', 't1'],
    ]);
    persistence.stop();
  });

  it('online: restored queries are marked stale so they reload when shown', async () => {
    const storage = memoryStorage();
    seed(storage, 'u1');
    const client = new QueryClient();
    await createQueryCachePersistence(client, storage).start('u1');
    const query = client.getQueryCache().find({ queryKey: ['trips', 'list'] });
    expect(query?.state.data).toEqual([{ id: 't1', name: 'רומא' }]);
    expect(query?.state.isInvalidated).toBe(true);

    const queryFn = vi.fn(async () => [{ id: 't1', name: 'פריז' }]);
    const observer = new QueryObserver(client, {
      queryKey: ['trips', 'list'],
      queryFn,
      staleTime: 30_000,
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() =>
      expect(client.getQueryData(['trips', 'list'])).toEqual([{ id: 't1', name: 'פריז' }]),
    );
    expect(queryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('offline: restored queries stay as they are (read-only, no requests)', async () => {
    onlineManager.setOnline(false);
    const storage = memoryStorage();
    seed(storage, 'u1');
    const client = new QueryClient();
    await createQueryCachePersistence(client, storage).start('u1');
    const query = client.getQueryCache().find({ queryKey: ['trips', 'list'] });
    expect(query?.state.data).toEqual([{ id: 't1', name: 'רומא' }]);
    expect(query?.state.isInvalidated).toBe(false);

    const queryFn = vi.fn(async () => []);
    const observer = new QueryObserver(client, {
      queryKey: ['trips', 'list'],
      queryFn,
      staleTime: 30_000,
      networkMode: 'offlineFirst',
    });
    const unsubscribe = observer.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queryFn).not.toHaveBeenCalled();
    expect(client.getQueryData(['trips', 'list'])).toEqual([{ id: 't1', name: 'רומא' }]);
    unsubscribe();
  });
});
