// Export layout of trip lists (LIST-5, docs/specs/trip-lists.md). Turns a trip and one or all of
// its lists into a renderer-agnostic description: pages of positioned cards (masonry columns), each
// with its colour header band, wrapped title lines, the ☐ / ☑ / • marker boxes and wrapped item
// lines. The PNG is one page as tall as its content; the PDF paginates at a fixed page height and
// splits a long list between columns and pages (`continued` / `continues`).
//
// Unlike the timetable layout (`exportLayout.ts`, row units), list cards depend on how text
// wraps, so geometry is in layout units (CSS pixels at scale 1) and the caller passes a text
// measurer (the canvas `measureText` in the app, any pure function in tests). Coordinates are
// physical: with `direction: 'rtl'` (default) the first column is on the right and every text
// line's `x` is its inline-start edge (right edge), so the renderer draws with
// `direction = 'rtl'` and `textAlign = 'start'`.
//
// Language: words such as "עמוד X מתוך Y", "7 מתוך 12", "המשך" or "אין פריטים" belong to i18n, so
// the model exposes the numbers and flags instead.

import {
  orderListItems,
  orderLists,
  listProgress,
  type ListKind,
  type TripListWithItems,
} from './lists';
import { formatNumericDate, tripDayCount } from './time';
import type { HexColor, Trip } from './types';

// --- Constants -----------------------------------------------------------------------------

/** Text styles the measurer is asked about (the renderer maps them to fonts). */
export type ListTextStyle = 'title' | 'item';

/** Width of `text` in layout units when drawn in `style`. Must be deterministic. */
export type ListTextMeasure = (text: string, style: ListTextStyle) => number;

/** Layout constants, in layout units (CSS px). */
export interface ListExportGeometry {
  pageWidth: number;
  /** Outer page margin on every side. */
  margin: number;
  /** Trip name + dates band at the top of every page. */
  headerHeight: number;
  /** Page-number band at the bottom of every paginated (PDF) page. */
  footerHeight: number;
  columnGap: number;
  /** Vertical gap between cards in a column. */
  cardGap: number;
  /** Inner padding of a card and of its header band. */
  cardPadding: number;
  titleLineHeight: number;
  titleMaxLines: number;
  /** Width kept free beside the title for the "7 מתוך 12" progress of a checklist. */
  progressWidth: number;
  /** Gap between the header band and the first item. */
  headerGap: number;
  itemLineHeight: number;
  /** Gap between two items. */
  itemGap: number;
  itemMaxLines: number;
  /** Side of the ☐ / ☑ / • marker box. */
  markerSize: number;
  /** Gap between the marker and the item text. */
  markerGap: number;
}

/** Default geometry: an A4 portrait page at 96 dpi is 794 × 1123 units. */
export const LIST_EXPORT_GEOMETRY: Readonly<ListExportGeometry> = {
  pageWidth: 794,
  margin: 32,
  headerHeight: 64,
  footerHeight: 28,
  columnGap: 16,
  cardGap: 16,
  cardPadding: 12,
  titleLineHeight: 22,
  titleMaxLines: 2,
  progressWidth: 72,
  headerGap: 8,
  itemLineHeight: 20,
  itemGap: 4,
  itemMaxLines: 8,
  markerSize: 16,
  markerGap: 8,
};

/** Page height for the PDF (A4 portrait at the default page width). */
export const LIST_EXPORT_A4_PAGE_HEIGHT = Math.round((LIST_EXPORT_GEOMETRY.pageWidth * 297) / 210);

/** Most card columns on a page. */
export const LIST_EXPORT_MAX_COLUMNS = 3;

/** A card is split only if at least this many items fit (or all the remaining ones). */
const MIN_SPLIT_ITEMS = 3;

/** The marker drawn before an item, as in the app. */
export type ListMarker = 'unchecked' | 'checked' | 'bullet';

export const LIST_MARKER_GLYPHS: Readonly<Record<ListMarker, string>> = {
  unchecked: '☐',
  checked: '☑',
  bullet: '•',
};

const ELLIPSIS = '…';

// --- Types ---------------------------------------------------------------------------------

