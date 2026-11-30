import {
  LIST_ITEM_TEXT_MAX,
  MAX_ITEMS_PER_LIST,
  MAX_LISTS_PER_TRIP,
  type TripListImportInput,
} from '@/domain';
import { AppError } from './errors';
import { createListsRepo, toListImportError, type ListsRepo } from './listsRepo';
import { tripListItemRow, tripListRow } from './testing/fixtures';
import { argsOf, createMockSupabase, methods, type MockSupabase } from './testing/mockSupabase';

let mock: MockSupabase;
let repo: ListsRepo;

beforeEach(() => {
  mock = createMockSupabase();
  repo = createListsRepo(() => mock.client);
});

afterEach(() => {
  expect(mock.pending()).toBe(0);
});

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

const list = {
  id: 'list-1',
  tripId: 'trip-1',
  title: 'משימות',
  kind: 'todo',
  color: '#FFD6E0',
  checkable: true,
  position: 1,
};
const item = { id: 'item-1', listId: 'list-1', text: 'דרכון', checked: false, position: 1 };
const RLM = String.fromCharCode(0x200f);

describe('listsRepo.listByTrip', () => {
  it('reads the lists with embedded items, ordered by position, items sorted by position', async () => {
    mock.ok([
      {
        ...tripListRow({ color: '#ffd6e0' }),
        trip_list_items: [
          tripListItemRow({ id: 'item-2', position: 2, checked: true }),
          tripListItemRow(),
        ],
      },
      { ...tripListRow({ id: 'list-2', kind: 'notes', checkable: false }), trip_list_items: [] },
    ]);
    const result = await repo.listByTrip('trip-1');
    expect(result).toEqual([
      { list, items: [item, { ...item, id: 'item-2', position: 2, checked: true }] },
      { list: { ...list, id: 'list-2', kind: 'notes', checkable: false }, items: [] },
    ]);
    const [request] = mock.requests;
    expect(request?.target).toBe('trip_lists');
    expect(argsOf(request, 'select')).toEqual(['*, trip_list_items(*)']);
    expect(argsOf(request, 'eq')).toEqual(['trip_id', 'trip-1']);
    expect(request?.calls.filter((c) => c.method === 'order').map((c) => c.args)).toEqual([
      ['position', { ascending: true }],
      ['id', { ascending: true }],
      ['position', { referencedTable: 'trip_list_items', ascending: true }],
    ]);
  });

  it('returns [] for null data', async () => {
    mock.ok(null);
    expect(await repo.listByTrip('trip-1')).toEqual([]);
  });

  it('rejects a row with an unknown kind as an invalid response', async () => {
    mock.ok([{ ...tripListRow({ kind: 'other' }), trip_list_items: [] }]);
    const error = await rejection(repo.listByTrip('trip-1'));
    expect(error).toMatchObject({ kind: 'unknown', reason: 'invalid_response' });
  });
});

