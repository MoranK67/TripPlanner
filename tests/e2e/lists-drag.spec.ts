// LIST-9: drag to reorder on the lists page, with the mouse (desktop) and touch (phone).
// Spec: docs/specs/trip-lists.md, "LIST-9: Drag to reorder".
//
// Drags are driven with raw input, never `dragTo`: the page.mouse on desktop and CDP touch events
// on the phone project (real touch pointers, `pointerType: 'touch'`), so the app's own pointer
// engine (src/features/lists/useSortable.ts) runs as it does for a user. A drag starts after 4 px
// of movement from the handle; the release position decides the drop.

import type { BrowserContext, CDPSession, Locator, Page, Route } from '@playwright/test';
import { FAKE_SUPABASE_URL, rest, type FakeSupabase } from './fake-backend/server';
import type { TripRow } from './fake-backend/db';
import { expect, test, toast } from './support/fixtures';
import { t } from './support/i18n';
import { isPhone } from './support/pages';
import { TRIPS } from '../fixtures/testData';

const REORDER_ITEMS = rest('POST', 'rpc/reorder_trip_list_items');
const REORDER_LISTS = rest('POST', 'rpc/reorder_trip_lists');

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function openLists(page: Page, trip: TripRow): Promise<void> {
  await page.goto(`/trips/${trip.id}/lists`);
  await expect(
    page.getByRole('heading', { level: 2, name: new RegExp(`^${t('lists.title')}`) }),
  ).toBeVisible();
}

function card(page: Page, title: string): Locator {
  return page.getByRole('article', { name: title, exact: true });
}

function cardTitles(page: Page): Locator {
  return page.getByRole('article').getByRole('heading', { level: 3 });
}

/** The "⋮⋮" handle of an item or a list card. */
function handle(scope: Locator | Page, name: string): Locator {
  return scope.getByRole('button', { name: t('lists.drag.handle', { name }), exact: true });
}

/** The card's own handle (in its header), not an item's. */
function cardHandle(page: Page, title: string): Locator {
  return handle(card(page, title).locator('header'), title);
}

const ITEM_MENU_PREFIX = t('lists.items.menu', { text: '' });

function itemTexts(list: Locator): Promise<string[]> {
  return list
    .getByRole('button', { name: new RegExp(`^${escapeRegExp(ITEM_MENU_PREFIX)}`) })
    .evaluateAll(
      (buttons, prefix) =>
        buttons.map((b) => (b.getAttribute('aria-label') ?? '').slice(prefix.length)),
      ITEM_MENU_PREFIX,
    );
}

async function expectItems(list: Locator, texts: string[]): Promise<void> {
  await expect.poll(() => itemTexts(list)).toEqual(texts);
}

/** The row (`li`) of an item, found through its handle. */
function row(list: Locator, text: string): Locator {
  // `has` is resolved inside each row, so the inner locator starts from the page.
  return list.locator('li').filter({ has: handle(list.page(), text) });
}

function lifted(page: Page): Locator {
  return page.locator('[data-sorting="lifted"]');
}

function sorting(page: Page): Locator {
  return page.locator('[data-sorting]');
}

// --- input: mouse on desktop, CDP touch on the phone -------------------------------------------

interface Point {
  x: number;
  y: number;
}

interface Pointer {
  down(p: Point): Promise<void>;
  move(p: Point, steps?: number): Promise<void>;
  up(): Promise<void>;
}

function mousePointer(page: Page): Pointer {
  return {
    down: async (p) => {
      await page.mouse.move(p.x, p.y);
      await page.mouse.down();
    },
    move: (p, steps = 8) => page.mouse.move(p.x, p.y, { steps }),
    up: () => page.mouse.up(),
  };
}

/** Real touches (Input.dispatchTouchEvent): Chrome turns them into `pointerType: 'touch'`. */
function touchPointer(cdp: CDPSession): Pointer {
  let last: Point = { x: 0, y: 0 };
  return {
    down: async (p) => {
      last = p;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
    },
    move: async (p, steps = 8) => {
      const from = last;
      for (let i = 1; i <= steps; i += 1) {
        const point = {
          x: from.x + ((p.x - from.x) * i) / steps,
          y: from.y + ((p.y - from.y) * i) / steps,
        };
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
      }
      last = p;
    },
    up: async () => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    },
  };
}

