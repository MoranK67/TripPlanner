import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/components/ui';
import type { TripListWithItems } from '@/domain';
import { ListsExportDialog } from './ListsExportDialog';
import { trip } from './testData';

const renderer = vi.hoisted(() => ({
  renderListsPng: vi.fn(),
  renderListsPdf: vi.fn(),
}));
vi.mock('./renderLists', () => renderer);

const platformMock = vi.hoisted(() => ({ saveFile: vi.fn() }));
vi.mock('@/platform', () => ({ platform: platformMock }));

const pngBlob = new Blob(['png'], { type: 'image/png' });
const pdfBlob = new Blob(['%PDF'], { type: 'application/pdf' });

function entry(id: string, title: string, position: number): TripListWithItems {
  return {
    list: {
      id,
      tripId: 'trip-1',
      title,
      kind: 'todo',
      color: '#FFD6E0',
      checkable: true,
      position,
    },
    items: [{ id: `${id}-1`, listId: id, text: 'פריט', checked: true, position: 1 }],
  };
}

const lists = [entry('a', 'ציוד', 1), entry('b', 'משימות', 2)];
const onClose = vi.fn();

beforeEach(() => {
  renderer.renderListsPng.mockReset().mockResolvedValue(pngBlob);
  renderer.renderListsPdf.mockReset().mockResolvedValue(pdfBlob);
  platformMock.saveFile.mockReset().mockResolvedValue('saved');
  onClose.mockReset();
});

function renderDialog(listId: string | null) {
  render(
    <ToastProvider>
      <ListsExportDialog open onClose={onClose} trip={trip} lists={lists} listId={listId} />
    </ToastProvider>,
  );
  return screen.getByRole('dialog', { name: 'ייצוא רשימות' });
}

describe('ListsExportDialog', () => {
  it('from a list: asks "this list" or "all the lists", and exports this one as PNG', async () => {
    const dialog = renderDialog('a');
    expect(within(dialog).getByRole('radio', { name: /רשימה זו/ })).toBeChecked();
    expect(within(dialog).getByText('שתי רשימות')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'שמירה כתמונה' }));

    await waitFor(() =>
      expect(platformMock.saveFile).toHaveBeenCalledWith(pngBlob, 'רומא - ציוד.png', 'image/png'),
    );
    const [exportTrip, chosen, text] = renderer.renderListsPng.mock.calls[0]!;
    expect(exportTrip).toBe(trip);
    expect(chosen).toEqual([lists[0]]);
    expect(text.subtitle).toBe('1.5.2026 עד 3.5.2026');
    expect(text.progress(7, 12)).toBe('7 מתוך 12');
    expect(text.continued).toBe('(המשך)');
    expect(text.empty).toBe('אין פריטים');
    expect(text.pageOf(2, 3)).toBe('עמוד 2 מתוך 3');
    expect(await screen.findByText('הקובץ נשמר')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalled();
  });

  it('exports all the lists as a PDF', async () => {
    const dialog = renderDialog('a');
    fireEvent.click(within(dialog).getByRole('radio', { name: /כל הרשימות/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'שמירה כ־PDF' }));
    await waitFor(() =>
      expect(platformMock.saveFile).toHaveBeenCalledWith(
        pdfBlob,
        'רומא - רשימות.pdf',
        'application/pdf',
      ),
    );
    expect(renderer.renderListsPdf.mock.calls[0]?.[1]).toEqual(lists);
  });

  it('from the page button: no scope question, all the lists', async () => {
    const dialog = renderDialog(null);
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    expect(within(dialog).getByText('שתי הרשימות של הטיול ייכנסו לקובץ.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'שמירה כתמונה' }));
    await waitFor(() => expect(renderer.renderListsPng).toHaveBeenCalled());
    expect(renderer.renderListsPng.mock.calls[0]?.[1]).toEqual(lists);
  });
});
