// Test-only fixtures and render helpers for the lists feature. Never hot-reloaded.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ToastProvider } from '@/components/ui';
import type { Trip, TripList, TripListItem, TripListWithItems } from '@/domain';
import { listKeys } from './hooks';

export const trip: Trip = {
  id: 'trip-1',
  name: 'רומא',
  window: { startDate: '2026-05-01', startMinute: 600, endDate: '2026-05-03', endMinute: 1080 },
  colorCursor: 0,
};

export function makeList(overrides: Partial<TripList> = {}): TripList {
  return {
    id: 'list-1',
    tripId: 'trip-1',
    title: 'ציוד',
    kind: 'packing',
    color: '#FFD6E0',
    checkable: true,
    position: 1,
    ...overrides,
  };
}

export function makeItem(overrides: Partial<TripListItem> = {}): TripListItem {
  return {
    id: 'item-1',
    listId: 'list-1',
    text: 'דרכון',
    checked: false,
    position: 1,
    ...overrides,
  };
}

/** A packing list "ציוד": דרכון (checked, position 1), מטען, נעליים. */
export function packingList(): TripListWithItems {
  return {
    list: makeList(),
    items: [
      makeItem({ id: 'i1', text: 'דרכון', checked: true, position: 1 }),
      makeItem({ id: 'i2', text: 'מטען', position: 2 }),
      makeItem({ id: 'i3', text: 'נעליים', position: 3 }),
    ],
  };
}

export function notesList(): TripListWithItems {
  return {
    list: makeList({
      id: 'list-2',
      title: 'לזכור',
      kind: 'notes',
      color: '#CDE5FF',
      checkable: false,
      position: 2,
    }),
    items: [makeItem({ id: 'n1', listId: 'list-2', text: 'מוזיאונים סגורים ביום שני' })],
  };
}

export function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
}

/** Renders `ui` with the trip's lists in the query cache (and toasts). */
export function renderWithLists(ui: ReactNode, lists: TripListWithItems[] | undefined) {
  const queryClient = createTestQueryClient();
  if (lists) queryClient.setQueryData(listKeys.byTrip(trip.id), lists);
  const result = render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}
