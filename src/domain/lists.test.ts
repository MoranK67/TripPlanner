import { PALETTE } from './constants';
import {
  canMoveListItem,
  defaultCheckable,
  isListColor,
  isListKind,
  isValidListItemText,
  isValidListTitle,
  LIST_ITEM_TEXT_MAX,
  LIST_KIND_DEFAULT_TITLES,
  LIST_KINDS,
  LIST_TITLE_MAX,
  listProgress,
  MAX_ITEMS_PER_LIST,
  MAX_LISTS_PER_TRIP,
  moveIdBy,
  moveIdTo,
  moveListItemBy,
  moveListItemTo,
  nextListColor,
  nextListColors,
  nextListPosition,
  normalizeListText,
  orderListItems,
  orderLists,
  validateListItemText,
  validateListTitle,
  type TripListItem,
} from './lists';

const RLM = String.fromCharCode(0x200f);
const LRM = String.fromCharCode(0x200e);
const BOM = String.fromCharCode(0xfeff);
const TAB = String.fromCharCode(9);
const NL = String.fromCharCode(10);

function item(id: string, position: number, checked = false): TripListItem {
  return { id, listId: 'l1', text: `item ${id}`, checked, position };
}

const ids = (items: readonly { id: string }[]) => items.map((i) => i.id);

describe('list kinds and limits', () => {
  it('mirrors the spec limits', () => {
    expect(MAX_LISTS_PER_TRIP).toBe(30);
    expect(MAX_ITEMS_PER_LIST).toBe(300);
    expect(LIST_TITLE_MAX).toBe(60);
    expect(LIST_ITEM_TEXT_MAX).toBe(300);
  });

  it('has three kinds with Hebrew default titles', () => {
    expect(LIST_KINDS).toEqual(['todo', 'packing', 'notes']);
    expect(LIST_KIND_DEFAULT_TITLES).toEqual({
      todo: 'משימות',
      packing: 'ציוד לטיול',
      notes: 'נקודות חשובות',
    });
  });

  it.each([
    ['todo', true],
    ['packing', true],
    ['notes', false],
  ] as const)('defaultCheckable(%s) = %s', (kind, expected) => {
    expect(defaultCheckable(kind)).toBe(expected);
  });

  it.each([
    ['todo', true],
    ['packing', true],
    ['notes', true],
    ['Todo', false],
    ['', false],
    [null, false],
    [3, false],
  ])('isListKind(%j) = %s', (value, expected) => {
    expect(isListKind(value)).toBe(expected);
  });
});

describe('text validation', () => {
  it('normalizes whitespace and bidi marks', () => {
    expect(normalizeListText(`  ${RLM}דרכון${LRM}\t ו  ויזה \n`)).toBe('דרכון ו ויזה');
    expect(normalizeListText(`${BOM}x`)).toBe('x');
    expect(normalizeListText('   ')).toBe('');
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    [RLM, 'empty'],
    ['a', null],
    ['א'.repeat(LIST_TITLE_MAX), null],
    [`  ${'א'.repeat(LIST_TITLE_MAX)}  `, null],
    ['א'.repeat(LIST_TITLE_MAX + 1), 'too_long'],
  ])('validateListTitle(%j) = %s', (title, expected) => {
    expect(validateListTitle(title)).toBe(expected);
    expect(isValidListTitle(title)).toBe(expected === null);
  });

  it.each([
    ['', 'empty'],
    ['x'.repeat(LIST_ITEM_TEXT_MAX), null],
    ['x'.repeat(LIST_ITEM_TEXT_MAX + 1), 'too_long'],
  ])('validateListItemText(len %#) = %s', (text, expected) => {
    expect(validateListItemText(text)).toBe(expected);
    expect(isValidListItemText(text)).toBe(expected === null);
  });

  it.each([
    [`a${TAB}b`, 'control_char'],
    [`a${NL}b`, 'control_char'],
    [`a${String.fromCharCode(0x7f)}`, 'control_char'],
    [`a${String.fromCharCode(0x85)}b`, 'control_char'],
    [`${TAB} a ${NL}`, null],
  ])('rejects control characters like the DB: %j → %s', (text, expected) => {
    expect(validateListTitle(text)).toBe(expected);
    expect(validateListItemText(text)).toBe(expected);
  });

  it('normalizeListText turns tabs and newlines into spaces, so its output is valid', () => {
    expect(validateListItemText(normalizeListText(`a${TAB}b${NL}c`))).toBeNull();
  });

  it('counts code points like Postgres char_length', () => {
    const emoji = String.fromCodePoint(0x1f9f3); // luggage, two UTF-16 units
    expect(validateListTitle(emoji.repeat(LIST_TITLE_MAX))).toBeNull();
    expect(validateListTitle(emoji.repeat(LIST_TITLE_MAX + 1))).toBe('too_long');
  });
});

