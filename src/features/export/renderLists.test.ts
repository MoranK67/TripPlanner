import type { TripListWithItems } from '@/domain';
import type { ListsExportText } from './drawLists';
import { renderListsPdf, renderListsPng } from './renderLists';
import { createMockContext } from './testCanvas';
import { trip } from './testData';

// `?raw` CSS is empty under Vitest (css: false); use the tokens read from disk.
vi.mock('./theme', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./theme')>();
  const { tokensCss } = await import('./testTheme');
  return { ...actual, exportTheme: () => actual.exportTheme(tokensCss) };
});

interface FakeDoc {
  orientation: string;
  pages: string[];
  images: { x: number; y: number; w: number; h: number }[];
  title?: string;
}
const docs: FakeDoc[] = [];

vi.mock('jspdf', () => ({
  jsPDF: class {
    doc: FakeDoc;
    constructor(options: { orientation: string }) {
      this.doc = { orientation: options.orientation, pages: [options.orientation], images: [] };
      docs.push(this.doc);
    }
    addPage(_format: string, orientation: string) {
      this.doc.pages.push(orientation);
    }
    addImage(_data: string, _type: string, x: number, y: number, w: number, h: number) {
      this.doc.images.push({ x, y, w, h });
    }
    setProperties(props: { title: string }) {
      this.doc.title = props.title;
    }
    output() {
      return new Blob(['%PDF'], { type: 'application/pdf' });
    }
  },
}));

const text: ListsExportText = {
  subtitle: 'תאריכים',
  progress: (c, n) => `${c} מתוך ${n}`,
  continued: '(המשך)',
  empty: 'אין פריטים',
  pageOf: (p, n) => `עמוד ${p} מתוך ${n}`,
};

function longList(count: number): TripListWithItems {
  return {
    list: {
      id: 'l',
      tripId: 'trip-1',
      title: 'ציוד',
      kind: 'packing',
      color: '#FFD6E0',
      checkable: true,
      position: 1,
    },
    items: Array.from({ length: count }, (_, i) => ({
      id: `i${i}`,
      listId: 'l',
      text: `פריט ${i + 1}`,
      checked: false,
      position: i + 1,
    })),
  };
}

let contexts: ReturnType<typeof createMockContext>[] = [];

beforeEach(() => {
  docs.length = 0;
  contexts = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const mock = createMockContext();
    contexts.push(mock);
    return mock.ctx;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AA');
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (callback) {
    callback(new Blob(['png'], { type: 'image/png' }));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('renderListsPng', () => {
  it('draws one tall page with every list', async () => {
    const blob = await renderListsPng(trip, [longList(80)], text);
    expect(blob.type).toBe('image/png');
    // One measuring context, one drawing context.
    expect(contexts).toHaveLength(2);
    const drawn = contexts[1]!.texts.map((t) => t.text);
    expect(drawn).toContain('פריט 80');
    expect(drawn.some((t) => t.startsWith('עמוד'))).toBe(false);
  });
});

describe('renderListsPdf', () => {
  it('paginates on A4 portrait pages that fill the page', async () => {
    const blob = await renderListsPdf(trip, [longList(250)], text);
    expect(blob.type).toBe('application/pdf');
    const [doc] = docs;
    expect(doc?.orientation).toBe('portrait');
    expect(doc!.pages.length).toBeGreaterThan(1);
    expect(doc!.images).toHaveLength(doc!.pages.length);
    expect(doc!.images[0]).toMatchObject({ y: 0 });
    expect(doc!.images[0]!.w).toBeCloseTo(210, 0);
    expect(doc?.title).toBe('רומא');
  });
});