async function pointerFor(page: Page): Promise<Pointer> {
  if (!isPhone(page)) return mousePointer(page);
  return touchPointer(await page.context().newCDPSession(page));
}

async function center(target: Locator): Promise<Point> {
  const box = await target.boundingBox();
  expect(box, 'target has a box').not.toBeNull();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

/** A point inside `target` at `fy` of its height (0 = top, 1 = bottom), horizontally centred. */
async function pointIn(target: Locator, fy: number): Promise<Point> {
  const box = await target.boundingBox();
  expect(box, 'target has a box').not.toBeNull();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height * fy };
}

/**
 * Presses `from` (a handle), moves past the 4 px threshold, checks the element is lifted, moves to
 * `to`, then runs `beforeRelease` (if any) and releases.
 */
async function drag(
  page: Page,
  from: Locator,
  to: Point,
  beforeRelease?: (pointer: Pointer) => Promise<void>,
): Promise<void> {
  const pointer = await pointerFor(page);
  const start = await center(from);
  await pointer.down(start);
  await pointer.move({ x: start.x, y: start.y + (to.y >= start.y ? 10 : -10) }, 3);
  await expect(lifted(page)).toHaveCount(1);
  await pointer.move(to);
  await beforeRelease?.(pointer);
  await pointer.up();
}

/** The persisted item order of a list (fake backend). */
function storedItems(backend: FakeSupabase, trip: TripRow, title: string): string[] {
  return (
    backend.db.tripLists
      .listsOfTrip(trip.id)
      .find((l) => l.title === title)
      ?.items.map((i) => i.text) ?? []
  );
}

/** localStorage key of the persisted query cache (src/app/queryPersistence.ts). */
const CACHE_KEY = 'trip-planner.query-cache';

interface CachedOrder {
  lists: string[];
  items: Record<string, string[]>;
}

/**
 * The page order saved in the persisted query cache for a trip (lists, and each list's items, by
 * `position`). The cache is saved at most once a second (QUERY_CACHE_THROTTLE_MS) and a reload
 * shows it as fresh, so a reload test waits for it first (see the bug note in the LIST-9 report).
 */
function cachedOrder(page: Page, tripId: string): Promise<CachedOrder | null> {
  return page.evaluate(
    ({ key, tripId }) => {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const saved = JSON.parse(raw) as {
        clientState: { queries: { queryKey: unknown[]; state: { data?: unknown } }[] };
      };
      const query = saved.clientState.queries.find(
        (q) => q.queryKey[0] === 'lists' && q.queryKey[1] === 'trip' && q.queryKey[2] === tripId,
      );
      type Entry = {
        list: { title: string; position: number };
        items: { text: string; position: number }[];
      };
      const data = query?.state.data as Entry[] | undefined;
      if (!data) return null;
      const byPosition = (a: { position: number }, b: { position: number }) =>
        a.position - b.position;
      const sorted = [...data].sort((a, b) => byPosition(a.list, b.list));
      return {
        lists: sorted.map((e) => e.list.title),
        items: Object.fromEntries(
          sorted.map((e) => [e.list.title, [...e.items].sort(byPosition).map((i) => i.text)]),
        ),
      };
    },
    { key: CACHE_KEY, tripId },
  );
}

test.beforeEach(async ({ signIn }) => {
  await signIn();
});

// --- items -------------------------------------------------------------------------------------

