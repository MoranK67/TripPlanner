// Fidelity checks for the fake Supabase backend itself (DEC-028): where the specs rely on a
// server rule, the fake must behave like supabase/migrations and PostgREST, or the E2E suite
// would prove the app against the wrong contract.

import { test as plain, type Page } from '@playwright/test';
import { DbFailure, FakeDb, PALETTE, type ActivityRow, type PgError } from './fake-backend/db';
import type { TripListItemRow, TripListRow } from './fake-backend/lists';
import { FAKE_PUBLISHABLE_KEY, FAKE_SUPABASE_URL } from './fake-backend/server';
import { expect, test } from './support/fixtures';
import { TEST_PASSWORD, TEST_USER_EMAIL, TRIPS } from '../fixtures/testData';

plain.describe('update_activity (20261112140500_m1_update_activity.sql, DEC-022)', () => {
  function setup() {
    const db = new FakeDb();
    const user = db.addUser(TEST_USER_EMAIL, TEST_PASSWORD);
    // Rome: 10–13 Mar 2027, 10:00–20:00.
    const trip = db.seedTrip(user, TRIPS.rome, [
      { name: 'morning', scheduled_date: '2027-03-11', start_minute: 600, duration_minutes: 60 },
      { name: 'noon', scheduled_date: '2027-03-11', start_minute: 720, duration_minutes: 60 },
      { name: 'evening', scheduled_date: '2027-03-13', start_minute: 1080, duration_minutes: 60 },
    ]);
    const byName = (name: string) => db.activities.find((a) => a.name === name)!;
    const update = (a: ActivityRow, args: Record<string, unknown>) =>
      db.rpc(user.id, 'update_activity', { activity_id: a.id, ...args }) as {
        activity: ActivityRow;
        returned_to_bank: boolean;
      };
    return { db, trip, byName, update };
  }

  plain('a longer duration that still fits stays placed', () => {
    const { byName, update } = setup();
    const result = update(byName('morning'), { duration_minutes: 120 });
    expect(result.returned_to_bank).toBe(false);
    expect(result.activity).toMatchObject({ scheduled_date: '2027-03-11', start_minute: 600 });
  });

  plain('a duration that overlaps the next block returns it to the end of the bank', () => {
    const { byName, update } = setup();
    const result = update(byName('morning'), { duration_minutes: 180 });
    expect(result.returned_to_bank).toBe(true);
    expect(result.activity).toMatchObject({
      scheduled_date: null,
      start_minute: null,
      duration_minutes: 180,
      bank_position: 4,
    });
  });

  plain('a duration past the end of the trip returns it to the bank', () => {
    const { byName, update } = setup();
    expect(update(byName('evening'), { duration_minutes: 180 }).returned_to_bank).toBe(true);
  });

  plain('rename / recolour never moves a placed block, even one that no longer fits', () => {
    const { trip, byName, update } = setup();
    // The window shrank without the trigger running (e.g. legacy data): the block sticks out.
    trip.end_minute = 1110;
    const result = update(byName('evening'), { name: 'late dinner', color: '#CDE5FF' });
    expect(result.returned_to_bank).toBe(false);
    expect(result.activity).toMatchObject({
      name: 'late dinner',
      color: '#CDE5FF',
      scheduled_date: '2027-03-13',
      start_minute: 1080,
    });
    // Sending the unchanged duration is not a change either.
    expect(update(byName('late dinner'), { duration_minutes: 60 }).returned_to_bank).toBe(false);
  });
});

plain.describe(
  'import_activities with placement (20261126120000_feat3_import_placement.sql)',
  () => {
    plain('places in input order and banks the rest with the reason, never raising', () => {
      const db = new FakeDb();
      const user = db.addUser(TEST_USER_EMAIL, TEST_PASSWORD);
      // Rome: 10–13 Mar 2027, 10:00–20:00. "old" sits on 11 Mar 12:00–13:00.
      const trip = db.seedTrip(user, TRIPS.rome, [
        { name: 'old', scheduled_date: '2027-03-11', start_minute: 720, duration_minutes: 60 },
      ]);
      const old = db.activities[0]!;
      const item = (name: string, extra: Record<string, unknown> = {}) => ({
        name,
        duration_minutes: 60,
        ...extra,
      });
      const rows = db.rpc(user.id, 'import_activities', {
        trip_id: trip.id,
        items: [
          item('a', { scheduled_date: '2027-03-11', start_minute: 600 }),
          item('b', { scheduled_date: '2027-03-11' }),
          item('c', { scheduled_date: '2027-03-11', start_minute: 615 }),
          item('d', { scheduled_date: '2027-03-20', start_minute: 600 }),
          item('e', { scheduled_date: '2027-03-10', start_minute: 540 }),
          item('f', { scheduled_date: '2027-03-11', start_minute: 690 }),
          item('g', { scheduled_date: '2027-03-11', start_minute: 630 }),
          item('h', { scheduled_date: '2027-03-11', start_minute: 660 }),
          item('i'),
        ],
      }) as (ActivityRow & Record<string, unknown>)[];
      const outcome = (r: (typeof rows)[number]) => [
        r.name,
        r.item_index,
        r.placed,
        r.bank_reason,
        r.conflict_activity_id,
        r.conflict_item,
      ];
      expect(rows.map(outcome)).toEqual([
        ['a', 1, true, null, null, null],
        ['b', 2, false, 'placement_incomplete', null, null],
        ['c', 3, false, 'placement_invalid', null, null],
        ['d', 4, false, 'day_out_of_trip', null, null],
        ['e', 5, false, 'outside_trip_hours', null, null],
        ['f', 6, false, 'overlaps_existing', old.id, null],
        ['g', 7, false, 'overlaps_import_row', rows[0]!.id, 1],
        // Back to back with "a" and with "old": no overlap.
        ['h', 8, true, null, null, null],
        ['i', 9, false, null, null, null],
      ]);
      expect(rows[0]).toMatchObject({ scheduled_date: '2027-03-11', start_minute: 600 });
      expect(rows[1]).toMatchObject({ scheduled_date: null, start_minute: null });
    });
  },
);