describe('listsRepo.create / update / delete', () => {
  it('inserts the normalized title and kind only, so the trigger fills the defaults', async () => {
    mock.ok(tripListRow());
    expect(await repo.create('trip-1', { title: `  ${RLM}משימות  `, kind: 'todo' })).toEqual(list);
    const [request] = mock.requests;
    expect(argsOf(request, 'insert')).toEqual([
      { trip_id: 'trip-1', title: 'משימות', kind: 'todo' },
    ]);
    expect(methods(request)).toEqual(['insert', 'select', 'single']);
  });

  it('sends colour (upper-case) and checkable when given', async () => {
    mock.ok(tripListRow({ kind: 'notes', checkable: true, color: '#CDE5FF' }));
    await repo.create('trip-1', {
      title: 'x',
      kind: 'notes',
      color: '#cde5ff',
      checkable: true,
    });
    expect(argsOf(mock.requests[0], 'insert')).toEqual([
      { trip_id: 'trip-1', title: 'x', kind: 'notes', color: '#CDE5FF', checkable: true },
    ]);
  });

  it.each([
    [{ title: '  ', kind: 'todo' as const }, 'title'],
    [{ title: 'x'.repeat(61), kind: 'todo' as const }, 'title'],
    [{ title: `a${String.fromCharCode(1)}`, kind: 'todo' as const }, 'title'],
    [{ title: 'x', kind: 'other' as 'todo' }, 'kind'],
    [{ title: 'x', kind: 'todo' as const, color: 'pink' }, 'color'],
  ])('pre-checks %j → %s without a request', async (input, reason) => {
    const error = await rejection(repo.create('trip-1', input));
    expect(error).toMatchObject({ kind: 'validation', reason });
    expect(mock.requests).toHaveLength(0);
  });

  it('maps the list limit and a missing trip', async () => {
    mock
      .fail({ message: 'TP_LIMIT', code: 'P0001', details: 'too_many_lists' })
      .fail({ message: 'TP_NOT_FOUND', code: 'P0001', details: 'trip' });
    expect(await rejection(repo.create('trip-1', { title: 'x', kind: 'todo' }))).toMatchObject({
      kind: 'validation',
      code: 'TP_LIMIT',
      reason: 'too_many_lists',
    });
    expect(await rejection(repo.create('trip-1', { title: 'x', kind: 'todo' }))).toMatchObject({
      kind: 'not_found',
      reason: 'trip',
    });
  });

  it('updates only the given columns', async () => {
    mock.ok(tripListRow({ title: 'חדש', kind: 'packing' }));
    const result = await repo.update('list-1', { title: ' חדש ', kind: 'packing' });
    expect(result).toEqual({ ...list, title: 'חדש', kind: 'packing' });
    const [request] = mock.requests;
    expect(argsOf(request, 'update')).toEqual([{ title: 'חדש', kind: 'packing' }]);
    expect(argsOf(request, 'eq')).toEqual(['id', 'list-1']);
    expect(methods(request)).toEqual(['update', 'eq', 'select', 'maybeSingle']);
  });

  it('sends colour and checkable updates', async () => {
    mock.ok(tripListRow({ color: '#DAD4FA', checkable: false }));
    await repo.update('list-1', { color: '#dad4fa', checkable: false });
    expect(argsOf(mock.requests[0], 'update')).toEqual([{ color: '#DAD4FA', checkable: false }]);
  });

  it('an empty patch reads the list back', async () => {
    mock.ok(tripListRow());
    expect(await repo.update('list-1', {})).toEqual(list);
    expect(methods(mock.requests[0])).toEqual(['select', 'eq', 'maybeSingle']);
  });

  it('a missing list is not_found (list)', async () => {
    mock.ok(null);
    expect(await rejection(repo.update('list-x', { title: 'x' }))).toMatchObject({
      kind: 'not_found',
      reason: 'list',
    });
  });

  it('pre-checks the patch', async () => {
    expect((await rejection(repo.update('list-1', { title: '' }))).reason).toBe('title');
    expect(mock.requests).toHaveLength(0);
  });

  it('maps a check-constraint violation of a plain write to the field', async () => {
    mock.fail({
      message:
        'new row for relation "trip_lists" violates check constraint "trip_lists_title_valid"',
      code: '23514',
    });
    expect(await rejection(repo.update('list-1', { title: 'x' }))).toMatchObject({
      kind: 'validation',
      reason: 'title',
    });
  });

  it('deletes by id', async () => {
    mock.ok(null);
    await repo.delete('list-1');
    const [request] = mock.requests;
    expect(request?.target).toBe('trip_lists');
    expect(methods(request)).toEqual(['delete', 'eq']);
    expect(argsOf(request, 'eq')).toEqual(['id', 'list-1']);
  });
});

describe('listsRepo items', () => {
  it('appends an item with the normalized text', async () => {
    mock.ok(tripListItemRow());
    expect(await repo.createItem('list-1', { text: '  דרכון\t ' })).toEqual(item);
    const [request] = mock.requests;
    expect(request?.target).toBe('trip_list_items');
    expect(argsOf(request, 'insert')).toEqual([{ list_id: 'list-1', text: 'דרכון' }]);
  });

  it('sends checked when given', async () => {
    mock.ok(tripListItemRow({ checked: true }));
    await repo.createItem('list-1', { text: 'x', checked: true });
    expect(argsOf(mock.requests[0], 'insert')).toEqual([
      { list_id: 'list-1', text: 'x', checked: true },
    ]);
  });

  it('pre-checks the text', async () => {
    const long = 'x'.repeat(LIST_ITEM_TEXT_MAX + 1);
    expect((await rejection(repo.createItem('list-1', { text: long }))).reason).toBe('text');
    expect((await rejection(repo.updateItem('item-1', { text: ' ' }))).reason).toBe('text');
    expect(mock.requests).toHaveLength(0);
  });

  it('maps the item limit, a missing list and the text constraint', async () => {
    mock
      .fail({ message: 'TP_LIMIT', code: 'P0001', details: 'too_many_list_items' })
      .fail({ message: 'TP_NOT_FOUND', code: 'P0001', details: 'list' })
      .fail({
        message: 'violates check constraint "trip_list_items_text_valid"',
        code: '23514',
      });
    expect(await rejection(repo.createItem('list-1', { text: 'x' }))).toMatchObject({
      kind: 'validation',
      reason: 'too_many_list_items',
    });
    expect(await rejection(repo.createItem('list-1', { text: 'x' }))).toMatchObject({
      kind: 'not_found',
      reason: 'list',
    });
    expect(await rejection(repo.createItem('list-1', { text: 'x' }))).toMatchObject({
      kind: 'validation',
      reason: 'text',
    });
  });

  it('toggles the check without touching the position', async () => {
    mock.ok(tripListItemRow({ checked: true }));
    expect(await repo.updateItem('item-1', { checked: true })).toEqual({ ...item, checked: true });
    expect(argsOf(mock.requests[0], 'update')).toEqual([{ checked: true }]);
  });

  it('edits the text', async () => {
    mock.ok(tripListItemRow({ text: 'ויזה' }));
    await repo.updateItem('item-1', { text: ' ויזה ' });
    expect(argsOf(mock.requests[0], 'update')).toEqual([{ text: 'ויזה' }]);
  });

  it('an empty patch reads the item back; a missing item is not_found (list_item)', async () => {
    mock.ok(tripListItemRow()).ok(null);
    expect(await repo.updateItem('item-1', {})).toEqual(item);
    expect(methods(mock.requests[0])).toEqual(['select', 'eq', 'maybeSingle']);
    expect(await rejection(repo.updateItem('item-x', { checked: true }))).toMatchObject({
      kind: 'not_found',
      reason: 'list_item',
    });
  });

  it('deletes by id', async () => {
    mock.ok(null);
    await repo.deleteItem('item-1');
    expect(mock.requests[0]?.target).toBe('trip_list_items');
    expect(methods(mock.requests[0])).toEqual(['delete', 'eq']);
  });
});