export interface ListExportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One line of text. `x` is the inline-start edge (right edge in RTL); `y` the top of the line. */
export interface ListExportLine {
  text: string;
  x: number;
  y: number;
  /** Line height (draw with a middle baseline at `y + height / 2`). */
  height: number;
  /** Width available to the line; the text was wrapped to fit it. */
  maxWidth: number;
}

export interface ListExportItem {
  itemId: string;
  checked: boolean;
  marker: ListMarker;
  /** The marker glyph (`LIST_MARKER_GLYPHS[marker]`). */
  glyph: string;
  /** Square box of the marker, on the item's first line, at the inline-start side. */
  markerBox: ListExportRect;
  lines: ListExportLine[];
}

/** One card (or a fragment of a list split between columns / pages). */
export interface ListExportCard extends ListExportRect {
  listId: string;
  title: string;
  kind: ListKind;
  color: HexColor;
  checkable: boolean;
  /** Coloured header band at the top of the card (same x and width as the card). */
  header: ListExportRect;
  titleLines: ListExportLine[];
  /**
   * "7 מתוך 12" of a checklist (whole list, on every fragment), `null` for lists without
   * checkboxes. Drawn in `progressBox`, at the inline-end side of the header.
   */
  progress: { checked: number; total: number } | null;
  progressBox: ListExportRect | null;
  /** This fragment continues a list begun in an earlier column or page ("(המשך)"). */
  continued: boolean;
  /** The list goes on in a later column or page. */
  continues: boolean;
  items: ListExportItem[];
  /** The list has no items; draw the "no items" text in `emptyLine`. */
  emptyLine: ListExportLine | null;
}

export interface ListExportPage {
  /** 0-based page index. */
  index: number;
  /** 1-based page number for "עמוד X מתוך Y". */
  pageNumber: number;
  pageCount: number;
  width: number;
  height: number;
  /** Trip name + dates band. */
  header: ListExportRect;
  /** Page-number band (paginated layouts only). */
  footer: ListExportRect | null;
  /** Cards in drawing order (list order, fragments in order). */
  cards: ListExportCard[];
}

export interface ListExportLayout {
  tripName: string;
  /** `D.M.YYYY`; the renderer joins them with the i18n word for "until". */
  startDateLabel: string;
  endDateLabel: string;
  dayCount: number;
  listCount: number;
  itemCount: number;
  direction: 'rtl' | 'ltr';
  columns: number;
  /** PDF: fixed-height pages; PNG: one page as tall as the content. */
  paginated: boolean;
  geometry: ListExportGeometry;
  /** At least one page. */
  pages: ListExportPage[];
}

export interface ListExportOptions {
  measureText: ListTextMeasure;
  /**
   * Page height for the PDF (e.g. `LIST_EXPORT_A4_PAGE_HEIGHT`). Omit for the PNG: one page as
   * tall as its content. Values that cannot hold the header are treated as omitted.
   */
  pageHeight?: number;
  /** Card columns (1..LIST_EXPORT_MAX_COLUMNS). Default: one per list, at most the maximum. */
  columns?: number;
  direction?: 'rtl' | 'ltr';
  geometry?: Partial<ListExportGeometry>;
}

// --- Text wrapping -------------------------------------------------------------------------

/** `text` cut with an ellipsis so it fits `maxWidth` (code points, never splits a surrogate pair). */
export function fitTextWidth(
  text: string,
  maxWidth: number,
  style: ListTextStyle,
  measure: ListTextMeasure,
): string {
  if (measure(text, style) <= maxWidth) return text;
  const chars = Array.from(text);
  while (chars.length > 1 && measure(chars.join('').trimEnd() + ELLIPSIS, style) > maxWidth) {
    chars.pop();
  }
  return chars.join('').trimEnd() + ELLIPSIS;
}

/** Splits a word wider than `maxWidth` into pieces that fit (at least one code point each). */
function breakWord(
  word: string,
  maxWidth: number,
  style: ListTextStyle,
  measure: ListTextMeasure,
): string[] {
  const pieces: string[] = [];
  let piece = '';
  for (const ch of Array.from(word)) {
    if (piece !== '' && measure(piece + ch, style) > maxWidth) {
      pieces.push(piece);
      piece = ch;
    } else piece += ch;
  }
  if (piece !== '') pieces.push(piece);
  return pieces;
}