test.describe('PostgREST auth', () => {
  /** Calls the fake PostgREST from the page (so the fixture's routes answer) with a bearer token. */
  async function getTrips(page: Page, token: string) {
    return page.evaluate(
      async ({ url, key, token }) => {
        const response = await fetch(`${url}/rest/v1/trips?select=*`, {
          headers: { apikey: key, Authorization: `Bearer ${token}` },
        });
        return { status: response.status, body: (await response.json()) as unknown };
      },
      { url: FAKE_SUPABASE_URL, key: FAKE_PUBLISHABLE_KEY, token },
    );
  }

  test('anonymous (publishable key) sees no rows; a live session sees its trips', async ({
    page,
    backend,
    user,
  }) => {
    backend.db.seedTrip(user, TRIPS.rome);
    await page.goto('/login');
    expect(await getTrips(page, FAKE_PUBLISHABLE_KEY)).toEqual({ status: 200, body: [] });
    const { access_token } = backend.issueSession(user);
    const live = await getTrips(page, access_token);
    expect(live.status).toBe(200);
    expect(live.body).toHaveLength(1);
  });

  test('a revoked (expired) session token gets 401 PGRST303; garbage gets 401 PGRST301', async ({
    page,
    backend,
    user,
  }) => {
    await page.goto('/login');
    const { access_token } = backend.issueSession(user);
    backend.revokeAllSessions();
    expect(await getTrips(page, access_token)).toEqual({
      status: 401,
      body: { code: 'PGRST303', message: 'JWT expired', details: null, hint: null },
    });
    const garbage = await getTrips(page, 'not-a-jwt');
    expect(garbage.status).toBe(401);
    expect(garbage.body).toMatchObject({ code: 'PGRST301' });
  });
});

// --- LIST-7: trip lists (20261130120000_list2_trip_lists.sql + 20261130130000_list2_followups.sql)

/** Runs `fn` and returns the PostgREST error it raised (fails the test if it did not raise). */
function failureOf(fn: () => unknown): PgError & { status: number } {
  try {
    fn();
  } catch (error) {
    if (error instanceof DbFailure) return { status: error.status, ...error.body };
    throw error;
  }
  throw new Error('expected a DB error');
}

function listsSetup() {
  const db = new FakeDb();
  const user = db.addUser(TEST_USER_EMAIL, TEST_PASSWORD);
  const other = db.addUser('someone-else@example.test', 'mock-only-password-2');
  const trip = db.seedTrip(user, TRIPS.rome);
  const trip2 = db.seedTrip(user, TRIPS.lisbon);
  const foreignTrip = db.seedTrip(other, TRIPS.athens);
  const store = db.tripLists;
  const rpc = (fn: string, args: Record<string, unknown>) => db.rpc(user.id, fn, args);
  return { db, user, other, trip, trip2, foreignTrip, store, rpc };
}

