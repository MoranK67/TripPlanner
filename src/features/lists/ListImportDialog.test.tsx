import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AppError } from '@/data';
import { PALETTE } from '@/domain';
import { ListImportDialog } from './ListImportDialog';
import { renderWithLists, trip } from './testData';

const repo = vi.hoisted(() => ({ listByTrip: vi.fn(), importMany: vi.fn() }));

vi.mock('@/data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/data')>();
  return { ...actual, listsRepo: repo };
});

const onClose = vi.fn();

beforeEach(() => {
  repo.importMany.mockReset();
  repo.listByTrip.mockReset().mockResolvedValue([]);
  onClose.mockReset();
});

function renderDialog(existingListCount = 1) {
  renderWithLists(
    <ListImportDialog open onClose={onClose} trip={trip} existingListCount={existingListCount} />,
    [],
  );
  return screen.getByRole('dialog', { name: 'ייבוא רשימות מ-AI' });
}

const PASTE = [
  'הנה הרשימות שלכם:',
  '# ציוד',
  '- דרכון',
  '- [x] מטען',
  '',
  '# משימות',
  '1. להזמין ביטוח',
  '# ריקה',
].join('\n');

describe('ListImportDialog', () => {
  it('offers the four kinds and copies the AI message', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const dialog = renderDialog();
    const radios = within(dialog).getAllByRole('radio');
    expect(radios.map((r) => r.closest('label')?.textContent)).toEqual([
      'משימות',
      'ציוד לטיול',
      'נקודות חשובות',
      'כמה רשימות',
    ]);
    fireEvent.click(within(dialog).getByRole('radio', { name: 'כמה רשימות' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'העתקת הודעה ל-AI' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0]?.[0]).toContain('רומא');
    expect(writeText.mock.calls[0]?.[0]).toContain('# משימות');
  });

  it('previews the lists with kind, items and colour, and lists the notes in Hebrew', async () => {
    const dialog = renderDialog();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'כמה רשימות' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'התשובה של ה-AI' }), {
      target: { value: PASTE },
    });
    const preview = await within(dialog).findByRole('list', { name: 'הרשימות שזוהו' });
    const rows = within(preview).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('ציוד');
    expect(rows[0]).toHaveTextContent('ציוד לטיול · שני פריטים');
    expect(rows[1]).toHaveTextContent('משימות · פריט אחד');
    expect(within(dialog).getByText('זוהו שתי רשימות, 3 פריטים')).toBeInTheDocument();
    expect(within(dialog).getByText('שורה 1: טקסט שאינו פריט, ולא ייכנס')).toBeInTheDocument();
    expect(
      within(dialog).getByText('שורה 8: כותרת בלי פריטים, ולכן הרשימה הזו לא תיווצר'),
    ).toBeInTheDocument();
    // Default colours continue after the trip's one existing list.
    // Each colour button names its list (several rows have one), then the current colour.
    expect(
      within(rows[0]!).getByRole('button', { name: 'צבע לרשימה ציוד: אפרסק' }),
    ).toBeInTheDocument();
    expect(
      within(rows[1]!).getByRole('button', { name: 'צבע לרשימה משימות: צהוב חמאה' }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'הוספת שתי רשימות' })).toBeEnabled();
  });

  it('imports every list in one call with the chosen colours, then toasts the counts', async () => {
    repo.importMany.mockResolvedValue([
      { list: { id: 'a' }, itemCount: 2 },
      { list: { id: 'b' }, itemCount: 1 },
    ]);
    const dialog = renderDialog();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'כמה רשימות' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'התשובה של ה-AI' }), {
      target: { value: PASTE },
    });
    const preview = await within(dialog).findByRole('list', { name: 'הרשימות שזוהו' });
    fireEvent.click(within(preview).getByRole('button', { name: 'צבע לרשימה משימות: צהוב חמאה' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'תכלת' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'הוספת שתי רשימות' }));

    await waitFor(() => expect(repo.importMany).toHaveBeenCalled());
    expect(repo.importMany).toHaveBeenCalledWith('trip-1', [
      {
        title: 'ציוד',
        kind: 'packing',
        color: PALETTE[1],
        checkable: true,
        items: [
          { text: 'דרכון', checked: false },
          { text: 'מטען', checked: true },
        ],
      },
      {
        title: 'משימות',
        kind: 'todo',
        color: '#CDE5FF',
        checkable: true,
        items: [{ text: 'להזמין ביטוח', checked: false }],
      },
    ]);
    expect(await screen.findByText('נוספו שתי רשימות, 3 פריטים')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalled();
  });

  it('explains a refused import in Hebrew and stays open', async () => {
    repo.importMany.mockRejectedValue(
      new AppError('validation', { reason: 'list:1:too_many_items' }),
    );
    const dialog = renderDialog();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'התשובה של ה-AI' }), {
      target: { value: '- כובע' },
    });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'הוספת רשימה אחת' }));
    expect(
      await within(dialog).findByText(
        'הייבוא לא הצליח, ושום רשימה לא נוספה. ברשימה 1 יש יותר מ־300 פריטים.',
      ),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('after a network error says the lists may be saved and to check before retrying', async () => {
    repo.importMany.mockRejectedValue(new AppError('network', { retryable: false }));
    const dialog = renderDialog();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'התשובה של ה-AI' }), {
      target: { value: '- כובע' },
    });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'הוספת רשימה אחת' }));
    expect(await within(dialog).findByText(/ולבדוק בדף הרשימות/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'ניסיון נוסף' })).not.toBeInTheDocument();
  });

  it('cannot import before anything was found', () => {
    const dialog = renderDialog();
    expect(within(dialog).getByText('אחרי ההדבקה יופיעו כאן הרשימות שזוהו.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'הוספת הרשימות' })).toBeDisabled();
  });
});