describe('listsRepo RPCs', () => {
  it('reorders lists', async () => {
    mock.ok([tripListRow({ id: 'list-2', position: 1 }), tripListRow({ position: 2 })]);
    const ids = ['list-2', 'list-1'];
    const result = await repo.reorderLists('trip-1', ids);
    expect(result.map((l) => [l.id, l.position])).toEqual([
      ['list-2', 1],
      ['list-1', 2],
    ]);
    const [request] = mock.requests;
    expect(request).toMatchObject({
      kind: 'rpc',
      target: 'reorder_trip_lists',
      rpcArgs: { trip_id: 'trip-1', list_ids: ids },
    });
  });

  it('reorders items', async () => {
    mock.ok([tripListItemRow({ id: 'item-2', position: 1 }), tripListItemRow({ position: 2 })]);
    const result = await repo.reorderItems('list-1', ['item-2', 'item-1']);
    expect(result.map((i) => i.id)).toEqual(['item-2', 'item-1']);
    expect(mock.requests[0]).toMatchObject({
      target: 'reorder_trip_list_items',
      rpcArgs: { list_id: 'list-1', item_ids: ['item-2', 'item-1'] },
    });
  });

  it('reorder results default to [] on null data', async () => {
    mock.ok(null).ok(null);
    expect(await repo.reorderLists('trip-1', [])).toEqual([]);
    expect(await repo.reorderItems('list-1', [])).toEqual([]);
  });

  it('copies a list to another trip', async () => {
    mock.ok(tripListRow({ id: 'list-9', trip_id: 'trip-2', position: 4 }));
    const result = await repo.copy('list-1', 'trip-2');
    expect(result).toEqual({ ...list, id: 'list-9', tripId: 'trip-2', position: 4 });
    expect(mock.requests[0]).toMatchObject({
      target: 'copy_trip_list',
      rpcArgs: { list_id: 'list-1', target_trip_id: 'trip-2' },
    });
  });

  it('copy: maps the target limit and a missing list', async () => {
    mock
      .fail({ message: 'TP_LIMIT', code: 'P0001', details: 'too_many_lists' })
      .fail({ message: 'TP_NOT_FOUND', code: 'P0001', details: 'list' })
      .ok(null);
    expect((await rejection(repo.copy('list-1', 'trip-2'))).reason).toBe('too_many_lists');
    expect((await rejection(repo.copy('list-1', 'trip-2'))).reason).toBe('list');
    expect(await rejection(repo.copy('list-1', 'trip-2'))).toMatchObject({
      kind: 'not_found',
      reason: 'list',
    });
  });
});