plain.describe('trip_lists / trip_list_items tables (LIST-2)', () => {
  plain(
    'insert defaults: palette colour by list count, checkable = kind <> notes, appended',
    () => {
      const { user, trip, store } = listsSetup();
      const a = store.insertList(user.id, { trip_id: trip.id, title: '  משימות  ', kind: 'todo' });
      const b = store.insertList(user.id, { trip_id: trip.id, title: 'הערות', kind: 'notes' });
      const c = store.insertList(user.id, {
        trip_id: trip.id,
        title: 'ציוד',
        kind: 'packing',
        color: '#CDE5FF',
        checkable: false,
      });
      expect([a, b, c].map((l) => [l.title, l.color, l.checkable, l.position])).toEqual([
        ['משימות', PALETTE[0], true, 1],
        ['הערות', PALETTE[1], false, 2],
        ['ציוד', '#CDE5FF', false, 3],
      ]);
      const i1 = store.insertItem(user.id, { list_id: a.id, text: ' passport ' });
      const i2 = store.insertItem(user.id, { list_id: a.id, text: 'tickets', checked: true });
      expect([i1, i2].map((i) => [i.text, i.checked, i.position])).toEqual([
        ['passport', false, 1],
        ['tickets', true, 2],
      ]);
    },
  );

  plain('trimming, control characters and lengths follow the check constraints (23514)', () => {
    const { user, trip, store } = listsSetup();
    const insert = (title: unknown, extra: Record<string, unknown> = {}) =>
      failureOf(() =>
        store.insertList(user.id, { trip_id: trip.id, title, kind: 'todo', ...extra }),
      );
    const titleCheck = {
      code: '23514',
      message:
        'new row for relation "trip_lists" violates check constraint "trip_lists_title_valid"',
    };
    expect(insert('   ')).toMatchObject(titleCheck);
    expect(insert('a\u0007b')).toMatchObject(titleCheck);
    expect(insert('a\nb')).toMatchObject(titleCheck);
    expect(insert('x'.repeat(61))).toMatchObject(titleCheck);
    expect(insert('ok', { kind: 'diary' })).toMatchObject({
      code: '23514',
      message: expect.stringContaining('trip_lists_kind_valid'),
    });
    expect(insert('ok', { color: 'red' })).toMatchObject({
      message: expect.stringContaining('trip_lists_color_format'),
    });
    expect(insert(null)).toMatchObject({ code: '23502' });
    // Edge whitespace (incl. a newline) is trimmed first; 60 code points (emoji) is fine.
    const trimmed = store.insertList(user.id, { trip_id: trip.id, title: '\n x \t', kind: 'todo' });
    expect(trimmed.title).toBe('x');
    const emoji = store.insertList(user.id, {
      trip_id: trip.id,
      title: '🧳'.repeat(60),
      kind: 'packing',
    });
    expect([...emoji.title]).toHaveLength(60);

    const item = (text: unknown) =>
      failureOf(() => store.insertItem(user.id, { list_id: trimmed.id, text }));
    expect(item(' \t ')).toMatchObject({
      code: '23514',
      message: expect.stringContaining('trip_list_items_text_valid'),
    });
    expect(item('a\nb')).toMatchObject({ code: '23514' });
    expect(item('y'.repeat(301))).toMatchObject({ code: '23514' });
    expect(item(null)).toMatchObject({ code: '23502' });
    const longest = store.insertItem(user.id, { list_id: trimmed.id, text: 'y'.repeat(300) });
    expect(longest.text).toHaveLength(300);
  });

  plain('limits: 30 lists per trip and 300 items per list → TP_LIMIT', () => {
    const { user, trip, store } = listsSetup();
    for (let n = 1; n <= 30; n += 1) {
      store.insertList(user.id, { trip_id: trip.id, title: `list ${n}`, kind: 'todo' });
    }
    // The 11th list wraps around the 10-colour palette.
    expect(store.lists[10]!.color).toBe(PALETTE[0]);
    expect(
      failureOf(() =>
        store.insertList(user.id, { trip_id: trip.id, title: 'one too many', kind: 'todo' }),
      ),
    ).toMatchObject({
      status: 400,
      code: 'P0001',
      message: 'TP_LIMIT',
      details: 'too_many_lists',
    });

    const list = store.lists[0]!;
    for (let n = 1; n <= 300; n += 1) store.insertItem(user.id, { list_id: list.id, text: `${n}` });
    expect(
      failureOf(() => store.insertItem(user.id, { list_id: list.id, text: 'too many' })),
    ).toMatchObject({ code: 'P0001', message: 'TP_LIMIT', details: 'too_many_list_items' });
  });

  plain("other users' trips and lists are invisible: TP_NOT_FOUND trip / list", () => {
    const { other, user, trip, foreignTrip, store } = listsSetup();
    expect(
      failureOf(() =>
        store.insertList(user.id, { trip_id: foreignTrip.id, title: 'x', kind: 'todo' }),
      ),
    ).toMatchObject({ code: 'P0001', message: 'TP_NOT_FOUND', details: 'trip' });
    const mine = store.seedList(trip, { title: 'mine', kind: 'todo', items: ['a'] });
    expect(
      failureOf(() => store.insertItem(other.id, { list_id: mine.id, text: 'sneaky' })),
    ).toMatchObject({ code: 'P0001', message: 'TP_NOT_FOUND', details: 'list' });
    expect(store.visibleLists(other.id)).toEqual([]);
    expect(store.visibleItems(other.id)).toEqual([]);
    // Updates and deletes by another user match no rows.
    expect(store.updateLists(other.id, () => true, { title: 'hacked' })).toEqual([]);
    expect(store.updateItems(other.id, () => true, { checked: true })).toEqual([]);
    store.deleteLists(other.id, () => true);
    store.deleteItems(other.id, () => true);
    expect(store.listsOfTrip(trip.id)).toMatchObject([
      { title: 'mine', items: [{ text: 'a', checked: false }] },
    ]);
  });

  plain('update: granted columns only, trimmed, checked; checking keeps the position', () => {
    const { user, trip, store } = listsSetup();
    const list = store.seedList(trip, { title: 'packing', kind: 'packing', items: ['a', 'b'] });
    const all = () => true;
    expect(failureOf(() => store.updateLists(user.id, all, { trip_id: trip.id }))).toMatchObject({
      status: 403,
      code: '42501',
    });
    expect(failureOf(() => store.updateLists(user.id, all, { nope: 1 }))).toMatchObject({
      code: 'PGRST204',
    });
    expect(failureOf(() => store.updateLists(user.id, all, { title: '  ' }))).toMatchObject({
      code: '23514',
    });
    expect(store.lists[0]!.title).toBe('packing');
    // Changing the kind does not change checkable.
    const [updated] = store.updateLists(user.id, (l) => l.id === list.id, {
      title: ' notes ',
      kind: 'notes',
    });
    expect(updated).toMatchObject({ title: 'notes', kind: 'notes', checkable: true });

    const [first] = store.itemsOfList(list.id);
    const [checked] = store.updateItems(user.id, (i) => i.id === first!.id, { checked: true });
    expect(checked).toMatchObject({ checked: true, position: 1 });
    expect(failureOf(() => store.updateItems(user.id, all, { list_id: list.id }))).toMatchObject({
      code: '42501',
    });
    expect(failureOf(() => store.updateItems(user.id, all, { text: '\u0085' }))).toMatchObject({
      code: '23514',
    });
  });

  plain('cascade: deleting a trip removes its lists and their items; a list its items', () => {
    const { db, user, trip, trip2, store } = listsSetup();
    const a = store.seedList(trip, { title: 'a', kind: 'todo', items: ['1', '2'] });
    store.seedList(trip, { title: 'b', kind: 'notes', items: ['3'] });
    const c = store.seedList(trip2, { title: 'c', kind: 'packing', items: ['4'] });

    store.deleteLists(user.id, (l) => l.id === a.id);
    expect(store.items.map((i) => i.text).sort()).toEqual(['3', '4']);

    db.deleteTrips(user.id, (id) => id === trip.id);
    expect(store.lists.map((l) => l.id)).toEqual([c.id]);
    expect(store.items.map((i) => i.text)).toEqual(['4']);
  });
});

