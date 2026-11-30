import {
  buildListExportLayout,
  LIST_EXPORT_A4_PAGE_HEIGHT,
  type TripListWithItems,
} from '@/domain';
import { canvasTextMeasure, drawListsPage, type ListsExportText } from './drawLists';
import { createMockContext } from './testCanvas';
import { trip } from './testData';
import { testTheme } from './testTheme';

const theme = testTheme();

const text: ListsExportText = {
  subtitle: '1.5.2026 עד 3.5.2026',
  progress: (checked, total) => `${checked} מתוך ${total}`,
  continued: '(המשך)',
  empty: 'אין פריטים',
  pageOf: (page, total) => `עמוד ${page} מתוך ${total}`,
};

function list(
  id: string,
  overrides: Partial<TripListWithItems['list']>,
  items: { text: string; checked?: boolean }[],
): TripListWithItems {
  return {
    list: {
      id,
      tripId: 'trip-1',
      title: `רשימה ${id}`,
      kind: 'todo',
      color: '#FFD6E0',
      checkable: true,
      position: 1,
      ...overrides,
    },
    items: items.map((item, i) => ({
      id: `${id}-${i}`,
      listId: id,
      text: item.text,
      checked: item.checked ?? false,
      position: i + 1,
    })),
  };
}

const packing = list('p', { title: 'ציוד', kind: 'packing' }, [
  { text: 'דרכון', checked: true },
  { text: 'מטען' },
]);
const notes = list(
  'n',
  { title: 'לזכור', kind: 'notes', checkable: false, color: '#CDE5FF', position: 2 },
  [],
);

function layoutFor(lists: TripListWithItems[], pageHeight?: number) {
  const { ctx } = createMockContext();
  return buildListExportLayout(trip, lists, {
    measureText: canvasTextMeasure(ctx, theme),
    pageHeight,
  });
}

describe('canvasTextMeasure', () => {
  it('measures each style in its own font', () => {
    const { ctx } = createMockContext();
    const measure = canvasTextMeasure(ctx, theme);
    expect(measure('אבג', 'title')).toBe(18);
    expect(ctx.font).toContain('600 16px');
    measure('אבג', 'item');
    expect(ctx.font).toContain('400 14px');
  });
});

describe('drawListsPage', () => {
  it('draws the header, cards in the list colours, progress and item texts', () => {
    const layout = layoutFor([packing, notes]);
    const { ctx, texts, rects, fills } = createMockContext();
    const page = layout.pages[0]!;
    drawListsPage(ctx, layout, page, text, theme);

    const words = texts.map((t) => t.text);
    expect(words).toEqual(
      expect.arrayContaining([
        'רומא',
        '1.5.2026 עד 3.5.2026',
        'ציוד',
        '1 מתוך 2',
        'מטען',
        'דרכון',
        'לזכור',
        'אין פריטים',
      ]),
    );
    // Unchecked first, then checked, as in the app.
    expect(words.indexOf('מטען')).toBeLessThan(words.indexOf('דרכון'));
    // The header bands are filled with the list colours.
    expect(rects.map((r) => r.fillStyle.toLowerCase())).toEqual(
      expect.arrayContaining(['#ffd6e0', '#cde5ff']),
    );
    // Card bodies: a light tint of the colour.
    expect(fills.some((f) => f.startsWith('rgb('))).toBe(true);
    // Right-to-left text.
    expect(texts.find((t) => t.text === 'מטען')?.direction).toBe('rtl');
    // No footer on the PNG (one page).
    expect(words.some((w) => w.startsWith('עמוד'))).toBe(false);
    // The checked item is struck through.
    expect(ctx.stroke).toHaveBeenCalled();
  });

  it('never strikes through items of a list with its checkboxes turned off', () => {
    const bullets = list('b', { title: 'הערות', kind: 'notes', checkable: false }, [
      { text: 'סומן פעם', checked: true },
      { text: 'רגיל' },
    ]);
    const layout = layoutFor([bullets]);
    const { ctx, texts } = createMockContext();
    drawListsPage(ctx, layout, layout.pages[0]!, text, theme);
    // `lineTo` draws only check marks and strike-through lines.
    expect(ctx.lineTo).not.toHaveBeenCalled();
    const ink = theme.blockInk;
    expect(texts.find((t) => t.text === 'סומן פעם')?.fillStyle).toBe(ink);
    expect(texts.find((t) => t.text === 'רגיל')?.fillStyle).toBe(ink);
  });

  it('greys and strikes through the ticked items of a checklist only', () => {
    const layout = layoutFor([packing]);
    const { ctx, texts } = createMockContext();
    drawListsPage(ctx, layout, layout.pages[0]!, text, theme);
    expect(texts.find((t) => t.text === 'דרכון')?.fillStyle).toBe(theme.blockInkSoft);
    expect(texts.find((t) => t.text === 'מטען')?.fillStyle).toBe(theme.blockInk);
    // The check mark of דרכון (two segments) and its strike-through line; nothing for מטען.
    expect(ctx.lineTo).toHaveBeenCalledTimes(3);
  });

  it('numbers the pages of a paginated layout and marks continued lists', () => {
    const long = list(
      'l',
      { title: 'ארוכה' },
      Array.from({ length: 140 }, (_, i) => ({ text: `פריט מספר ${i + 1} עם קצת טקסט` })),
    );
    const layout = layoutFor([long], LIST_EXPORT_A4_PAGE_HEIGHT);
    expect(layout.pages.length).toBeGreaterThan(1);
    const all: string[] = [];
    for (const page of layout.pages) {
      const { ctx, texts } = createMockContext();
      drawListsPage(ctx, layout, page, text, theme);
      all.push(...texts.map((t) => t.text));
    }
    expect(all).toContain(`עמוד 1 מתוך ${layout.pages.length}`);
    expect(all).toContain(`עמוד ${layout.pages.length} מתוך ${layout.pages.length}`);
    expect(all.some((w) => w.includes('(המשך)'))).toBe(true);
  });
});
