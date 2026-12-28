// LIST-9: drag to reorder on the lists page (items inside a list, and list cards).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AppError } from '@/data';
import type { TripListWithItems } from '@/domain';
import { ITEM_ROW_ATTR } from './ListItemRow';
import { ListsPage } from './ListsPage';
import { makeItem, notesList, packingList, renderWithLists, trip } from './testData';
import { SORT_ID_ATTR } from './useSortable';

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
const tripsRepo = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock('@/data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/data')>();
  return { ...actual, listsRepo: repo, tripsRepo };
});

const ROW_TOP = 300;
const ROW_HEIGHT = 44;

beforeEach(() => {
  for (const fn of Object.values(repo)) fn.mockReset();
  tripsRepo.list.mockReset().mockResolvedValue([]);
  for (const fn of [repo.reorderItems, repo.reorderLists]) {
    fn.mockReturnValue(new Promise(() => {}));
  }
  // Item rows are stacked 44 px high from y = 300; cards sit in a two-column RTL grid
  // (first card on the right). Both are measured by their place among their siblings.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const el = this as HTMLElement;
    if (el.hasAttribute(SORT_ID_ATTR) && el.parentElement) {
      const index = Array.from(el.parentElement.children).indexOf(el);
      if (el.hasAttribute(ITEM_ROW_ATTR)) {
        return DOMRect.fromRect({ x: 0, y: ROW_TOP + index * ROW_HEIGHT, width: 300, height: 44 });
      }
      return DOMRect.fromRect({
        x: index % 2 === 0 ? 316 : 0,
        y: 100 + Math.floor(index / 2) * 216,
        width: 300,
        height: 200,
      });
    }
    return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage(lists: TripListWithItems[] = [packingList(), notesList()]) {
  const result = renderWithLists(<ListsPage trip={trip} />, lists);
  repo.listByTrip.mockImplementation(async () =>
    result.queryClient.getQueryData(['lists', 'trip', trip.id]),
  );
  return result;
}

function handle(name: string) {
  return screen.getByRole('button', { name: `גרירה לשינוי הסדר: ${name}` });
}

/** Mouse drag from `from` to `to` (client coordinates), starting on a handle. */
function drag(target: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }) {
  fireEvent.pointerDown(target, {
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    clientX: from.x,
    clientY: from.y,
  });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: from.x, clientY: from.y + 10 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: to.x, clientY: to.y });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: to.x, clientY: to.y });
}

/** Just below the middle of the item row at display index `index` (past its midpoint). */
function rowAt(index: number) {
  return { x: 20, y: ROW_TOP + index * ROW_HEIGHT + ROW_HEIGHT / 2 + 6 };
}

function itemTexts() {
  return within(screen.getByRole('article', { name: 'ציוד' }))
    .getAllByRole('checkbox')
    .map((b) => b.closest('label')?.textContent);
}