/**
 * Word-wraps `text` into at most `maxLines` lines of `maxWidth`. Words wider than a line are
 * broken; when text remains after the last line, that line ends with an ellipsis. Empty text
 * gives no lines.
 */
export function wrapTextLines(
  text: string,
  maxWidth: number,
  maxLines: number,
  style: ListTextStyle,
  measure: ListTextMeasure,
): string[] {
  const words = text
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => (measure(w, style) > maxWidth ? breakWord(w, maxWidth, style, measure) : [w]));
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (!line || measure(candidate, style) <= maxWidth) line = candidate;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  const limit = Math.max(1, Math.floor(maxLines));
  if (lines.length <= limit) return lines;
  const cut = lines.slice(0, limit);
  cut[limit - 1] = fitTextWidth(`${cut[limit - 1] ?? ''}${ELLIPSIS}`, maxWidth, style, measure);
  return cut;
}

// --- Measuring cards -----------------------------------------------------------------------

interface MeasuredItem {
  itemId: string;
  checked: boolean;
  marker: ListMarker;
  lines: string[];
  height: number;
}

interface MeasuredList {
  listId: string;
  title: string;
  kind: ListKind;
  color: HexColor;
  checkable: boolean;
  progress: { checked: number; total: number } | null;
  titleLines: string[];
  /** Height of the coloured header band. */
  headerHeight: number;
  items: MeasuredItem[];
}

function measureList(
  entry: TripListWithItems,
  columnWidth: number,
  g: ListExportGeometry,
  measure: ListTextMeasure,
): MeasuredList {
  const { list } = entry;
  const inner = Math.max(1, columnWidth - 2 * g.cardPadding);
  const titleWidth = Math.max(1, list.checkable ? inner - g.progressWidth : inner);
  const titleLines = wrapTextLines(list.title, titleWidth, g.titleMaxLines, 'title', measure);
  const shownTitle = titleLines.length > 0 ? titleLines : [''];
  const textWidth = Math.max(1, inner - g.markerSize - g.markerGap);
  const items = orderListItems(entry.items, list.checkable).map((item): MeasuredItem => {
    const lines = wrapTextLines(item.text, textWidth, g.itemMaxLines, 'item', measure);
    const shown = lines.length > 0 ? lines : [''];
    return {
      itemId: item.id,
      checked: item.checked,
      marker: list.checkable ? (item.checked ? 'checked' : 'unchecked') : 'bullet',
      lines: shown,
      height: shown.length * g.itemLineHeight,
    };
  });
  return {
    listId: list.id,
    title: list.title,
    kind: list.kind,
    color: list.color,
    checkable: list.checkable,
    progress: list.checkable ? listProgress(entry.items) : null,
    titleLines: shownTitle,
    headerHeight: 2 * g.cardPadding + shownTitle.length * g.titleLineHeight,
    items,
  };
}

/** Height of a card fragment with `items` (an empty array = the "no items" line). */
function fragmentHeight(list: MeasuredList, items: readonly MeasuredItem[], g: ListExportGeometry) {
  const body =
    items.length === 0
      ? g.itemLineHeight
      : items.reduce((sum, i) => sum + i.height, 0) + (items.length - 1) * g.itemGap;
  return list.headerHeight + g.headerGap + body + g.cardPadding;
}

/** How many of `items` fit in `available` height (at least 0). */
function fittingItems(
  list: MeasuredList,
  items: readonly MeasuredItem[],
  available: number,
  g: ListExportGeometry,
): number {
  let height = list.headerHeight + g.headerGap + g.cardPadding;
  let count = 0;
  for (const item of items) {
    height += item.height + (count > 0 ? g.itemGap : 0);
    if (height > available) break;
    count += 1;
  }
  return count;
}

// --- Building cards ------------------------------------------------------------------------

interface Frame {
  /** Physical left edge of the column. */
  left: number;
  width: number;
  rtl: boolean;
}

/** Physical left x of a box of `width` that starts `offset` from the column's inline-start edge. */
function leftOf(frame: Frame, offset: number, width: number): number {
  return frame.rtl ? frame.left + (frame.width - offset - width) : frame.left + offset;
}

/** Physical x of the point `offset` from the column's inline-start edge. */
function edgeAt(frame: Frame, offset: number): number {
  return frame.rtl ? frame.left + (frame.width - offset) : frame.left + offset;
}