test('drag an item to a new place: one reorder call, announced, kept after a reload', async ({
  page,
  backend,
  user,
}) => {
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  backend.db.tripLists.seedList(trip, {
    title: 'משימות',
    kind: 'todo',
    items: ['א', 'ב', 'ג', 'ד'],
  });
  await openLists(page, trip);
  const list = card(page, 'משימות');
  await expectItems(list, ['א', 'ב', 'ג', 'ד']);

  // The input really is a touch pointer on the phone project (CDP touch), a mouse on desktop.
  await page.evaluate(() => {
    window.addEventListener('pointerdown', (e) => (window.__e2ePointerType = e.pointerType), true);
  });
  // "א" down to just below the middle of "ג": it lands after "ג".
  await drag(page, handle(list, 'א'), await pointIn(row(list, 'ג'), 0.75));
  expect(await page.evaluate(() => window.__e2ePointerType)).toBe(
    isPhone(page) ? 'touch' : 'mouse',
  );
  await expectItems(list, ['ב', 'ג', 'א', 'ד']);
  await expect(sorting(page)).toHaveCount(0);
  await expect(toast(page, t('lists.drag.moved', { position: 3, total: 4 }))).toHaveCount(1);
  await expect.poll(() => storedItems(backend, trip, 'משימות')).toEqual(['ב', 'ג', 'א', 'ד']);
  expect(backend.requestsTo(REORDER_ITEMS)).toHaveLength(1);
  // Focus goes back to the dragged item's handle.
  await expect(handle(list, 'א')).toBeFocused();

  // "ד" up to just above the middle of "ב": it becomes first.
  await drag(page, handle(list, 'ד'), await pointIn(row(list, 'ב'), 0.25));
  await expectItems(list, ['ד', 'ב', 'ג', 'א']);
  await expect.poll(() => storedItems(backend, trip, 'משימות')).toEqual(['ד', 'ב', 'ג', 'א']);
  expect(backend.requestsTo(REORDER_ITEMS)).toHaveLength(2);

  await expect
    .poll(async () => (await cachedOrder(page, trip.id))?.items['משימות'])
    .toEqual(['ד', 'ב', 'ג', 'א']);
  await page.reload();
  await expectItems(card(page, 'משימות'), ['ד', 'ב', 'ג', 'א']);
});

test('checkable list: an item is dropped only inside its own group (unchecked / checked)', async ({
  page,
  backend,
  user,
}) => {
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  backend.db.tripLists.seedList(trip, {
    title: 'ציוד',
    kind: 'packing',
    items: ['1', '2', { text: '3', checked: true }, { text: '4', checked: true }],
  });
  await openLists(page, trip);
  const list = card(page, 'ציוד');
  await expectItems(list, ['1', '2', '3', '4']);

  // Unchecked "1" released below the last checked item: clamped to the end of the unchecked ones.
  await drag(page, handle(list, '1'), await pointIn(row(list, '4'), 0.9));
  await expectItems(list, ['2', '1', '3', '4']);
  await expect.poll(() => storedItems(backend, trip, 'ציוד')).toEqual(['2', '1', '3', '4']);
  await expect(list.getByRole('checkbox', { name: '1', exact: true })).not.toBeChecked();

  // Checked "4" released above the first unchecked item: clamped to the start of the checked ones.
  await drag(page, handle(list, '4'), await pointIn(row(list, '2'), 0.1));
  await expectItems(list, ['2', '1', '4', '3']);
  await expect.poll(() => storedItems(backend, trip, 'ציוד')).toEqual(['2', '1', '4', '3']);
  await expect(list.getByRole('checkbox', { name: '4', exact: true })).toBeChecked();

  // An unchecked item held over the checked group and released there, when it is already the last
  // unchecked one: no change, so no call.
  const calls = backend.requestsTo(REORDER_ITEMS).length;
  await drag(page, handle(list, '1'), await pointIn(row(list, '3'), 0.9));
  await expect(sorting(page)).toHaveCount(0);
  await expectItems(list, ['2', '1', '4', '3']);
  expect(backend.requestsTo(REORDER_ITEMS)).toHaveLength(calls);
});

// --- list cards --------------------------------------------------------------------------------