describe('listsRepo.importMany', () => {
  const packingInput: TripListImportInput = {
    title: ' ציוד ',
    kind: 'packing',
    items: [{ text: 'מטען' }, { text: 'דרכון', checked: true }],
  };
  const notesInput: TripListImportInput = {
    title: 'נקודות',
    kind: 'notes',
    color: '#cde5ff',
    checkable: true,
    items: [],
  };
  const input = [packingInput, notesInput];

  it('sends one atomic call and returns the created lists in input order', async () => {
    mock.ok({
      lists: [
        { list: tripListRow({ title: 'ציוד', kind: 'packing' }), item_count: 2 },
        {
          list: tripListRow({ id: 'list-2', title: 'נקודות', kind: 'notes', position: 2 }),
          item_count: 0,
        },
      ],
    });
    const result = await repo.importMany('trip-1', input);
    expect(result).toEqual([
      { list: { ...list, title: 'ציוד', kind: 'packing' }, itemCount: 2 },
      {
        list: { ...list, id: 'list-2', title: 'נקודות', kind: 'notes', position: 2 },
        itemCount: 0,
      },
    ]);
    expect(mock.requests[0]).toMatchObject({
      kind: 'rpc',
      target: 'import_trip_lists',
      rpcArgs: {
        trip_id: 'trip-1',
        lists: [
          {
            title: 'ציוד',
            kind: 'packing',
            items: [
              { text: 'מטען', checked: false },
              { text: 'דרכון', checked: true },
            ],
          },
          { title: 'נקודות', kind: 'notes', color: '#CDE5FF', checkable: true, items: [] },
        ],
      },
    });
  });

  it.each([
    [[], 'lists'],
    [Array.from({ length: MAX_LISTS_PER_TRIP + 1 }, () => notesInput), 'too_many_lists'],
    [[notesInput, { ...packingInput, title: '' }], 'list:2:title'],
    [[{ ...packingInput, kind: 'x' as 'todo' }], 'list:1:kind'],
    [[{ ...notesInput, color: '#12' }], 'list:1:color'],
    [
      [
        {
          ...packingInput,
          items: Array.from({ length: MAX_ITEMS_PER_LIST + 1 }, () => ({ text: 'a' })),
        },
      ],
      'list:1:too_many_items',
    ],
    [[{ ...packingInput, items: [{ text: 'a' }, { text: ' ' }] }], 'list:1:item:2:text'],
  ])('pre-checks (%#) → %s without a request', async (lists, reason) => {
    const error = await rejection(repo.importMany('trip-1', lists));
    expect(error).toMatchObject({ kind: 'validation', reason });
    expect(mock.requests).toHaveLength(0);
  });

  it('reports the over-300-items limit as list:<n>:too_many_items (current server)', async () => {
    mock.fail({ message: 'TP_LIMIT', code: 'P0001', details: 'list:2:too_many_items' });
    expect(await rejection(repo.importMany('trip-1', input))).toMatchObject({
      kind: 'validation',
      code: 'TP_LIMIT',
      reason: 'list:2:too_many_items',
    });
  });

  it('normalizes the earlier form (too_many_list_items + hint) to the same reason', async () => {
    mock.fail({
      message: 'TP_LIMIT',
      code: 'P0001',
      details: 'too_many_list_items',
      hint: 'list:3',
    });
    expect((await rejection(repo.importMany('trip-1', input))).reason).toBe(
      'list:3:too_many_items',
    );
  });

  it('keeps too_many_lists and validation details as they are', async () => {
    mock
      .fail({ message: 'TP_LIMIT', code: 'P0001', details: 'too_many_lists' })
      .fail({ message: 'TP_VALIDATION', code: 'P0001', details: 'list:1:item:2:checked' });
    expect((await rejection(repo.importMany('trip-1', input))).reason).toBe('too_many_lists');
    expect((await rejection(repo.importMany('trip-1', input))).reason).toBe(
      'list:1:item:2:checked',
    );
  });

  it('a network error after sending is not retryable (it may have committed)', async () => {
    mock.throws(new TypeError('Failed to fetch'));
    expect(await rejection(repo.importMany('trip-1', input))).toMatchObject({
      kind: 'network',
      retryable: false,
    });
  });

  it('rejects a malformed result as an invalid response', async () => {
    mock.ok({ lists: [{ list: { id: 'x' }, item_count: 1 }] }).ok({ nope: true });
    expect((await rejection(repo.importMany('trip-1', input))).reason).toBe('invalid_response');
    expect((await rejection(repo.importMany('trip-1', input))).reason).toBe('invalid_response');
  });
});

describe('toListImportError', () => {
  it('leaves other errors unchanged', () => {
    const aborted = new AppError('network', { reason: 'aborted', retryable: false });
    expect(toListImportError(aborted)).toBe(aborted);
    const timeout = new AppError('network', { reason: 'timeout', retryable: true });
    expect(toListImportError(timeout)).toMatchObject({ reason: 'timeout', retryable: false });
    const noHint = new AppError('validation', { code: 'TP_LIMIT', reason: 'too_many_list_items' });
    expect(toListImportError(noHint)).toBe(noHint);
  });
});

describe('missing configuration', () => {
  it('rejects with AppError not_configured', async () => {
    const broken = createListsRepo(() => {
      throw new Error('no url');
    });
    expect(await rejection(broken.listByTrip('trip-1'))).toMatchObject({
      kind: 'unknown',
      reason: 'not_configured',
    });
  });
});