function buildCard(
  list: MeasuredList,
  items: readonly MeasuredItem[],
  frame: Frame,
  width: number,
  top: number,
  flags: { continued: boolean; continues: boolean },
  g: ListExportGeometry,
): ListExportCard {
  const inner = Math.max(1, width - 2 * g.cardPadding);
  const titleWidth = Math.max(1, list.checkable ? inner - g.progressWidth : inner);
  const titleLines = list.titleLines.map((text, i) => ({
    text,
    x: edgeAt(frame, g.cardPadding),
    y: top + g.cardPadding + i * g.titleLineHeight,
    height: g.titleLineHeight,
    maxWidth: titleWidth,
  }));
  const textOffset = g.cardPadding + g.markerSize + g.markerGap;
  const textWidth = Math.max(1, inner - g.markerSize - g.markerGap);
  let y = top + list.headerHeight + g.headerGap;
  const placed = items.map((item, index): ListExportItem => {
    if (index > 0) y += g.itemGap;
    const itemTop = y;
    y += item.height;
    return {
      itemId: item.itemId,
      checked: item.checked,
      marker: item.marker,
      glyph: LIST_MARKER_GLYPHS[item.marker],
      markerBox: {
        x: leftOf(frame, g.cardPadding, g.markerSize),
        y: itemTop + (g.itemLineHeight - g.markerSize) / 2,
        width: g.markerSize,
        height: g.markerSize,
      },
      lines: item.lines.map((text, i) => ({
        text,
        x: edgeAt(frame, textOffset),
        y: itemTop + i * g.itemLineHeight,
        height: g.itemLineHeight,
        maxWidth: textWidth,
      })),
    };
  });
  const left = leftOf(frame, 0, width);
  return {
    listId: list.listId,
    title: list.title,
    kind: list.kind,
    color: list.color,
    checkable: list.checkable,
    x: left,
    y: top,
    width,
    height: fragmentHeight(list, items, g),
    header: { x: left, y: top, width, height: list.headerHeight },
    titleLines,
    progress: list.progress,
    progressBox: list.progress
      ? {
          x: leftOf(frame, width - g.cardPadding - g.progressWidth, g.progressWidth),
          y: top + g.cardPadding,
          width: g.progressWidth,
          height: g.titleLineHeight,
        }
      : null,
    continued: flags.continued,
    continues: flags.continues,
    items: placed,
    emptyLine:
      items.length === 0
        ? {
            text: '',
            x: edgeAt(frame, g.cardPadding),
            y: top + list.headerHeight + g.headerGap,
            height: g.itemLineHeight,
            maxWidth: inner,
          }
        : null,
  };
}

// --- Layout --------------------------------------------------------------------------------

/** Column count for `listCount` lists: the requested value or one per list, 1..max. */
export function listExportColumns(listCount: number, requested?: number): number {
  const wanted =
    requested !== undefined && Number.isFinite(requested) ? Math.floor(requested) : listCount;
  return Math.min(LIST_EXPORT_MAX_COLUMNS, Math.max(1, wanted));
}

/**
 * Builds the export layout of `lists` (one list, or all the trip's lists) for the PNG or the PDF
 * (LIST-5). Lists are drawn in page order (`position`), items in display order (unchecked, then
 * checked, as in the app). Cards go into the shortest column (masonry), first column at the
 * inline start. With `pageHeight`, a list that does not fit is split between columns and pages,
 * never inside an item; a card that would show fewer than three items goes to the next column.
 * A continuation only goes to a later column of the same page, otherwise to a new page.
 */