test('drag a list card to a new place: one reorder call, kept after a reload', async ({
  page,
  backend,
  user,
}) => {
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  const store = backend.db.tripLists;
  store.seedList(trip, { title: 'א', kind: 'todo', items: ['1'] });
  store.seedList(trip, { title: 'ב', kind: 'packing', items: ['2'] });
  store.seedList(trip, { title: 'ג', kind: 'notes', items: ['3'] });
  await openLists(page, trip);
  await expect(cardTitles(page)).toHaveText(['א', 'ב', 'ג']);

  if (isPhone(page)) {
    // One column: "ג" up onto the first card.
    await drag(page, cardHandle(page, 'ג'), await pointIn(card(page, 'א'), 0.6));
    await expect(cardTitles(page)).toHaveText(['ג', 'א', 'ב']);
  } else {
    // Columns (RTL reading order): "א" onto the third card's slot.
    await drag(page, cardHandle(page, 'א'), await center(card(page, 'ג')));
    await expect(cardTitles(page)).toHaveText(['ב', 'ג', 'א']);
  }
  const expected = isPhone(page) ? ['ג', 'א', 'ב'] : ['ב', 'ג', 'א'];
  await expect(sorting(page)).toHaveCount(0);
  await expect.poll(() => store.listsOfTrip(trip.id).map((l) => l.title)).toEqual(expected);
  expect(backend.requestsTo(REORDER_LISTS)).toHaveLength(1);
  expect(backend.requestsTo(REORDER_ITEMS)).toHaveLength(0);
  await expect(
    toast(page, t('lists.drag.moved', { position: isPhone(page) ? 1 : 3, total: 3 })),
  ).toHaveCount(1);

  await expect.poll(async () => (await cachedOrder(page, trip.id))?.lists).toEqual(expected);
  await page.reload();
  await expect(cardTitles(page)).toHaveText(expected);
});

// --- cancel, no-op drop, rollback ----------------------------------------------------------------

test('Esc during a drag cancels it; a drop in the original place makes no call', async ({
  page,
  backend,
  user,
}) => {
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  const store = backend.db.tripLists;
  store.seedList(trip, { title: 'משימות', kind: 'todo', items: ['א', 'ב', 'ג'] });
  store.seedList(trip, { title: 'טיפים', kind: 'notes', items: ['מים'] });
  await openLists(page, trip);
  const list = card(page, 'משימות');
  await expectItems(list, ['א', 'ב', 'ג']);

  // Item: held over the last row, the others make room; Esc puts everything back.
  await drag(page, handle(list, 'א'), await pointIn(row(list, 'ג'), 0.75), async () => {
    await expect(lifted(page)).toHaveCount(1);
    await expect(row(list, 'ג')).toHaveAttribute('data-sorting', 'shift');
    await page.keyboard.press('Escape');
    await expect(sorting(page)).toHaveCount(0);
  });
  await expectItems(list, ['א', 'ב', 'ג']);
  // Esc did not leak to anything else (no dialog closed / opened, the card is still there).
  await expect(list).toBeVisible();

  // Card: same.
  await drag(page, cardHandle(page, 'משימות'), await center(card(page, 'טיפים')), async () => {
    await page.keyboard.press('Escape');
    await expect(sorting(page)).toHaveCount(0);
  });
  await expect(cardTitles(page)).toHaveText(['משימות', 'טיפים']);

  // Moved away and brought back before release: no call.
  const pointer = await pointerFor(page);
  const start = await center(handle(list, 'ב'));
  await pointer.down(start);
  await pointer.move({ x: start.x, y: start.y + 10 }, 3);
  await expect(lifted(page)).toHaveCount(1);
  await pointer.move(await pointIn(row(list, 'ג'), 0.75));
  await pointer.move(start);
  await pointer.up();
  await expect(sorting(page)).toHaveCount(0);
  await expectItems(list, ['א', 'ב', 'ג']);

  // A press without movement is not a drag.
  await pointer.down(start);
  await pointer.up();
  await expect(sorting(page)).toHaveCount(0);

  expect(backend.requestsTo(REORDER_ITEMS)).toHaveLength(0);
  expect(backend.requestsTo(REORDER_LISTS)).toHaveLength(0);
  expect(storedItems(backend, trip, 'משימות')).toEqual(['א', 'ב', 'ג']);
});