plain.describe('trip list RPCs (LIST-2)', () => {
  plain('copy_trip_list: appended to the target, items unchecked, positions 1..n', () => {
    const { trip, trip2, store, rpc } = listsSetup();
    const source = store.seedList(trip, {
      title: 'ציוד',
      kind: 'packing',
      color: '#DAD4FA',
      checkable: false,
      items: [{ text: 'a', checked: true }, 'b', 'c'],
    });
    // A gap in the source positions; the copy renumbers.
    store.items.find((i) => i.text === 'b')!.position = 7;
    store.seedList(trip2, { title: 'existing', kind: 'todo' });

    const copy = rpc('copy_trip_list', {
      list_id: source.id,
      target_trip_id: trip2.id,
    }) as TripListRow;
    expect(copy).toMatchObject({
      trip_id: trip2.id,
      title: 'ציוד',
      kind: 'packing',
      color: '#DAD4FA',
      checkable: false,
      position: 2,
    });
    expect(store.itemsOfList(copy.id).map((i) => [i.text, i.checked, i.position])).toEqual([
      ['a', false, 1],
      ['c', false, 2],
      ['b', false, 3],
    ]);
    // The same trip is allowed; the source is untouched.
    rpc('copy_trip_list', { list_id: source.id, target_trip_id: trip.id });
    expect(store.listsOfTrip(trip.id).map((l) => l.title)).toEqual(['ציוד', 'ציוד']);
    expect(store.itemsOfList(source.id)[0]).toMatchObject({ text: 'a', checked: true });
  });

  plain('copy_trip_list errors: validation, not found, limit; nothing half-copied', () => {
    const { db, other, trip, trip2, foreignTrip, store, rpc } = listsSetup();
    const source = store.seedList(trip, { title: 'src', kind: 'todo', items: ['x'] });
    const copying = (args: Record<string, unknown>) => failureOf(() => rpc('copy_trip_list', args));
    expect(copying({ list_id: null, target_trip_id: trip.id })).toMatchObject({
      code: 'P0001',
      message: 'TP_VALIDATION',
      details: 'list_id',
    });
    expect(copying({ list_id: source.id, target_trip_id: null })).toMatchObject({
      message: 'TP_VALIDATION',
      details: 'target_trip_id',
    });
    expect(copying({ list_id: source.id, target_trip_id: foreignTrip.id })).toMatchObject({
      message: 'TP_NOT_FOUND',
      details: 'trip',
    });
    expect(
      failureOf(() =>
        db.rpc(other.id, 'copy_trip_list', { list_id: source.id, target_trip_id: foreignTrip.id }),
      ),
    ).toMatchObject({ message: 'TP_NOT_FOUND', details: 'list' });
    expect(copying({ list_id: 'nope', target_trip_id: trip.id })).toMatchObject({
      code: '22P02',
    });
    // Arguments have no p_ prefix: PostgREST cannot resolve other names.
    expect(copying({ p_list_id: source.id, p_target_trip_id: trip.id })).toMatchObject({
      status: 404,
      code: 'PGRST202',
    });

    for (let n = 1; n <= 30; n += 1) store.seedList(trip2, { title: `l${n}`, kind: 'todo' });
    const counts = [store.lists.length, store.items.length];
    expect(copying({ list_id: source.id, target_trip_id: trip2.id })).toMatchObject({
      message: 'TP_LIMIT',
      details: 'too_many_lists',
    });
    expect([store.lists.length, store.items.length]).toEqual(counts);
  });

  plain('import_trip_lists: appended in input order with defaults, trimmed, with counts', () => {
    const { trip, store, rpc } = listsSetup();
    store.seedList(trip, { title: 'existing', kind: 'todo' });
    const result = rpc('import_trip_lists', {
      trip_id: trip.id,
      lists: [
        {
          title: '  Packing ',
          kind: 'packing',
          items: [
            { text: ' socks ' },
            { text: 'hat', checked: true },
            { text: 'map', checked: null },
          ],
        },
        { title: 'Notes', kind: 'notes', color: '#FCD5C8', checkable: null, items: null },
        { title: 'Todo', kind: 'todo', checkable: false },
      ],
    }) as { lists: { list: TripListRow; item_count: number }[] };
    expect(
      result.lists.map(({ list, item_count }) => [
        list.title,
        list.kind,
        list.color,
        list.checkable,
        list.position,
        item_count,
      ]),
    ).toEqual([
      ['Packing', 'packing', PALETTE[1], true, 2, 3],
      ['Notes', 'notes', '#FCD5C8', false, 3, 0],
      ['Todo', 'todo', PALETTE[3], false, 4, 0],
    ]);
    expect(result.lists[0]!.list).toMatchObject({ trip_id: trip.id });
    expect(result.lists[0]!.list).toHaveProperty('created_at');
    const items = store.itemsOfList(result.lists[0]!.list.id);
    expect(items.map((i) => [i.text, i.checked, i.position])).toEqual([
      ['socks', false, 1],
      ['hat', true, 2],
      ['map', false, 3],
    ]);
  });

  plain('import_trip_lists errors: 1-based details, limits, atomic', () => {
    const { trip, foreignTrip, store, rpc } = listsSetup();
    const ok = { title: 'ok', kind: 'todo', items: [{ text: 'fine' }] };
    const importing = (lists: unknown, tripId: unknown = trip.id) =>
      failureOf(() => rpc('import_trip_lists', { trip_id: tripId, lists }));
    const details = (lists: unknown) => importing(lists).details;
    const list = (extra: Record<string, unknown>) => ({ title: 't', kind: 'todo', ...extra });

    expect(importing([ok], null)).toMatchObject({
      code: 'P0001',
      message: 'TP_VALIDATION',
      details: 'trip_id',
    });
    expect(details({})).toBe('lists');
    expect(details(null)).toBe('lists');
    expect(details([])).toBe('lists');
    expect(details([ok, 'x'])).toBe('list:2');
    expect(details([ok, { kind: 'todo' }])).toBe('list:2:title');
    expect(details([list({ title: '   ' })])).toBe('list:1:title');
    expect(details([list({ title: 'a\u0001b' })])).toBe('list:1:title');
    expect(details([list({ title: 'x'.repeat(61) })])).toBe('list:1:title');
    expect(details([list({ kind: 'diary' })])).toBe('list:1:kind');
    expect(details([list({ color: 'pink' })])).toBe('list:1:color');
    expect(details([list({ color: 5 })])).toBe('list:1:color');
    expect(details([list({ checkable: 'yes' })])).toBe('list:1:checkable');
    expect(details([list({ items: {} })])).toBe('list:1:items');
    expect(details([ok, list({ items: [{ text: 'a' }, 3] })])).toBe('list:2:item:2');
    expect(details([list({ items: [{ text: ' ' }] })])).toBe('list:1:item:1:text');
    expect(details([list({ items: [{ text: 'a\tb' }] })])).toBe('list:1:item:1:text');
    expect(details([list({ items: [{ text: 'a', checked: 1 }] })])).toBe('list:1:item:1:checked');

    const items = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `${i + 1}` }));
    expect(importing([ok, list({ items: items(301) })])).toMatchObject({
      code: 'P0001',
      message: 'TP_LIMIT',
      details: 'list:2:too_many_items',
    });
    expect(importing(Array.from({ length: 31 }, () => ok))).toMatchObject({
      message: 'TP_LIMIT',
      details: 'too_many_lists',
    });
    expect(importing([ok], foreignTrip.id)).toMatchObject({
      message: 'TP_NOT_FOUND',
      details: 'trip',
    });
    expect(
      failureOf(() => rpc('import_trip_lists', { p_trip_id: trip.id, p_lists: [ok] })),
    ).toMatchObject({ code: 'PGRST202' });

    // Existing + new > 30 → TP_LIMIT and nothing stored.
    for (let n = 1; n <= 28; n += 1) store.seedList(trip, { title: `l${n}`, kind: 'todo' });
    expect(importing([ok, ok, ok])).toMatchObject({
      message: 'TP_LIMIT',
      details: 'too_many_lists',
    });
    expect([store.lists.length, store.items.length]).toEqual([28, 0]);
    // Exactly 30 lists, and 300 items in one list, are fine.
    rpc('import_trip_lists', { trip_id: trip.id, lists: [ok, list({ items: items(300) })] });
    expect([store.lists.length, store.items.length]).toEqual([30, 301]);
  });

  plain('reorder_trip_lists: given ids first, then the rest; foreign / unknown ids ignored', () => {
    const { db, other, trip, trip2, foreignTrip, store, rpc } = listsSetup();
    const [a, , c] = ['a', 'b', 'c', 'd'].map((title) =>
      store.seedList(trip, { title, kind: 'todo' }),
    );
    const elsewhere = store.seedList(trip2, { title: 'elsewhere', kind: 'todo' });
    const foreign = db.tripLists.insertList(other.id, {
      trip_id: foreignTrip.id,
      title: 'f',
      kind: 'todo',
    });

    const rows = rpc('reorder_trip_lists', {
      trip_id: trip.id,
      list_ids: [
        c!.id,
        null,
        elsewhere.id,
        foreign.id,
        '00000000-0000-4000-8000-0000deadbeef',
        a!.id,
        c!.id,
      ],
    }) as TripListRow[];
    expect(rows.map((l) => [l.title, l.position])).toEqual([
      ['c', 1],
      ['a', 2],
      ['b', 3],
      ['d', 4],
    ]);
    expect(store.lists.find((l) => l.id === elsewhere.id)!.position).toBe(1);
    expect(store.lists.find((l) => l.id === foreign.id)!.position).toBe(1);
    // An empty array keeps the order (renumbered 1..n).
    const again = rpc('reorder_trip_lists', { trip_id: trip.id, list_ids: [] }) as TripListRow[];
    expect(again.map((l) => l.title)).toEqual(['c', 'a', 'b', 'd']);
  });

  plain('reorder_trip_list_items: the same rules for the items of one list', () => {
    const { trip, store, rpc } = listsSetup();
    const list = store.seedList(trip, { title: 'l', kind: 'todo', items: ['1', '2', '3'] });
    const other = store.seedList(trip, { title: 'm', kind: 'todo', items: ['x'] });
    const [i1, , i3] = store.itemsOfList(list.id);
    const [x] = store.itemsOfList(other.id);
    const rows = rpc('reorder_trip_list_items', {
      list_id: list.id,
      item_ids: [i3!.id, x!.id, i1!.id],
    }) as TripListItemRow[];
    expect(rows.map((i) => [i.text, i.position])).toEqual([
      ['3', 1],
      ['1', 2],
      ['2', 3],
    ]);
    expect(store.itemsOfList(other.id)[0]!.position).toBe(1);
  });

  plain('reorder errors: validation, the 1000-id cap, not found, argument names', () => {
    const { trip, foreignTrip, store, rpc } = listsSetup();
    const list = store.seedList(trip, { title: 'l', kind: 'todo', items: ['1'] });
    const ids = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => `00000000-0000-4000-9000-${(i + 1).toString(16).padStart(12, '0')}`,
      );
    const reorderLists = (args: Record<string, unknown>) =>
      failureOf(() => rpc('reorder_trip_lists', args));
    const reorderItems = (args: Record<string, unknown>) =>
      failureOf(() => rpc('reorder_trip_list_items', args));

    expect(reorderLists({ trip_id: null, list_ids: [] })).toMatchObject({
      code: 'P0001',
      message: 'TP_VALIDATION',
      details: 'trip_id',
    });
    expect(reorderLists({ trip_id: trip.id, list_ids: null })).toMatchObject({
      details: 'list_ids',
    });
    expect(reorderLists({ trip_id: trip.id, list_ids: ids(1001) })).toMatchObject({
      message: 'TP_VALIDATION',
      details: 'list_ids',
    });
    expect(rpc('reorder_trip_lists', { trip_id: trip.id, list_ids: ids(1000) })).toHaveLength(1);
    expect(reorderLists({ trip_id: foreignTrip.id, list_ids: [] })).toMatchObject({
      message: 'TP_NOT_FOUND',
      details: 'trip',
    });
    expect(reorderLists({ trip_id: trip.id, list_ids: ['not-a-uuid'] })).toMatchObject({
      code: '22P02',
    });

    expect(reorderItems({ list_id: null, item_ids: [] })).toMatchObject({ details: 'list_id' });
    expect(reorderItems({ list_id: list.id, item_ids: ids(1001) })).toMatchObject({
      message: 'TP_VALIDATION',
      details: 'item_ids',
    });
    expect(reorderItems({ list_id: trip.id, item_ids: [] })).toMatchObject({
      message: 'TP_NOT_FOUND',
      details: 'list',
    });
    expect(reorderItems({ list_id: list.id, list_ids: [] })).toMatchObject({
      status: 404,
      code: 'PGRST202',
    });
  });
});