describe('orderListItems', () => {
  const items = [item('c', 3, true), item('a', 1), item('d', 4), item('b', 2, true), item('e', 5)];

  it('checklists: unchecked by position, then checked by position', () => {
    expect(ids(orderListItems(items, true))).toEqual(['a', 'd', 'e', 'b', 'c']);
  });

  it('without checkboxes: all by position', () => {
    expect(ids(orderListItems(items, false))).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('unchecking restores the original place', () => {
    const unchecked = items.map((i) => (i.id === 'c' ? { ...i, checked: false } : i));
    expect(ids(orderListItems(unchecked, true))).toEqual(['a', 'c', 'd', 'e', 'b']);
  });

  it('breaks position ties by id and does not mutate the input', () => {
    const tied = [item('y', 1), item('x', 1)];
    expect(ids(orderListItems(tied, true))).toEqual(['x', 'y']);
    expect(ids(tied)).toEqual(['y', 'x']);
  });

  it('handles an empty list', () => {
    expect(orderListItems([], true)).toEqual([]);
  });
});

describe('orderLists, listProgress, nextListPosition', () => {
  it('orders lists by position then id', () => {
    expect(
      ids(
        orderLists([
          { id: 'b', position: 2 },
          { id: 'z', position: 1 },
          { id: 'a', position: 2 },
        ]),
      ),
    ).toEqual(['z', 'a', 'b']);
  });

  it('counts checked items', () => {
    expect(listProgress([item('a', 1, true), item('b', 2), item('c', 3, true)])).toEqual({
      checked: 2,
      total: 3,
    });
    expect(listProgress([])).toEqual({ checked: 0, total: 0 });
  });

  it.each([
    [[], 1],
    [[{ position: 3 }, { position: 1 }], 4],
    [[{ position: 2.5 }], 3],
    [[{ position: Number.NaN }, { position: 2 }], 3],
    [[{ position: -4 }], 1],
  ])('nextListPosition(%j) = %d', (entries, expected) => {
    expect(nextListPosition(entries)).toBe(expected);
  });
});

describe('reorder helpers', () => {
  const order = ['a', 'b', 'c', 'd'];

  it.each([
    ['b', 0, ['b', 'a', 'c', 'd']],
    ['a', 3, ['b', 'c', 'd', 'a']],
    ['a', 99, ['b', 'c', 'd', 'a']],
    ['d', -5, ['d', 'a', 'b', 'c']],
    ['c', 2, ['a', 'b', 'c', 'd']],
    ['c', Number.NaN, ['a', 'b', 'c', 'd']],
    ['x', 0, ['a', 'b', 'c', 'd']],
  ])('moveIdTo(%s, %d)', (id, to, expected) => {
    expect(moveIdTo(order, id, to)).toEqual(expected);
  });

  it.each([
    ['b', -1, ['b', 'a', 'c', 'd']],
    ['b', 1, ['a', 'c', 'b', 'd']],
    ['a', -1, ['a', 'b', 'c', 'd']],
    ['d', 1, ['a', 'b', 'c', 'd']],
    ['x', 1, ['a', 'b', 'c', 'd']],
  ])('moveIdBy(%s, %d)', (id, offset, expected) => {
    expect(moveIdBy(order, id, offset)).toEqual(expected);
  });

  it('returns a new array', () => {
    const result = moveIdBy(order, 'x', 1);
    expect(result).not.toBe(order);
  });

  describe('moveListItemBy / moveListItemTo (group-local, slots kept)', () => {
    // Positions: a1, b2 (checked), c3, d4 (checked). Display: a, c | b, d.
    const items = [item('a', 1), item('b', 2, true), item('c', 3), item('d', 4, true)];

    /** Applies a returned order as positions 1..n (what the reorder RPC does). */
    const apply = (order: string[], from = items) =>
      from.map((i) => ({ ...i, position: order.indexOf(i.id) + 1 }));

    it('moves an unchecked item inside the unchecked slots; checked items keep theirs', () => {
      expect(moveListItemBy(items, true, 'c', -1)).toEqual(['c', 'b', 'a', 'd']);
      // c is the last unchecked item: it never moves among the checked ones
      expect(moveListItemBy(items, true, 'c', 1)).toEqual(['a', 'b', 'c', 'd']);
    });

    it('moves a checked item inside the checked slots', () => {
      expect(moveListItemBy(items, true, 'd', -1)).toEqual(['a', 'd', 'c', 'b']);
      expect(moveListItemBy(items, true, 'b', -1)).toEqual(['a', 'b', 'c', 'd']);
    });

    it('the display order after a move is as expected', () => {
      const moved = apply(moveListItemBy(items, true, 'c', -1));
      expect(ids(orderListItems(moved, true))).toEqual(['c', 'a', 'b', 'd']);
    });

    it('after a reorder, unchecking restores the original place', () => {
      // a1, b2 (checked), c3; move c up → c, b, a; uncheck b → b sits between c and a again.
      const three = [item('a', 1), item('b', 2, true), item('c', 3)];
      const moved = apply(moveListItemBy(three, true, 'c', -1), three);
      const unchecked = moved.map((i) => (i.id === 'b' ? { ...i, checked: false } : i));
      expect(ids(orderListItems(unchecked, true))).toEqual(['c', 'b', 'a']);
    });

    it('moves freely in a list without checkboxes', () => {
      expect(moveListItemBy(items, false, 'c', -1)).toEqual(['a', 'c', 'b', 'd']);
    });

    it('ignores an unknown id (position order)', () => {
      expect(moveListItemBy(items, true, 'x', 1)).toEqual(['a', 'b', 'c', 'd']);
      expect(moveListItemTo(items, true, 'x', 0)).toEqual(['a', 'b', 'c', 'd']);
    });

    it('moveListItemTo drags to an index inside the group', () => {
      expect(moveListItemTo(items, true, 'a', 1)).toEqual(['c', 'b', 'a', 'd']);
      expect(moveListItemTo(items, true, 'd', 0)).toEqual(['a', 'd', 'c', 'b']);
      expect(moveListItemTo(items, true, 'a', 99)).toEqual(['c', 'b', 'a', 'd']);
      expect(moveListItemTo(items, false, 'd', 0)).toEqual(['d', 'a', 'b', 'c']);
    });

    it.each([
      ['a', -1, false],
      ['a', 1, true],
      ['c', 1, false],
      ['b', -1, false],
      ['b', 1, true],
      ['d', 1, false],
      ['x', 1, false],
    ])('canMoveListItem(%s, %d) = %s', (id, offset, expected) => {
      expect(canMoveListItem(items, true, id, offset)).toBe(expected);
    });
  });
});

describe('colours', () => {
  it('accepts palette colours in any case only', () => {
    expect(isListColor(PALETTE[0])).toBe(true);
    expect(isListColor(PALETTE[3].toLowerCase())).toBe(true);
    expect(isListColor('#123456')).toBe(false);
    expect(isListColor('pink')).toBe(false);
  });

  it('uses the palette colour at the number of lists, as the DB default', () => {
    expect(nextListColor([])).toBe(PALETTE[0]);
    expect(nextListColor([{}, {}])).toBe(PALETTE[2]);
    expect(nextListColor(Array.from({ length: 11 }))).toBe(PALETTE[1]);
  });

  it('gives several new lists the following colours', () => {
    expect(nextListColors(1, 3)).toEqual([PALETTE[1], PALETTE[2], PALETTE[3]]);
    expect(nextListColors(0, 12)).toEqual([...PALETTE, PALETTE[0], PALETTE[1]]);
    expect(nextListColors(0, 0)).toEqual([]);
    expect(nextListColors(0, -2)).toEqual([]);
    expect(nextListColors(-5, 1)).toEqual([PALETTE[0]]);
    expect(nextListColors(Number.NaN, 1)).toEqual([PALETTE[0]]);
  });
});