export function buildListExportLayout(
  trip: Pick<Trip, 'name' | 'window'>,
  lists: readonly TripListWithItems[],
  options: ListExportOptions,
): ListExportLayout {
  const g: ListExportGeometry = { ...LIST_EXPORT_GEOMETRY, ...options.geometry };
  const direction = options.direction ?? 'rtl';
  const ordered = orderLists(
    lists.map((l) => ({ ...l, id: l.list.id, position: l.list.position })),
  );
  const columns = listExportColumns(ordered.length, options.columns);
  const columnWidth = Math.max(
    1,
    (g.pageWidth - 2 * g.margin - (columns - 1) * g.columnGap) / columns,
  );
  const contentTop = g.margin + g.headerHeight;
  const minPage = contentTop + g.footerHeight + g.margin + 1;
  const paginated =
    options.pageHeight !== undefined &&
    Number.isFinite(options.pageHeight) &&
    options.pageHeight >= minPage;
  const pageHeight = paginated ? (options.pageHeight ?? 0) : 0;
  const contentBottom = paginated ? pageHeight - g.margin - g.footerHeight : Infinity;

  const frameOf = (column: number): Frame => {
    // Physical left edge; in RTL the first column is the rightmost one.
    const physical = direction === 'rtl' ? columns - 1 - column : column;
    const left = g.margin + physical * (columnWidth + g.columnGap);
    return { left, width: columnWidth, rtl: direction === 'rtl' };
  };

  const pagesCards: ListExportCard[][] = [[]];
  let colY: number[] = Array.from({ length: columns }, () => contentTop);
  const newPage = () => {
    pagesCards.push([]);
    colY = colY.map(() => contentTop);
  };
  /** The shortest column from index `from` on (ties: the first), or -1 when there is none. */
  const shortest = (from: number) => {
    let best = -1;
    for (let i = from; i < colY.length; i += 1) {
      if (best < 0 || (colY[i] ?? Infinity) < (colY[best] ?? Infinity)) best = i;
    }
    return best;
  };

  for (const entry of ordered) {
    const list = measureList(entry, columnWidth, g, options.measureText);
    let rest = list.items;
    let continued = false;
    // A continuation goes on in a later column of the same page (reading order), else on a new
    // page; never back into a column before (to the right of, in RTL) where the list began.
    let from = 0;
    for (;;) {
      const c = shortest(from);
      const top = c < 0 ? contentBottom : (colY[c] ?? contentTop);
      if (top >= contentBottom) {
        newPage();
        from = 0;
        continue;
      }
      const columnEmpty = top === contentTop;
      const whole = fragmentHeight(list, rest, g);
      let take = rest.length;
      if (top + whole > contentBottom) {
        const fit = fittingItems(list, rest, contentBottom - top, g);
        const enough = rest.length > 0 && fit >= Math.min(MIN_SPLIT_ITEMS, rest.length);
        if (!enough && !columnEmpty) {
          colY[c] = contentBottom; // column full; try the next one (or a new page)
          continue;
        }
        // An empty column takes at least one item, even if it overflows a tiny page.
        take = Math.max(fit, Math.min(1, rest.length));
      }
      const part = rest.slice(0, take);
      rest = rest.slice(take);
      const card = buildCard(
        list,
        part,
        frameOf(c),
        columnWidth,
        top,
        { continued, continues: rest.length > 0 },
        g,
      );
      pagesCards[pagesCards.length - 1]?.push(card);
      colY[c] = top + card.height + g.cardGap;
      continued = true;
      from = c + 1;
      if (rest.length === 0) break;
    }
  }

  const pageCount = pagesCards.length;
  const contentEnd = (cards: readonly ListExportCard[]) =>
    cards.reduce((end, card) => Math.max(end, card.y + card.height), contentTop);
  const pages: ListExportPage[] = pagesCards.map((cards, index) => {
    const height = paginated ? pageHeight : contentEnd(cards) + g.margin;
    return {
      index,
      pageNumber: index + 1,
      pageCount,
      width: g.pageWidth,
      height,
      header: {
        x: g.margin,
        y: g.margin,
        width: g.pageWidth - 2 * g.margin,
        height: g.headerHeight,
      },
      footer: paginated
        ? {
            x: g.margin,
            y: pageHeight - g.margin - g.footerHeight,
            width: g.pageWidth - 2 * g.margin,
            height: g.footerHeight,
          }
        : null,
      cards,
    };
  });

  return {
    tripName: trip.name,
    startDateLabel: formatNumericDate(trip.window.startDate),
    endDateLabel: formatNumericDate(trip.window.endDate),
    dayCount: tripDayCount(trip.window),
    listCount: ordered.length,
    itemCount: ordered.reduce((sum, l) => sum + l.items.length, 0),
    direction,
    columns,
    paginated,
    geometry: g,
    pages,
  };
}
