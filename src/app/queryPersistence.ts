import {
  defaultShouldDehydrateQuery,
  dehydrate,
  onlineManager,
  type DehydrateOptions,
  type Query,
  type QueryClient,
} from '@tanstack/react-query';
import {
  persistQueryClientRestore,
  persistQueryClientSubscribe,
  removeOldestQuery,
  type PersistedClient,
} from '@tanstack/react-query-persist-client';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';

// Offline read cache (M7.3, FR-8.3): the TanStack Query cache is saved to localStorage so the
// trips viewed last stay readable offline, also after a reload. Only successful queries are
// saved (never mutations), and a saved cache only ever comes back for the user who saved it.
// Auth tokens are not part of it: supabase-js keeps its own session storage.

/** localStorage key of the saved cache. */
export const QUERY_CACHE_STORAGE_KEY = 'trip-planner.query-cache';

/** A saved cache older than this is discarded; also the queries' `gcTime` (queryClient.ts). */
export const QUERY_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Bump when the shape of cached data changes (domain types, query keys): every saved cache with
 * an older version is thrown away instead of being fed to screens that expect the new shape.
 */
export const QUERY_CACHE_VERSION = '1';

/** Saving runs at most once per this many ms (a drag or an import changes many queries at once). */
export const QUERY_CACHE_THROTTLE_MS = 1_000;

/**
 * The persister's `buster`: the cache format version **and the user id**. A cache saved by another
 * user (or by an older version) never matches, so it is deleted on restore instead of shown.
 */
export function queryCacheBuster(userId: string): string {
  return `${QUERY_CACHE_VERSION}:${userId}`;
}

/** Queries that are worth keeping offline: successful ones, except the live server check. */
export function shouldPersistQuery(query: Query): boolean {
  // A saved "connected" result would contradict the offline banner after a reload.
  return defaultShouldDehydrateQuery(query) && query.queryKey[0] !== 'server-health';
}

/** Minimal storage API (localStorage, or a fake in tests). */
export type CacheStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** `window.localStorage`, or undefined where it is missing or blocked (some private modes). */
export function browserStorage(): CacheStorage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export interface QueryCachePersistence {
  /**
   * Restores the user's saved cache into the query client (a cache of another user or version is
   * deleted instead), then keeps saving changes. Resolves once the restore is done; never rejects.
   */
  start(userId: string): Promise<void>;
  /** Stops saving (the saved cache stays, e.g. for the next offline start). */
  stop(): void;
  /** Stops saving and deletes the saved cache (sign-out). */
  clear(): void;
}

/**
 * A query may declare `meta: { persistData }` to choose what of its data is saved, e.g. the trip
 * lists drop optimistic items that are still being created (LIST-4), so a reload never shows an
 * item that was not stored. The function itself is not saved (JSON leaves functions out).
 */
export type PersistDataTransform = (data: unknown) => unknown;

/** `client` with each query's `meta.persistData` applied to its data. */
export function withPersistData(client: PersistedClient): PersistedClient {
  const queries = client.clientState.queries;
  if (!queries.some((q) => typeof q.meta?.persistData === 'function')) return client;
  return {
    ...client,
    clientState: {
      ...client.clientState,
      queries: queries.map((q) => {
        const transform = q.meta?.persistData;
        if (typeof transform !== 'function') return q;
        return {
          ...q,
          state: { ...q.state, data: (transform as PersistDataTransform)(q.state.data) },
        };
      }),
    },
  };
}

const DEHYDRATE_OPTIONS: DehydrateOptions = {
  shouldDehydrateQuery: shouldPersistQuery,
  shouldDehydrateMutation: () => false,
};

/** Marker: `serialize` returns it for a write that must be dropped (see below). */
const SKIP_WRITE = '';