test.describe('trip lists over PostgREST (LIST-7)', () => {
  /** A PostgREST call from the page, so the fixture's routes answer. */
  async function restCall(
    page: Page,
    token: string,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    return page.evaluate(
      async ({ url, key, token, method, path, body, headers }) => {
        const response = await fetch(`${url}/rest/v1/${path}`, {
          method,
          headers: {
            apikey: key,
            Authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            ...headers,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        return { status: response.status, body: text ? (JSON.parse(text) as unknown) : null };
      },
      { url: FAKE_SUPABASE_URL, key: FAKE_PUBLISHABLE_KEY, token, method, path, body, headers },
    );
  }

  test('select with embedded items, insert / update / delete, RPC and the trip cascade', async ({
    page,
    backend,
    user,
  }) => {
    const trip = backend.db.seedTrip(user, TRIPS.rome);
    const store = backend.db.tripLists;
    const packing = store.seedList(trip, { title: 'ציוד', kind: 'packing', items: ['b', 'a'] });
    store.seedList(trip, { title: 'הערות', kind: 'notes' });
    // "b" goes after "a" by position.
    store.items.find((i) => i.text === 'b')!.position = 5;
    await page.goto('/login');
    const { access_token: token } = backend.issueSession(user);
    const call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) =>
      restCall(page, token, method, path, body, headers);
    const representation = { Prefer: 'return=representation' };

    const listed = await call(
      'GET',
      `trip_lists?select=*,trip_list_items(*)&trip_id=eq.${trip.id}` +
        '&order=position.asc,id.asc&trip_list_items.order=position.asc',
    );
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject([
      { title: 'ציוד', checkable: true, trip_list_items: [{ text: 'a' }, { text: 'b' }] },
      { title: 'הערות', checkable: false, trip_list_items: [] },
    ]);

    const created = await call(
      'POST',
      'trip_lists?select=*',
      { trip_id: trip.id, title: ' משימות ', kind: 'todo' },
      { ...representation, Accept: 'application/vnd.pgrst.object+json' },
    );
    expect(created).toMatchObject({
      status: 201,
      body: { title: 'משימות', position: 3, color: PALETTE[2], checkable: true },
    });

    const item = await call(
      'POST',
      'trip_list_items?select=*',
      { list_id: packing.id, text: 'c' },
      representation,
    );
    expect(item).toMatchObject({ status: 201, body: [{ text: 'c', position: 6, checked: false }] });

    const itemId = (item.body as TripListItemRow[])[0]!.id;
    const patched = await call(
      'PATCH',
      `trip_list_items?id=eq.${itemId}&select=*`,
      { checked: true },
      representation,
    );
    expect(patched).toMatchObject({
      status: 200,
      body: [{ text: 'c', checked: true, position: 6 }],
    });

    const forbidden = await call('PATCH', `trip_lists?id=eq.${packing.id}`, { trip_id: trip.id });
    expect(forbidden).toMatchObject({ status: 403, body: { code: '42501' } });

    const tooLong = await call('POST', 'trip_lists', {
      trip_id: trip.id,
      title: 'x'.repeat(61),
      kind: 'todo',
    });
    expect(tooLong).toMatchObject({ status: 400, body: { code: '23514' } });

    const badId = await call('GET', 'trip_list_items?select=*&list_id=eq.nope');
    expect(badId).toMatchObject({ status: 400, body: { code: '22P02' } });

    const reordered = await call('POST', 'rpc/reorder_trip_lists', {
      trip_id: trip.id,
      list_ids: [(created.body as TripListRow).id],
    });
    expect(reordered.status).toBe(200);
    expect((reordered.body as TripListRow[]).map((l) => l.title)).toEqual([
      'משימות',
      'ציוד',
      'הערות',
    ]);

    const limited = await call('POST', 'rpc/import_trip_lists', {
      trip_id: trip.id,
      lists: [{ title: 'big', kind: 'packing', items: Array(301).fill({ text: 'x' }) }],
    });
    expect(limited).toMatchObject({
      status: 400,
      body: { code: 'P0001', message: 'TP_LIMIT', details: 'list:1:too_many_items' },
    });

    expect((await call('DELETE', `trip_lists?id=eq.${packing.id}`)).status).toBe(204);
    expect(store.items).toHaveLength(0);
    expect(store.lists).toHaveLength(2);

    expect((await call('DELETE', `trips?id=eq.${trip.id}`)).status).toBe(204);
    expect(store.lists).toHaveLength(0);
    expect((await call('GET', 'trip_lists?select=*')).body).toEqual([]);
  });

  test('anonymous callers see no lists and cannot write', async ({ page, backend, user }) => {
    const trip = backend.db.seedTrip(user, TRIPS.rome);
    backend.db.tripLists.seedList(trip, { title: 'secret', kind: 'notes' });
    await page.goto('/login');
    expect(await restCall(page, FAKE_PUBLISHABLE_KEY, 'GET', 'trip_lists?select=*')).toEqual({
      status: 200,
      body: [],
    });
    const write = await restCall(page, FAKE_PUBLISHABLE_KEY, 'POST', 'trip_lists', {
      trip_id: trip.id,
      title: 'x',
      kind: 'todo',
    });
    expect(write).toMatchObject({ status: 401, body: { code: '42501' } });
  });
});

plain.describe('import_trips with lists (LIST-6: 20261130140000 / 20261130150000)', () => {
  function setup() {
    const db = new FakeDb();
    const user = db.addUser(TEST_USER_EMAIL, TEST_PASSWORD);
    const rpc = (args: Record<string, unknown>) => db.rpc(user.id, 'import_trips', args);
    const fails = (args: Record<string, unknown>): PgError => {
      try {
        rpc(args);
      } catch (error) {
        if (error instanceof DbFailure) return error.body;
        throw error;
      }
      throw new Error('import_trips did not fail');
    };
    return { db, user, rpc, fails };
  }

  const trip = (extra: Record<string, unknown> = {}) => ({
    name: 'רומא',
    start_date: '2027-03-10',
    start_minute: 600,
    end_date: '2027-03-13',
    end_minute: 1200,
    color_cursor: 3,
    activities: [
      {
        name: 'a',
        duration_minutes: 60,
        color: '#ABCDEF',
        scheduled_date: null,
        start_minute: null,
      },
      {
        name: 'b',
        duration_minutes: 60,
        color: '#FFD6E0',
        scheduled_date: '2027-03-10',
        start_minute: 600,
      },
    ],
    ...extra,
  });

  plain('restores trips, activities and lists in array order with the counts', () => {
    const { db, rpc } = setup();
    const result = rpc({
      trips: [
        trip({
          lists: [
            {
              title: ' ציוד ',
              kind: 'packing',
              color: '#C8EBE3',
              checkable: true,
              items: [{ text: 'x', checked: true }, { text: 'y' }],
            },
            { title: 'הערות', kind: 'notes', items: [] },
          ],
        }),
        trip({ name: 'בלי רשימות' }),
      ],
    }) as { trips: { trip: { id: string; color_cursor: number }; [k: string]: unknown }[] };
    expect(result.trips.map(({ trip: _t, ...counts }) => counts)).toEqual([
      { activity_count: 2, list_count: 2, list_item_count: 2 },
      { activity_count: 2, list_count: 0, list_item_count: 0 },
    ]);
    expect(result.trips[0]!.trip.color_cursor).toBe(3);
    const lists = db.tripLists.listsOfTrip(result.trips[0]!.trip.id);
    expect(lists.map((l) => [l.title, l.kind, l.color, l.checkable, l.position])).toEqual([
      ['ציוד', 'packing', '#C8EBE3', true, 1],
      ['הערות', 'notes', PALETTE[1], false, 2],
    ]);
    expect(lists[0]!.items.map((i) => [i.text, i.checked, i.position])).toEqual([
      ['x', true, 1],
      ['y', false, 2],
    ]);
    const placed = db.activities.find((a) => a.name === 'b')!;
    expect(placed).toMatchObject({ scheduled_date: '2027-03-10', start_minute: 600 });
    expect(db.activities.find((a) => a.name === 'a')!.color).toBe('#ABCDEF');
  });

  plain('list errors carry the trip and list numbers; nothing is stored', () => {
    const { db, fails } = setup();
    const bad = (lists: unknown) => fails({ trips: [trip(), trip({ lists })] });
    expect(bad('x')).toMatchObject({ message: 'TP_VALIDATION', details: 'trip:2:lists' });
    expect(
      bad([
        { title: 'ok', kind: 'todo' },
        { title: '', kind: 'todo' },
      ]),
    ).toMatchObject({
      message: 'TP_VALIDATION',
      details: 'trip:2:list:2:title',
    });
    expect(
      bad([{ title: 'ok', kind: 'todo', items: [{ text: 'x', checked: 'yes' }] }]),
    ).toMatchObject({
      details: 'trip:2:list:1:item:1:checked',
    });
    expect(bad(Array(31).fill({ title: 'l', kind: 'todo' }))).toMatchObject({
      message: 'TP_LIMIT',
      details: 'trip:2:too_many_lists',
    });
    expect(
      bad([{ title: 'l', kind: 'todo', items: Array(301).fill({ text: 'x' }) }]),
    ).toMatchObject({
      message: 'TP_LIMIT',
      details: 'trip:2:list:1:too_many_items',
    });
    expect(db.trips).toHaveLength(0);
    expect(db.activities).toHaveLength(0);
    expect(db.tripLists.lists).toHaveLength(0);
  });

  plain('more than 20000 list items in one call is TP_LIMIT too_many_list_items_total', () => {
    const { fails } = setup();
    const lists = Array(30).fill({
      title: 'l',
      kind: 'todo',
      items: Array(300).fill({ text: 'x' }),
    });
    expect(fails({ trips: [trip({ lists }), trip({ lists }), trip({ lists })] })).toMatchObject({
      message: 'TP_LIMIT',
      details: 'too_many_list_items_total',
    });
  });

  plain('a placement error rolls back the whole call, with the trip and item in the hint', () => {
    const { db, fails } = setup();
    const overlapping = trip({
      lists: [{ title: 'l', kind: 'todo', items: [{ text: 'x' }] }],
      activities: [
        {
          name: 'a',
          duration_minutes: 60,
          color: '#ABCDEF',
          scheduled_date: '2027-03-10',
          start_minute: 600,
        },
        {
          name: 'b',
          duration_minutes: 60,
          color: '#ABCDEF',
          scheduled_date: '2027-03-10',
          start_minute: 600,
        },
      ],
    });
    expect(
      fails({ trips: [trip({ lists: [{ title: 'k', kind: 'notes' }] }), overlapping] }),
    ).toMatchObject({
      message: 'TP_OVERLAP',
      details: 'overlap',
      hint: 'trip:2:item:2 overlaps an earlier activity of the trip',
    });
    expect(db.trips).toHaveLength(0);
    expect(db.activities).toHaveLength(0);
    expect(db.tripLists.lists).toHaveLength(0);
    expect(db.tripLists.items).toHaveLength(0);
  });
});

test.describe('backup export embed over PostgREST (LIST-6)', () => {
  test('trips?select=*,activities(*),trip_lists(*,trip_list_items(*)) with nested order', async ({
    page,
    backend,
    user,
  }) => {
    const trip = backend.db.seedTrip(user, TRIPS.rome, [{ name: 'פנתאון' }]);
    const store = backend.db.tripLists;
    const first = store.seedList(trip, { title: 'first', kind: 'todo', items: ['b', 'a'] });
    const second = store.seedList(trip, { title: 'second', kind: 'notes' });
    first.position = 9;
    second.position = 1;
    store.items.find((i) => i.text === 'b')!.position = 5;
    await page.goto('/login');
    const { access_token: token } = backend.issueSession(user);
    const body = await page.evaluate(
      async ({ url, key, token }) => {
        const query =
          'select=*,activities(*),trip_lists(*,trip_list_items(*))&order=start_date.asc' +
          '&activities.order=bank_position.asc&trip_lists.order=position.asc' +
          '&trip_lists.trip_list_items.order=position.asc';
        const response = await fetch(`${url}/rest/v1/trips?${query}`, {
          headers: { apikey: key, Authorization: `Bearer ${token}` },
        });
        return (await response.json()) as unknown;
      },
      { url: FAKE_SUPABASE_URL, key: FAKE_PUBLISHABLE_KEY, token },
    );
    expect(body).toMatchObject([
      {
        name: TRIPS.rome.name,
        activities: [{ name: 'פנתאון' }],
        trip_lists: [
          { title: 'second', trip_list_items: [] },
          { title: 'first', trip_list_items: [{ text: 'a' }, { text: 'b' }] },
        ],
      },
    ]);
  });
});
