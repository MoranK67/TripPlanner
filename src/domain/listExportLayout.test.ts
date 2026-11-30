import { PALETTE } from './constants';
import {
  buildListExportLayout,
  fitTextWidth,
  LIST_EXPORT_A4_PAGE_HEIGHT,
  LIST_EXPORT_GEOMETRY as G,
  LIST_EXPORT_MAX_COLUMNS,
  LIST_MARKER_GLYPHS,
  listExportColumns,
  wrapTextLines,
  type ListExportCard,
  type ListExportLayout,
  type ListTextMeasure,
} from './listExportLayout';
import type { ListKind, TripList, TripListItem, TripListWithItems } from './lists';
import type { Trip } from './types';

/** 10 units per code point for items, 12 for titles: deterministic and easy to reason about. */
const measure: ListTextMeasure = (text, style) => [...text].length * (style === 'title' ? 12 : 10);

const trip: Pick<Trip, 'name' | 'window'> = {
  name: 'רומא',
  window: { startDate: '2027-03-01', startMinute: 600, endDate: '2027-03-05', endMinute: 1200 },
};

let seq = 0;
function list(
  items: { text?: string; checked?: boolean }[] = [],
  overrides: Partial<TripList> = {},
): TripListWithItems {
  seq += 1;
  const id = overrides.id ?? `l${String(seq).padStart(3, '0')}`;
  const kind: ListKind = overrides.kind ?? 'todo';
  return {
    list: {
      id,
      tripId: 't1',
      title: `רשימה ${seq}`,
      kind,
      color: PALETTE[seq % PALETTE.length] as string,
      checkable: kind !== 'notes',
      position: seq,
      ...overrides,
    },
    items: items.map((it, i): TripListItem => ({
      id: `${id}-i${String(i).padStart(3, '0')}`,
      listId: id,
      text: it.text ?? `פריט ${i + 1}`,
      checked: it.checked ?? false,
      position: i + 1,
    })),
  };
}

const n = (count: number) => Array.from({ length: count }, () => ({}));
const allCards = (layout: ListExportLayout) => layout.pages.flatMap((p) => p.cards);
const header = 2 * G.cardPadding + G.titleLineHeight;
const cardHeight = (items: number) =>
  header + G.headerGap + items * G.itemLineHeight + (items - 1) * G.itemGap + G.cardPadding;
const contentTop = G.margin + G.headerHeight;

describe('wrapTextLines / fitTextWidth', () => {
  it('keeps short text on one line', () => {
    expect(wrapTextLines('דרכון ויזה', 200, 3, 'item', measure)).toEqual(['דרכון ויזה']);
  });

  it('wraps at spaces', () => {
    expect(wrapTextLines('aaaa bbbb cccc', 90, 5, 'item', measure)).toEqual(['aaaa bbbb', 'cccc']);
  });

  it('breaks a word longer than a line', () => {
    expect(wrapTextLines('abcdefghij xy', 40, 5, 'item', measure)).toEqual([
      'abcd',
      'efgh',
      'ij',
      'xy',
    ]);
  });

  it('ends the last line with an ellipsis when text remains', () => {
    const lines = wrapTextLines('aaaa bbbb cccc dddd eeee', 90, 2, 'item', measure);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('aaaa bbbb');
    expect(lines[1]?.endsWith('…')).toBe(true);
    expect(measure(lines[1] ?? '', 'item')).toBeLessThanOrEqual(90);
  });

  it('gives no lines for empty text and treats maxLines < 1 as 1', () => {
    expect(wrapTextLines('   ', 100, 3, 'item', measure)).toEqual([]);
    expect(wrapTextLines('aa bb', 20, 0, 'item', measure)).toHaveLength(1);
  });

  it('uses the style when measuring', () => {
    expect(wrapTextLines('aaaa bbbb', 100, 3, 'item', measure)).toHaveLength(1);
    expect(wrapTextLines('aaaa bbbb', 100, 3, 'title', measure)).toHaveLength(2);
  });

  it('fitTextWidth cuts with an ellipsis and keeps fitting text', () => {
    expect(fitTextWidth('abc', 30, 'item', measure)).toBe('abc');
    expect(fitTextWidth('abcdef', 40, 'item', measure)).toBe('abc…');
    expect(fitTextWidth('ab cdef', 40, 'item', measure)).toBe('ab…');
    expect(fitTextWidth('abcdef', 1, 'item', measure)).toBe('a…');
  });
});

