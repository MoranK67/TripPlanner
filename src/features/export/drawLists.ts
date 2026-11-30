// Draws one page of the trip-lists export (LIST-5) on a 2D canvas. Every position, wrapped line
// and page break comes from the domain layout (`buildListExportLayout`); this file picks fonts and
// colours and draws. Right-to-left like the app: the layout gives each text line's inline-start
// (right) edge, so text is drawn with `direction = 'rtl'` and `textAlign = 'start'`.

import type {
  ListExportCard,
  ListExportItem,
  ListExportLayout,
  ListExportPage,
  ListExportRect,
  ListMarker,
  ListTextMeasure,
  ListTextStyle,
} from '@/domain';
import { fitText, mixHex, roundRectPath } from './canvasHelpers';
import type { DrawingContext } from './drawTimetable';
import type { ExportTheme } from './theme';

/** Words the list renderer draws; built by the dialog from the i18n strings (`export.lists.*`). */
export interface ListsExportText {
  /** Under the trip name: the dates ("1.5.2026 עד 3.5.2026"). */
  subtitle: string;
  /** "7 מתוך 12" of a checklist. */
  progress(checked: number, total: number): string;
  /** "(המשך)" after the title of a list continued from an earlier column or page. */
  continued: string;
  /** "אין פריטים" in a list without items. */
  empty: string;
  /** "עמוד 2 מתוך 3" in the footer of a paginated (PDF) page. */
  pageOf(page: number, total: number): string;
}

/** Font sizes and weights per text style; the line heights come from the layout geometry. */
export const LIST_FONTS = {
  title: { weight: 600, size: 16 },
  item: { weight: 400, size: 14 },
  progress: { weight: 500, size: 12.5 },
  tripName: { weight: 700, size: 22 },
  subtitle: { weight: 400, size: 13 },
  footer: { weight: 400, size: 12 },
} as const;

const CARD_RADIUS = 14;
/** How much of the panel colour (white) goes into the card body, so the items sit on a lighter tint of the list colour. */
const BODY_TINT = 0.6;
/** Border: the list colour mixed with the block edge colour, as the activity blocks. */
const EDGE_MIX = 0.16;

function fontOf(theme: ExportTheme, weight: number, size: number): string {
  return `${weight} ${size}px ${theme.font}`;
}

/**
 * The layout's text measurer, backed by a canvas context: each style is measured in the font it is
 * drawn with, so the layout wraps text exactly as it will appear.
 */
export function canvasTextMeasure(
  ctx: Pick<CanvasRenderingContext2D, 'measureText' | 'font' | 'direction'>,
  theme: ExportTheme,
): ListTextMeasure {
  ctx.direction = 'rtl';
  return (text: string, style: ListTextStyle) => {
    const f = LIST_FONTS[style];
    ctx.font = fontOf(theme, f.weight, f.size);
    return ctx.measureText(text).width;
  };
}

/** Draws the ☐ / ☑ / • marker of an item as shapes, so it never depends on a symbol font. */
function drawMarker(
  ctx: DrawingContext,
  marker: ListMarker,
  box: ListExportRect,
  theme: ExportTheme,
): void {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  if (marker === 'bullet') {
    const r = Math.max(1.5, box.width / 7);
    ctx.fillStyle = theme.blockInkSoft;
    roundRectPath(ctx, cx - r, cy - r, 2 * r, 2 * r, r);
    ctx.fill();
    return;
  }
  const inset = box.width * 0.1;
  const x = box.x + inset;
  const y = box.y + inset;
  const size = box.width - 2 * inset;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = theme.blockInkSoft;
  if (marker === 'checked') {
    ctx.fillStyle = theme.blockInkSoft;
    roundRectPath(ctx, x, y, size, size, 3);
    ctx.fill();
    // The check mark, in the panel colour on the filled box.
    ctx.strokeStyle = theme.panel;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + size * 0.22, y + size * 0.52);
    ctx.lineTo(x + size * 0.43, y + size * 0.72);
    ctx.lineTo(x + size * 0.78, y + size * 0.3);
    ctx.stroke();
    return;
  }
  ctx.fillStyle = theme.panel;
  roundRectPath(ctx, x, y, size, size, 3);
  ctx.fill();
  roundRectPath(ctx, x, y, size, size, 3);
  ctx.stroke();
}