export function createQueryCachePersistence(
  queryClient: QueryClient,
  /** `null`: nothing is saved or restored (no storage available). */
  storage: CacheStorage | null = browserStorage() ?? null,
): QueryCachePersistence {
  // Only writes for the currently active user get through. Saving is throttled, so a write
  // scheduled before a sign-out (or a switch to another user) can fire afterwards: it carries the
  // old buster, is turned into SKIP_WRITE and dropped, so a cleared cache is never re-created.
  let activeBuster: string | null = null;
  let unsubscribe: (() => void) | null = null;
  // Bumped by every start() and stop(): a restore that finishes after a newer start/stop (e.g.
  // React StrictMode's start → stop → start for the same user) must not subscribe as well.
  let generation = 0;
  // True while the cache has changes that are not in storage yet: set by every change (each one
  // asks the persister to save), cleared by every write. A flush with nothing new does nothing,
  // since a hidden page (every app switch on a phone) would otherwise re-save the whole cache.
  let dirty = false;

  const serialize = (client: PersistedClient) =>
    client.buster === activeBuster ? JSON.stringify(withPersistData(client)) : SKIP_WRITE;

  const syncPersister = createSyncStoragePersister({
    storage: storage && {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => {
        if (value === SKIP_WRITE) return;
        storage.setItem(key, value);
        dirty = false;
      },
      removeItem: (key) => storage.removeItem(key),
    },
    key: QUERY_CACHE_STORAGE_KEY,
    throttleTime: QUERY_CACHE_THROTTLE_MS,
    serialize,
    // Storage full: drop the oldest queries until it fits.
    retry: removeOldestQuery,
  });
  const persister: typeof syncPersister = {
    ...syncPersister,
    persistClient: (client) => {
      dirty = true;
      return syncPersister.persistClient(client);
    },
  };

  /**
   * Saves the cache right now, bypassing the throttle (CACHE-1): a reload or tab close within
   * QUERY_CACHE_THROTTLE_MS of a change would otherwise lose that change, and the reloaded page
   * would show the old data. Same content and storage-full handling as the throttled save.
   */
  function saveNow(buster: string) {
    if (!storage || !dirty || buster !== activeBuster) return;
    try {
      let client: PersistedClient | undefined = {
        buster,
        timestamp: Date.now(),
        clientState: dehydrate(queryClient, DEHYDRATE_OPTIONS),
      };
      let errorCount = 0;
      while (client) {
        try {
          const value = serialize(client);
          if (value === SKIP_WRITE) return;
          storage.setItem(QUERY_CACHE_STORAGE_KEY, value);
          dirty = false;
          return;
        } catch (error) {
          errorCount += 1;
          client = removeOldestQuery({
            persistedClient: client,
            error: error instanceof Error ? error : new Error(String(error)),
            errorCount,
          });
        }
      }
    } catch {
      // Not savable right now: the throttled save that is still pending tries again.
    }
  }

  /** Flushes on `pagehide` and when the page is hidden (the last reliable moments to write). */
  function subscribeFlush(buster: string): () => void {
    if (!storage || typeof window === 'undefined') return () => {};
    const onPageHide = () => saveNow(buster);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') saveNow(buster);
    };
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }

  function stop() {
    generation += 1;
    activeBuster = null;
    unsubscribe?.();
    unsubscribe = null;
  }

  return {
    async start(userId) {
      stop();
      const run = generation;
      const buster = queryCacheBuster(userId);
      activeBuster = buster;
      dirty = false;
      try {
        await persistQueryClientRestore({
          queryClient,
          persister,
          buster,
          maxAge: QUERY_CACHE_MAX_AGE_MS,
        });
      } catch {
        // Unreadable cache: the persister already deleted it; the app simply loads from the server.
      }
      // Stopped, signed out, switched user or started again while restoring.
      if (run !== generation) return;
      unsubscribe?.();
      const unsubscribeSave = persistQueryClientSubscribe({
        queryClient,
        persister,
        buster,
        dehydrateOptions: DEHYDRATE_OPTIONS,
      });
      const unsubscribeFlush = subscribeFlush(buster);
      unsubscribe = () => {
        unsubscribeSave();
        unsubscribeFlush();
      };
      // Restored queries count as fresh (staleTime), yet the saved copy may be older than the
      // server, e.g. a change saved on another device. Online, mark them stale once so what is
      // shown reloads as soon as it mounts (CACHE-1). Offline the saved copy is all there is:
      // leave it alone (no failing requests); a reconnect refetches anyway (refetchOnReconnect).
      // Mutations are never saved, so there are no paused ones to resume here.
      if (onlineManager.isOnline()) void queryClient.invalidateQueries();
    },
    stop,
    clear() {
      stop();
      try {
        storage?.removeItem(QUERY_CACHE_STORAGE_KEY);
      } catch {
        // Storage unavailable: nothing was saved there either.
      }
    },
  };
}