describe('listExportColumns', () => {
  it.each([
    [0, undefined, 1],
    [1, undefined, 1],
    [2, undefined, 2],
    [7, undefined, LIST_EXPORT_MAX_COLUMNS],
    [7, 1, 1],
    [1, 2, 2],
    [3, 9, LIST_EXPORT_MAX_COLUMNS],
    [3, 0, 1],
    [3, Number.NaN, 3],
  ])('%d lists, requested %s → %d', (count, requested, expected) => {
    expect(listExportColumns(count, requested)).toBe(expected);
  });
});

describe('buildListExportLayout', () => {
  it('describes the trip header', () => {
    const layout = buildListExportLayout(trip, [list(n(2))], { measureText: measure });
    expect(layout).toMatchObject({
      tripName: 'רומא',
      startDateLabel: '1.3.2027',
      endDateLabel: '5.3.2027',
      dayCount: 5,
      listCount: 1,
      itemCount: 2,
      direction: 'rtl',
      columns: 1,
      paginated: false,
    });
    expect(layout.pages[0]?.header).toEqual({
      x: G.margin,
      y: G.margin,
      width: G.pageWidth - 2 * G.margin,
      height: G.headerHeight,
    });
    expect(layout.pages[0]?.footer).toBeNull();
  });

  it('positions a checklist card in RTL: marker and text from the right edge', () => {
    const layout = buildListExportLayout(
      trip,
      [list([{ text: 'דרכון', checked: true }, { text: 'מטען' }])],
      { measureText: measure },
    );
    const card = layout.pages[0]?.cards[0] as ListExportCard;
    const right = G.pageWidth - G.margin;
    const width = G.pageWidth - 2 * G.margin;
    expect(card).toMatchObject({ x: G.margin, y: contentTop, width, height: cardHeight(2) });
    expect(card.header).toEqual({ x: G.margin, y: contentTop, width, height: header });
    expect(card.titleLines).toEqual([
      {
        text: card.title,
        x: right - G.cardPadding,
        y: contentTop + G.cardPadding,
        height: G.titleLineHeight,
        maxWidth: width - 2 * G.cardPadding - G.progressWidth,
      },
    ]);
    // Unchecked first (display order as in the app).
    expect(card.items.map((i) => [i.lines[0]?.text, i.marker, i.glyph])).toEqual([
      ['מטען', 'unchecked', LIST_MARKER_GLYPHS.unchecked],
      ['דרכון', 'checked', LIST_MARKER_GLYPHS.checked],
    ]);
    const first = card.items[0];
    const itemsTop = contentTop + header + G.headerGap;
    expect(first?.markerBox).toEqual({
      x: right - G.cardPadding - G.markerSize,
      y: itemsTop + (G.itemLineHeight - G.markerSize) / 2,
      width: G.markerSize,
      height: G.markerSize,
    });
    expect(first?.lines[0]).toMatchObject({
      x: right - G.cardPadding - G.markerSize - G.markerGap,
      y: itemsTop,
    });
    expect(card.items[1]?.lines[0]?.y).toBe(itemsTop + G.itemLineHeight + G.itemGap);
    expect(card.progress).toEqual({ checked: 1, total: 2 });
    expect(card.progressBox).toEqual({
      x: G.margin + G.cardPadding,
      y: contentTop + G.cardPadding,
      width: G.progressWidth,
      height: G.titleLineHeight,
    });
    expect(card.emptyLine).toBeNull();
    expect(card).toMatchObject({ continued: false, continues: false });
  });

  it('mirrors positions in LTR', () => {
    const layout = buildListExportLayout(trip, [list(n(1))], {
      measureText: measure,
      direction: 'ltr',
    });
    const card = layout.pages[0]?.cards[0] as ListExportCard;
    expect(card.titleLines[0]?.x).toBe(G.margin + G.cardPadding);
    expect(card.items[0]?.markerBox.x).toBe(G.margin + G.cardPadding);
    expect(card.items[0]?.lines[0]?.x).toBe(G.margin + G.cardPadding + G.markerSize + G.markerGap);
    expect(card.progressBox?.x).toBe(G.pageWidth - G.margin - G.cardPadding - G.progressWidth);
  });

  it('draws bullets and no progress for a list without checkboxes', () => {
    const layout = buildListExportLayout(trip, [list([{}, { checked: true }], { kind: 'notes' })], {
      measureText: measure,
    });
    const card = layout.pages[0]?.cards[0] as ListExportCard;
    expect(card.items.map((i) => i.marker)).toEqual(['bullet', 'bullet']);
    expect(card.progress).toBeNull();
    expect(card.progressBox).toBeNull();
    expect(card.titleLines[0]?.maxWidth).toBe(G.pageWidth - 2 * G.margin - 2 * G.cardPadding);
  });

  it('keeps a line for "no items" in an empty list', () => {
    const layout = buildListExportLayout(trip, [list([])], { measureText: measure });
    const card = layout.pages[0]?.cards[0] as ListExportCard;
    expect(card.items).toEqual([]);
    expect(card.emptyLine).toMatchObject({ y: contentTop + header + G.headerGap });
    expect(card.height).toBe(cardHeight(1));
    expect(card.progress).toEqual({ checked: 0, total: 0 });
  });

  it('wraps long items and titles', () => {
    const title = 'כותרת ארוכה מאוד '.repeat(10);
    const text = 'מילה '.repeat(60).trim(); // 299 code points
    const layout = buildListExportLayout(trip, [list([{ text }], { title })], {
      measureText: measure,
    });
    const card = layout.pages[0]?.cards[0] as ListExportCard;
    expect(card.titleLines).toHaveLength(G.titleMaxLines);
    expect(card.titleLines[1]?.y).toBe(contentTop + G.cardPadding + G.titleLineHeight);
    const lines = card.items[0]?.lines ?? [];
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(measure(line.text, 'item')).toBeLessThanOrEqual(line.maxWidth);
    expect(lines.map((l) => l.text).join(' ')).toBe(text);
    expect(card.header.height).toBe(2 * G.cardPadding + G.titleMaxLines * G.titleLineHeight);
  });

  it('puts lists in columns by position, first column at the right (masonry)', () => {
    const a = list(n(5), { position: 2 });
    const b = list(n(1), { position: 1 });
    const c = list(n(1), { position: 3 });
    const d = list(n(1), { position: 4 });
    const layout = buildListExportLayout(trip, [a, b, c, d], { measureText: measure });
    expect(layout.columns).toBe(3);
    const colW = (G.pageWidth - 2 * G.margin - 2 * G.columnGap) / 3;
    const cards = allCards(layout);
    expect(cards.map((c) => c.listId)).toEqual([b, a, c, d].map((l) => l.list.id));
    expect(cards[0]?.x).toBeCloseTo(G.pageWidth - G.margin - colW);
    expect(cards[0]?.y).toBe(contentTop);
    expect(cards[1]?.x).toBeCloseTo(G.pageWidth - G.margin - 2 * colW - G.columnGap);
    expect(cards[2]).toMatchObject({ x: G.margin, y: contentTop });
    // d goes under the shortest column: b (one item) in column 0, not a (five items).
    expect(cards[3]).toMatchObject({ x: cards[0]?.x, y: contentTop + cardHeight(1) + G.cardGap });
  });

  it('honours a requested column count', () => {
    const layout = buildListExportLayout(trip, [list(n(1)), list(n(1))], {
      measureText: measure,
      columns: 1,
    });
    const [first, second] = allCards(layout);
    expect(second?.x).toBe(first?.x);
    expect(second?.y).toBe(contentTop + cardHeight(1) + G.cardGap);
  });

  it('PNG: one page as tall as the content', () => {
    const layout = buildListExportLayout(trip, [list(n(200))], { measureText: measure });
    expect(layout.pages).toHaveLength(1);
    expect(layout.pages[0]?.height).toBe(contentTop + cardHeight(200) + G.margin);
    expect(layout.pages[0]?.cards[0]?.items).toHaveLength(200);
  });

  it('exports an empty selection as one page without cards', () => {
    const layout = buildListExportLayout(trip, [], { measureText: measure });
    expect(layout.pages).toEqual([
      expect.objectContaining({
        pageNumber: 1,
        pageCount: 1,
        cards: [],
        height: contentTop + G.margin,
      }),
    ]);
  });

  describe('PDF pagination', () => {
    const options = { measureText: measure, pageHeight: LIST_EXPORT_A4_PAGE_HEIGHT };
    const bottom = LIST_EXPORT_A4_PAGE_HEIGHT - G.margin - G.footerHeight;

    it('uses A4 proportions', () => {
      expect(LIST_EXPORT_A4_PAGE_HEIGHT).toBe(1123);
    });

    it('splits a long list between pages, never losing or reordering an item', () => {
      const long = list(Array.from({ length: 120 }, (_, i) => ({ checked: i % 4 === 0 })));
      const layout = buildListExportLayout(trip, [long], options);
      expect(layout.paginated).toBe(true);
      expect(layout.pages.length).toBeGreaterThan(1);
      const cards = allCards(layout);
      const itemIds = cards.flatMap((c) => c.items.map((i) => i.itemId));
      const expected = [
        ...long.items.filter((i) => !i.checked),
        ...long.items.filter((i) => i.checked),
      ].map((i) => i.id);
      expect(itemIds).toEqual(expected);
      cards.forEach((card, i) => {
        expect(card.continued).toBe(i > 0);
        expect(card.continues).toBe(i < cards.length - 1);
        expect(card.y + card.height).toBeLessThanOrEqual(bottom);
        expect(card.progress).toEqual({ checked: 30, total: 120 });
      });
      for (const page of layout.pages) {
        expect(page).toMatchObject({ pageCount: layout.pages.length, height: 1123 });
        expect(page.footer).toEqual({
          x: G.margin,
          y: bottom,
          width: G.pageWidth - 2 * G.margin,
          height: G.footerHeight,
        });
        expect(page.cards[0]?.y).toBe(contentTop);
      }
      expect(layout.pages.map((p) => p.pageNumber)).toEqual(layout.pages.map((_, i) => i + 1));
    });

    it('fills the other columns of a page before starting a new page', () => {
      const lists = [list(n(60)), list(n(1)), list(n(1))];
      const layout = buildListExportLayout(trip, lists, options);
      const first = layout.pages[0]?.cards ?? [];
      // The 60-item list continues under the short lists of columns 1 and 2 of the first page.
      expect(first.filter((c) => c.listId === lists[0]?.list.id).length).toBeGreaterThan(1);
      expect(layout.pages).toHaveLength(1);
    });

    it('moves a list to the next column instead of showing fewer than three items', () => {
      // Two columns; the first nearly full, so only one or two items of the next list would fit.
      const space = bottom - contentTop;
      const fill = Math.floor((space - cardHeight(1)) / (G.itemLineHeight + G.itemGap));
      const tall = list(n(fill));
      const tallHeight = cardHeight(fill);
      const other = list(n(5));
      const third = list(n(10));
      const layout = buildListExportLayout(trip, [tall, other, third], {
        ...options,
        columns: 2,
      });
      expect(tallHeight).toBeLessThanOrEqual(space);
      const cards = allCards(layout);
      const thirdCards = cards.filter((c) => c.listId === third.list.id);
      // `third` goes under `other` (column 1) rather than squeezing under `tall` in column 0.
      expect(thirdCards).toHaveLength(1);
      expect(thirdCards[0]?.x).toBe(cards.find((c) => c.listId === other.list.id)?.x);
    });

    it('continues a list only in a later column of the same page, else on a new page', () => {
      // Columns (RTL, right to left): 0 = medium, 1 = short, 2 = tall. The long list starts in the
      // shortest column (1); column 0 has more room, but it is before where the list began.
      const medium = list(n(5));
      const short = list(n(1));
      const tall = list(n(30));
      const long = list(n(70));
      const layout = buildListExportLayout(trip, [medium, short, tall, long], {
        ...options,
        columns: 3,
      });
      const colW = (G.pageWidth - 2 * G.margin - 2 * G.columnGap) / 3;
      const colX = (i: number) => G.margin + (2 - i) * (colW + G.columnGap);
      const fragments = layout.pages.flatMap((page) =>
        page.cards.filter((c) => c.listId === long.list.id).map((c) => ({ page: page.index, c })),
      );
      expect(fragments.map((f) => f.page)).toEqual([0, 0, 1]);
      expect(fragments[0]?.c.x).toBeCloseTo(colX(1));
      expect(fragments[1]?.c.x).toBeCloseTo(colX(2));
      expect(fragments[2]?.c).toMatchObject({ y: contentTop, continued: true, continues: false });
      expect(fragments.flatMap((f) => f.c.items).map((i) => i.itemId)).toEqual(
        long.items.map((i) => i.id),
      );
    });

    it('starts a new page when every column is full', () => {
      const layout = buildListExportLayout(trip, [list(n(35)), list(n(35)), list(n(10))], {
        ...options,
        columns: 2,
      });
      expect(layout.pages).toHaveLength(2);
      expect(layout.pages[1]?.cards[0]).toMatchObject({ y: contentTop, continued: false });
    });

    it('treats a page too small for the header as no pagination', () => {
      const layout = buildListExportLayout(trip, [list(n(3))], {
        measureText: measure,
        pageHeight: 50,
      });
      expect(layout.paginated).toBe(false);
      expect(layout.pages[0]?.footer).toBeNull();
    });

    it('still places an item taller than a tiny page', () => {
      const layout = buildListExportLayout(trip, [list(n(3))], {
        measureText: measure,
        pageHeight: contentTop + G.footerHeight + G.margin + 40,
      });
      expect(layout.pages).toHaveLength(3);
      expect(allCards(layout).map((c) => c.items.length)).toEqual([1, 1, 1]);
    });

    it('accepts custom geometry', () => {
      const layout = buildListExportLayout(trip, [list(n(1))], {
        measureText: measure,
        geometry: { pageWidth: 400, margin: 10 },
      });
      expect(layout.geometry.pageWidth).toBe(400);
      expect(layout.pages[0]?.cards[0]).toMatchObject({ x: 10, width: 380 });
    });
  });
});