test('a failed reorder snaps back and shows the error toast', async ({ page, backend, user }) => {
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  backend.db.tripLists.seedList(trip, { title: 'משימות', kind: 'todo', items: ['א', 'ב', 'ג'] });
  await openLists(page, trip);
  const list = card(page, 'משימות');
  await expectItems(list, ['א', 'ב', 'ג']);

  backend.fail(REORDER_ITEMS, { kind: 'network' }, 1);
  await drag(page, handle(list, 'א'), await pointIn(row(list, 'ג'), 0.75));
  await expect(toast(page, t('errors.kinds.network'))).toBeVisible();
  await expectItems(list, ['א', 'ב', 'ג']);
  await expect(sorting(page)).toHaveCount(0);
  expect(storedItems(backend, trip, 'משימות')).toEqual(['א', 'ב', 'ג']);
});

// --- offline -----------------------------------------------------------------------------------

const API = `${FAKE_SUPABASE_URL}/**`;
const abortApi = (route: Route) => route.abort('internetdisconnected');

declare global {
  interface Window {
    __e2eOnline?: boolean;
    __e2ePointerType?: string;
  }
}

/** As offline.spec.ts: the API is unreachable and every load reports `navigator.onLine` false. */
async function goOffline(context: BrowserContext): Promise<void> {
  await context.route(API, abortApi);
  await context.addInitScript(() => {
    window.__e2eOnline = false;
    Object.defineProperty(Navigator.prototype, 'onLine', {
      configurable: true,
      get: () => window.__e2eOnline !== false,
    });
  });
}

test('offline: every drag handle is disabled and a drag does nothing', async ({
  page,
  context,
  backend,
  user,
}) => {
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  backend.db.tripLists.seedList(trip, {
    title: 'ציוד',
    kind: 'packing',
    items: ['מטען', 'כובע', { text: 'דרכון', checked: true }],
  });
  await openLists(page, trip);
  await expect(card(page, 'ציוד')).toBeVisible();
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), CACHE_KEY))
    .toContain('דרכון');

  await goOffline(context);
  const requestsBefore = backend.requests.length;
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: t('app.offline') })).toBeVisible();
  const list = card(page, 'ציוד');
  await expectItems(list, ['מטען', 'כובע', 'דרכון']);
  for (const name of ['מטען', 'כובע', 'דרכון']) await expect(handle(list, name)).toBeDisabled();
  await expect(cardHandle(page, 'ציוד')).toBeDisabled();

  // Raw input on a disabled handle starts nothing.
  const pointer = await pointerFor(page);
  const start = await center(handle(list, 'מטען'));
  await pointer.down(start);
  await pointer.move(await pointIn(row(list, 'כובע'), 0.9));
  await expect(sorting(page)).toHaveCount(0);
  await pointer.up();
  await expectItems(list, ['מטען', 'כובע', 'דרכון']);
  expect(backend.requests.slice(requestsBefore)).toEqual([]);
});

// --- narrow phone layout -------------------------------------------------------------------------

/** Elements inside `scope` that stick out of the window horizontally (sr-only 1 px boxes skipped). */
function horizontalOverflow(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const out: string[] = [];
    const width = document.documentElement.clientWidth;
    for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 && r.height <= 1) continue;
      if (r.left < -0.5 || r.right > width + 0.5) {
        const label = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30) ?? '';
        out.push(
          `${el.tagName.toLowerCase()} "${label}" ${Math.round(r.left)}..${Math.round(r.right)} of ${width}`,
        );
      }
    }
    return out;
  });
}

/** Children of `el` that are wider than it (clipped or spilling out sideways). */
function spills(el: Locator): Promise<string[]> {
  return el.evaluate((root) => {
    const box = root.getBoundingClientRect();
    const out: string[] = [];
    for (const child of Array.from(root.querySelectorAll('*'))) {
      const r = child.getBoundingClientRect();
      if (r.width <= 1 && r.height <= 1) continue;
      if (r.left < box.left - 0.5 || r.right > box.right + 0.5) {
        out.push(
          `${child.tagName.toLowerCase()} ${Math.round(r.left)}..${Math.round(r.right)} in ${Math.round(box.left)}..${Math.round(box.right)}`,
        );
      }
    }
    if (root.scrollWidth > root.clientWidth + 1)
      out.push(`scrollWidth ${root.scrollWidth} > ${root.clientWidth}`);
    return out;
  });
}