/** A reorder would reach the repo after the optimistic step: let it run first. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

describe('drag handles', () => {
  it('every saved item and every list card has a labelled ⋮⋮ handle button', () => {
    renderPage();
    for (const name of ['מטען', 'נעליים', 'דרכון', 'מוזיאונים סגורים ביום שני', 'ציוד', 'לזכור']) {
      expect(handle(name)).toBeEnabled();
    }
    // The card's handle is in its header, before the title.
    const header = screen.getByRole('article', { name: 'ציוד' }).querySelector('header')!;
    expect(within(header).getByRole('button', { name: 'גרירה לשינוי הסדר: ציוד' })).toBe(
      header.querySelector('button'),
    );
  });

  it('an item still being saved has no handle', () => {
    const entry = packingList();
    entry.items.push(makeItem({ id: 'pending-1', text: 'כובע', position: 4 }));
    renderPage([entry]);
    expect(screen.getByText('כובע')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'גרירה לשינוי הסדר: כובע' }),
    ).not.toBeInTheDocument();
  });

  it('handles are disabled offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderPage();
    expect(handle('מטען')).toBeDisabled();
    expect(handle('ציוד')).toBeDisabled();
    expect(handle('ציוד')).toHaveAttribute('title');
  });
});

describe('dragging an item', () => {
  // Display order of "ציוד": מטען, נעליים (unchecked), then דרכון (checked, position 1).
  it('drops an item on a new place with one reorder call and announces it', async () => {
    renderPage();
    expect(itemTexts()).toEqual(['מטען', 'נעליים', 'דרכון']);
    drag(handle('מטען'), rowAt(0), rowAt(1));
    // Position order: the checked דרכון keeps its slot (1), מטען and נעליים swap.
    await waitFor(() =>
      expect(repo.reorderItems).toHaveBeenCalledWith('list-1', ['i1', 'i3', 'i2']),
    );
    expect(repo.reorderItems).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(itemTexts()).toEqual(['נעליים', 'מטען', 'דרכון']));
    expect(await screen.findByText('הועבר למקום 2 מתוך 3')).toBeInTheDocument();
    // The row moved in the DOM: focus stays on its handle.
    await waitFor(() => expect(handle('מטען')).toHaveFocus());
  });

  it('announces the same result again on a second identical drop', async () => {
    renderPage();
    drag(handle('מטען'), rowAt(0), rowAt(1));
    expect(await screen.findByText('הועבר למקום 2 מתוך 3')).toBeInTheDocument();
    await waitFor(() => expect(itemTexts()).toEqual(['נעליים', 'מטען', 'דרכון']));
    // Drag נעליים (now first) below מטען: also place 2 of 3. The region is cleared, then refilled.
    drag(handle('נעליים'), rowAt(0), rowAt(1));
    await waitFor(() => expect(screen.queryByText('הועבר למקום 2 מתוך 3')).not.toBeInTheDocument());
    expect(await screen.findByText('הועבר למקום 2 מתוך 3')).toBeInTheDocument();
  });

  it('Alt+Arrow on a focused handle moves the item and keeps focus on the handle', async () => {
    renderPage();
    const grip = handle('מטען');
    grip.focus();
    fireEvent.keyDown(grip, { key: 'ArrowDown', altKey: true });
    await waitFor(() =>
      expect(repo.reorderItems).toHaveBeenCalledWith('list-1', ['i1', 'i3', 'i2']),
    );
    await waitFor(() => expect(itemTexts()).toEqual(['נעליים', 'מטען', 'דרכון']));
    await waitFor(() => expect(handle('מטען')).toHaveFocus());
  });

  it('keeps an unchecked item above the checked ones', async () => {
    renderPage();
    // נעליים is the last unchecked item: dragging it into the checked group changes nothing.
    drag(handle('נעליים'), rowAt(1), rowAt(2));
    await settle();
    expect(repo.reorderItems).not.toHaveBeenCalled();
    expect(itemTexts()).toEqual(['מטען', 'נעליים', 'דרכון']);
  });

  it('makes no call when dropped in its own place', async () => {
    renderPage();
    drag(handle('מטען'), rowAt(0), rowAt(0));
    await settle();
    expect(repo.reorderItems).not.toHaveBeenCalled();
  });

  it('Escape puts the item back without a call', async () => {
    renderPage();
    const start = rowAt(0);
    fireEvent.pointerDown(handle('מטען'), {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      clientX: start.x,
      clientY: start.y,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: start.x, clientY: rowAt(1).y });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: start.x, clientY: rowAt(1).y });
    await settle();
    expect(repo.reorderItems).not.toHaveBeenCalled();
  });

  it('snaps back and shows the error toast when saving fails', async () => {
    repo.reorderItems.mockRejectedValue(new AppError('network', { retryable: false }));
    renderPage();
    drag(handle('מטען'), rowAt(0), rowAt(1));
    await waitFor(() => expect(repo.reorderItems).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(itemTexts()).toEqual(['מטען', 'נעליים', 'דרכון']));
    expect(await screen.findByText(/אין חיבור לשרת/)).toBeInTheDocument();
  });
});

describe('dragging a list card', () => {
  it('drops a card on another slot of the page (RTL grid)', async () => {
    renderPage();
    // לזכור is the second card (left); drag it to the first slot (right).
    drag(handle('לזכור'), { x: 100, y: 200 }, { x: 450, y: 200 });
    await waitFor(() =>
      expect(repo.reorderLists).toHaveBeenCalledWith('trip-1', ['list-2', 'list-1']),
    );
    await waitFor(() =>
      expect(screen.getAllByRole('article').map((a) => a.querySelector('h3')?.textContent)).toEqual(
        ['לזכור', 'ציוד'],
      ),
    );
    expect(await screen.findByText('הועבר למקום 1 מתוך 2')).toBeInTheDocument();
  });

  it('a card dropped where it was makes no call', async () => {
    renderPage();
    drag(handle('ציוד'), { x: 450, y: 200 }, { x: 440, y: 180 });
    await settle();
    expect(repo.reorderLists).not.toHaveBeenCalled();
  });
});
