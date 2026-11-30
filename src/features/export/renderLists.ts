// PNG / PDF files of trip lists (LIST-5). Loaded on demand by the lists export dialog
// (`import('./renderLists')`), like the timetable renderer (NFR-4). The layout is built here, after
// the fonts are loaded, because list cards wrap text: the layout measures with the same canvas
// fonts the pages are drawn with. The PDF goes the timetable's way: every page is drawn on a
// canvas (the browser lays out the Hebrew) and embedded as an image with `fitOnA4` + jsPDF.

import {
  buildListExportLayout,
  fitOnA4,
  LIST_EXPORT_A4_PAGE_HEIGHT,
  type ListExportLayout,
  type ListExportPage,
  type Trip,
  type TripListWithItems,
} from '@/domain';
import { canvasScale } from './canvasHelpers';
import { canvasTextMeasure, drawListsPage, type ListsExportText } from './drawLists';
import {
  canvasToBlob,
  loadExportFonts,
  nextFrame,
  PDF_IMAGE_QUALITY,
  PDF_IMAGE_TYPE,
  release,
} from './renderExport';
import { exportTheme, type ExportTheme } from './theme';

export type { ListsExportText } from './drawLists';

/** The page already has its own margins, so the PDF image fills the A4 page. */
const PDF_MARGIN_MM = 0;

type ExportTrip = Pick<Trip, 'name' | 'window'>;

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('[export] canvas 2D context is not available');
  return ctx;
}

/** The lists layout, measured with the export fonts. `paginated`: A4 pages for the PDF. */
export function measureListsLayout(
  trip: ExportTrip,
  lists: readonly TripListWithItems[],
  paginated: boolean,
  theme: ExportTheme,
): ListExportLayout {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  try {
    const measureText = canvasTextMeasure(context2d(canvas), theme);
    return buildListExportLayout(trip, lists, {
      measureText,
      pageHeight: paginated ? LIST_EXPORT_A4_PAGE_HEIGHT : undefined,
    });
  } finally {
    release(canvas);
  }
}

/** Draws one page on a new canvas sized for the device scale. */
export function renderListsPageCanvas(
  layout: ListExportLayout,
  page: ListExportPage,
  text: ListsExportText,
  theme: ExportTheme,
): HTMLCanvasElement {
  const scale = canvasScale(page.width, page.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(page.width * scale));
  canvas.height = Math.max(1, Math.floor(page.height * scale));
  const ctx = context2d(canvas);
  ctx.scale(scale, scale);
  drawListsPage(ctx, layout, page, text, theme);
  return canvas;
}

/** One PNG with every chosen list: a single page as tall as its content. */
export async function renderListsPng(
  trip: ExportTrip,
  lists: readonly TripListWithItems[],
  text: ListsExportText,
): Promise<Blob> {
  const theme = exportTheme();
  await loadExportFonts(theme);
  await nextFrame();
  const layout = measureListsLayout(trip, lists, false, theme);
  const [page] = layout.pages;
  if (!page) throw new Error('[export] nothing to export');
  const canvas = renderListsPageCanvas(layout, page, text, theme);
  try {
    return await canvasToBlob(canvas, 'image/png');
  } finally {
    release(canvas);
  }
}

/** An A4 portrait PDF: the layout paginates, a long list continues on the next column / page. */
export async function renderListsPdf(
  trip: ExportTrip,
  lists: readonly TripListWithItems[],
  text: ListsExportText,
): Promise<Blob> {
  const theme = exportTheme();
  const [{ jsPDF }] = await Promise.all([import('jspdf'), loadExportFonts(theme)]);
  const layout = measureListsLayout(trip, lists, true, theme);
  if (layout.pages.length === 0) throw new Error('[export] nothing to export');

  let doc: InstanceType<typeof jsPDF> | null = null;
  for (const page of layout.pages) {
    await nextFrame();
    const place = fitOnA4(page.width, page.height, PDF_MARGIN_MM);
    if (!doc) {
      doc = new jsPDF({ orientation: place.orientation, unit: 'mm', format: 'a4', compress: true });
    } else {
      doc.addPage('a4', place.orientation);
    }
    const canvas = renderListsPageCanvas(layout, page, text, theme);
    try {
      const image = canvas.toDataURL(PDF_IMAGE_TYPE, PDF_IMAGE_QUALITY);
      doc.addImage(image, 'JPEG', place.x, place.y, place.width, place.height);
    } finally {
      release(canvas);
    }
  }
  if (!doc) throw new Error('[export] nothing to export');
  doc.setProperties({ title: layout.tripName });
  return doc.output('blob');
}