async function expectFullyVisible(page: Page, target: Locator, what: string): Promise<void> {
  const box = await target.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box, `${what} has a box`).not.toBeNull();
  expect(box!.x, `${what} left`).toBeGreaterThanOrEqual(-0.5);
  expect(box!.x + box!.width, `${what} right`).toBeLessThanOrEqual(viewport.width + 0.5);
  const onTop = await target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && el.contains(hit);
  });
  expect(onTop, `${what} is not covered`).toBe(true);
}

test.describe('360 px wide', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('card header (handle, title, progress, menu) and item rows fit the width', async ({
    page,
    backend,
    user,
  }) => {
    test.slow();
    const trip = backend.db.seedTrip(user, TRIPS.rome);
    // 60 characters, the longest title allowed, with spaces.
    const title = 'ציוד לטיול המשפחתי הגדול ברומא ובפירנצה כולל ימי חוף ארוכים.';
    expect(title.length).toBe(60);
    const items: (string | { text: string; checked: boolean })[] = Array.from(
      { length: 12 },
      (_, i) =>
        i < 7
          ? { text: `פריט מסומן מספר ${i + 1}`, checked: true }
          : `פריט ${i + 1} עם טקסט ארוך שממשיך ושובר שורה כדי לבדוק שהשורה לא חורגת מהמסך`,
    );
    backend.db.tripLists.seedList(trip, { title, kind: 'packing', items });
    backend.db.tripLists.seedList(trip, {
      title: 'קישורים',
      kind: 'notes',
      items: ['https://www.example.com/a/very/long/path/without/any/spaces/at/all/to-break-on'],
    });
    await openLists(page, trip);
    const list = card(page, title);
    await expect(
      list.getByText(t('lists.card.progress', { checked: 7, total: 12 }), { exact: true }),
    ).toBeVisible();

    // The page itself does not scroll sideways.
    const pageWidth = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      main: document.querySelector('main')?.scrollWidth ?? 0,
      mainClient: document.querySelector('main')?.clientWidth ?? 0,
      window: document.documentElement.clientWidth,
    }));
    expect(pageWidth.doc, 'document scroll width').toBeLessThanOrEqual(pageWidth.window);
    expect(pageWidth.main, '<main> scroll width').toBeLessThanOrEqual(pageWidth.mainClient);

    // Header: nothing sticks out of the window or the header band.
    const header = list.locator('header');
    expect(await horizontalOverflow(header), 'header elements outside the window').toEqual([]);
    expect(await spills(header), 'header elements outside the header').toEqual([]);
    await expectFullyVisible(page, cardHandle(page, title), 'card drag handle');
    await expectFullyVisible(
      page,
      list.getByRole('button', { name: t('lists.card.menu', { title }), exact: true }),
      'list menu button',
    );
    // The handle is a real touch target on a touch screen (44 px; 28x36 with a mouse).
    const handleBox = await cardHandle(page, title).boundingBox();
    if (isPhone(page) && (await page.evaluate(() => matchMedia('(pointer: coarse)').matches))) {
      expect(handleBox!.width).toBeGreaterThanOrEqual(44);
      expect(handleBox!.height).toBeGreaterThanOrEqual(44);
    }

    // Item rows (long wrapped text, checked and unchecked) and the long-URL note.
    for (const scope of [list, card(page, 'קישורים')]) {
      expect(await horizontalOverflow(scope), 'card elements outside the window').toEqual([]);
      const rows = scope.locator('li[data-sort-id]');
      const count = await rows.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        expect(await spills(rows.nth(i)), `row ${i + 1} contents`).toEqual([]);
      }
    }
    await expectFullyVisible(
      page,
      handle(list, 'פריט 8 עם טקסט ארוך שממשיך ושובר שורה כדי לבדוק שהשורה לא חורגת מהמסך'),
      'item drag handle',
    );
  });
});