function drawItem(ctx: DrawingContext, item: ListExportItem, theme: ExportTheme): void {
  drawMarker(ctx, item.marker, item.markerBox, theme);
  const f = LIST_FONTS.item;
  ctx.font = fontOf(theme, f.weight, f.size);
  // Struck through and grey only when the export shows a ticked box, as in the app: a list with
  // its checkboxes turned off shows bullets, even if some items were checked earlier.
  const done = item.marker === 'checked';
  ctx.fillStyle = done ? theme.blockInkSoft : theme.blockInk;
  for (const line of item.lines) {
    const y = line.y + line.height / 2;
    const text = fitText(ctx, line.text, line.maxWidth);
    ctx.fillText(text, line.x, y);
    if (done && text !== '') {
      // Struck through, as in the app. The line starts at the text's inline-start (right) edge.
      const width = ctx.measureText(text).width;
      ctx.strokeStyle = theme.blockInkSoft;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(line.x, y);
      ctx.lineTo(line.x - width, y);
      ctx.stroke();
    }
  }
}

function drawCard(
  ctx: DrawingContext,
  card: ListExportCard,
  text: ListsExportText,
  theme: ExportTheme,
): void {
  // Card body in a light tint of the list colour, with the full colour in the header band.
  ctx.fillStyle = mixHex(card.color, theme.panel, BODY_TINT);
  roundRectPath(ctx, card.x, card.y, card.width, card.height, CARD_RADIUS);
  ctx.fill();
  ctx.save();
  roundRectPath(ctx, card.x, card.y, card.width, card.height, CARD_RADIUS);
  ctx.clip();
  ctx.fillStyle = card.color;
  ctx.fillRect(card.header.x, card.header.y, card.header.width, card.header.height);
  ctx.restore();
  ctx.strokeStyle = mixHex(card.color, theme.blockEdge, EDGE_MIX);
  ctx.lineWidth = 1;
  roundRectPath(ctx, card.x, card.y, card.width, card.height, CARD_RADIUS);
  ctx.stroke();

  ctx.direction = 'rtl';
  ctx.textAlign = 'start';
  ctx.textBaseline = 'middle';

  // Title; a continued fragment says so after the last title line.
  const tf = LIST_FONTS.title;
  ctx.font = fontOf(theme, tf.weight, tf.size);
  ctx.fillStyle = theme.blockInk;
  card.titleLines.forEach((line, index) => {
    const last = index === card.titleLines.length - 1;
    const words = last && card.continued ? `${line.text} ${text.continued}` : line.text;
    ctx.fillText(fitText(ctx, words, line.maxWidth), line.x, line.y + line.height / 2);
  });

  if (card.progress && card.progressBox) {
    const pf = LIST_FONTS.progress;
    const box = card.progressBox;
    ctx.font = fontOf(theme, pf.weight, pf.size);
    ctx.fillStyle = theme.blockInkSoft;
    ctx.textAlign = 'center';
    ctx.fillText(
      fitText(ctx, text.progress(card.progress.checked, card.progress.total), box.width),
      box.x + box.width / 2,
      box.y + box.height / 2,
    );
    ctx.textAlign = 'start';
  }

  for (const item of card.items) drawItem(ctx, item, theme);

  if (card.emptyLine) {
    const f = LIST_FONTS.item;
    const line = card.emptyLine;
    ctx.font = fontOf(theme, f.weight, f.size);
    ctx.fillStyle = theme.blockInkSoft;
    ctx.fillText(fitText(ctx, text.empty, line.maxWidth), line.x, line.y + line.height / 2);
  }
}

/**
 * Draws `page` at the origin of `ctx` (already scaled to CSS pixels; the canvas is
 * `page.width` × `page.height`). The caller loads the fonts first.
 */
export function drawListsPage(
  ctx: DrawingContext,
  layout: ListExportLayout,
  page: ListExportPage,
  text: ListsExportText,
  theme: ExportTheme,
): void {
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, page.width, page.height);

  // Trip name and dates, at the inline start (right) of the header band.
  const { header } = page;
  const right = header.x + header.width;
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = theme.ink;
  ctx.font = fontOf(theme, LIST_FONTS.tripName.weight, LIST_FONTS.tripName.size);
  ctx.fillText(fitText(ctx, layout.tripName, header.width), right, header.y + 24);
  ctx.fillStyle = theme.inkSoft;
  ctx.font = fontOf(theme, LIST_FONTS.subtitle.weight, LIST_FONTS.subtitle.size);
  ctx.fillText(fitText(ctx, text.subtitle, header.width), right, header.y + 46);

  for (const card of page.cards) drawCard(ctx, card, text, theme);

  if (page.footer) {
    const { footer } = page;
    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = theme.inkSoft;
    ctx.font = fontOf(theme, LIST_FONTS.footer.weight, LIST_FONTS.footer.size);
    ctx.fillText(
      text.pageOf(page.pageNumber, page.pageCount),
      footer.x + footer.width / 2,
      footer.y + footer.height / 2,
    );
  }
}
