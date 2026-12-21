import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AppError } from '@/data';
import { PALETTE, type TripListWithItems } from '@/domain';
import { ListsPage } from './ListsPage';
import { makeItem, makeList, notesList, packingList, renderWithLists, trip } from './testData';

const repo = vi.hoisted(() => ({
  listByTrip: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  createItem: vi.fn(),
  updateItem: vi.fn(),
  deleteItem: vi.fn(),
  reorderLists: vi.fn(),
  reorderItems: vi.fn(),
  copy: vi.fn(),
  importMany: vi.fn(),
}));
const tripsRepo = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock('@/data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/data')>();
  return { ...actual, listsRepo: repo, tripsRepo };
});

beforeEach(() => {
  for (const fn of Object.values(repo)) fn.mockReset();
  tripsRepo.list.mockReset().mockResolvedValue([]);
  // Writes never settle unless a test says so: the optimistic state stays on screen.
  for (const fn of [repo.update, repo.updateItem, repo.reorderItems, repo.reorderLists]) {
    fn.mockReturnValue(new Promise(() => {}));
  }
});

function renderPage(lists: TripListWithItems[] | undefined = [packingList(), notesList()]) {
  const result = renderWithLists(<ListsPage trip={trip} />, lists);
  // A refetch returns what the cache holds.
  repo.listByTrip.mockImplementation(async () =>
    result.queryClient.getQueryData(['lists', 'trip', trip.id]),
  );
  return result;
}

function card(title: string) {
  return screen.getByRole('article', { name: title });
}

function openCardMenu(title: string) {
  fireEvent.click(screen.getByRole('button', { name: `פעולות לרשימה ${title}` }));
  return screen.getByRole('menu');
}

describe('empty state', () => {
  it('offers one quick-create button per kind and focuses the new list', async () => {
    renderPage([]);
    expect(screen.getByRole('heading', { name: 'אין עדיין רשימות' })).toBeInTheDocument();
    const quick = screen.getByRole('group', { name: 'יצירה מהירה' });
    expect(
      within(quick)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['📋+ רשימת משימות', '🧳+ ציוד לטיול', '📌+ נקודות חשובות']);

    repo.create.mockResolvedValue(makeList({ id: 'new', title: 'ציוד לטיול' }));
    fireEvent.click(within(quick).getByRole('button', { name: /ציוד לטיול/ }));
    await waitFor(() =>
      expect(repo.create).toHaveBeenCalledWith('trip-1', {
        title: 'ציוד לטיול',
        kind: 'packing',
        color: PALETTE[0],
      }),
    );
    const input = await screen.findByRole('textbox', { name: 'פריט חדש בציוד לטיול' });
    await waitFor(() => expect(input).toHaveFocus());
  });
});

describe('list card', () => {
  it('shows the colour band, kind, progress and real checkboxes, checked last', () => {
    renderPage();
    const packing = card('ציוד');
    expect(within(packing).getByText('ציוד לטיול')).toBeInTheDocument();
    expect(within(packing).getByText('סומנו 1 מתוך 3').closest('[role="status"]')).not.toBeNull();
    const boxes = within(packing).getAllByRole('checkbox');
    expect(boxes.map((b) => b.closest('label')?.textContent)).toEqual(['מטען', 'נעליים', 'דרכון']);
    expect(within(packing).getByRole('checkbox', { name: 'דרכון' })).toBeChecked();
    expect(within(packing).getByText('דרכון')).toHaveClass('line-through');
    expect(packing.querySelector('header')).toHaveStyle({ backgroundColor: '#FFD6E0' });
  });

  it('never clips its menus: the card has no overflow clipping (owner bug 30.11)', () => {
    renderPage();
    const packing = card('ציוד');
    expect(packing.className).not.toMatch(/overflow-(hidden|clip|auto|scroll)/);
    // The colour band rounds its own corners instead.
    expect(packing.querySelector('header')?.className).toMatch(/rounded-t-/);
    const menu = openCardMenu('ציוד');
    expect(packing).toContainElement(menu);
    expect(within(menu).getByRole('menuitem', { name: 'מחיקת הרשימה' })).toBeVisible();
  });

  it('shows bullets and no progress for a list without checkboxes', () => {
    renderPage();
    const notes = card('לזכור');
    expect(within(notes).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(notes).queryByText(/מתוך/)).not.toBeInTheDocument();
    expect(within(notes).getByText('מוזיאונים סגורים ביום שני')).toBeInTheDocument();
  });

  it('checking moves the item last and keeps focus on its checkbox', async () => {
    renderPage();
    const packing = card('ציוד');
    const box = within(packing).getByRole('checkbox', { name: 'מטען' });
    box.focus();
    fireEvent.click(box);
    await waitFor(() => expect(repo.updateItem).toHaveBeenCalledWith('i2', { checked: true }));
    await waitFor(() =>
      expect(
        within(packing)
          .getAllByRole('checkbox')
          .map((b) => b.closest('label')?.textContent),
      ).toEqual(['נעליים', 'דרכון', 'מטען']),
    );
    expect(within(packing).getByRole('checkbox', { name: 'מטען' })).toHaveFocus();
    expect(within(packing).getByText('סומנו 2 מתוך 3')).toBeInTheDocument();
  });

  it('undoes a check the server refuses, with a Hebrew toast', async () => {
    repo.updateItem.mockRejectedValue(new AppError('not_found', { reason: 'list_item' }));
    renderPage();
    const box = within(card('ציוד')).getByRole('checkbox', { name: 'מטען' });
    fireEvent.click(box);
    expect(await screen.findByText('הפריט לא נמצא. ייתכן שהוא נמחק.')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(card('ציוד')).getByRole('checkbox', { name: 'מטען' })).not.toBeChecked(),
    );
  });

  it('turns the checkboxes off from the menu', async () => {
    renderPage();
    const menu = openCardMenu('ציוד');
    const toggle = within(menu).getByRole('menuitemradio', { name: 'עם סימון ✓' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    await waitFor(() => expect(repo.update).toHaveBeenCalledWith('list-1', { checkable: false }));
    await waitFor(() =>
      expect(within(card('ציוד')).queryByRole('checkbox')).not.toBeInTheDocument(),
    );
  });
});

describe('new item', () => {
  it('adds on Enter, clears the field and keeps focus', async () => {
    repo.createItem.mockResolvedValue(makeItem({ id: 'i4', text: 'כובע שמש', position: 4 }));
    renderPage();
    const input = within(card('ציוד')).getByRole('textbox', { name: 'פריט חדש בציוד' });
    input.focus();
    fireEvent.change(input, { target: { value: '  כובע   שמש ' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() =>
      expect(repo.createItem).toHaveBeenCalledWith('list-1', { text: 'כובע שמש' }),
    );
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    expect(await within(card('ציוד')).findByText('כובע שמש')).toBeInTheDocument();
  });

  it('shows a new item as busy and read-only until the server stores it', async () => {
    let store!: (item: ReturnType<typeof makeItem>) => void;
    repo.createItem.mockReturnValue(
      new Promise((resolve) => {
        store = resolve;
      }),
    );
    renderPage();
    const packing = card('ציוד');
    const input = within(packing).getByRole('textbox', { name: 'פריט חדש בציוד' });
    fireEvent.change(input, { target: { value: 'כובע' } });
    fireEvent.submit(input.closest('form')!);

    const box = await within(packing).findByRole('checkbox', { name: 'כובע' });
    const row = box.closest('li')!;
    expect(row).toHaveAttribute('aria-busy', 'true');
    expect(box).toBeDisabled();
    expect(within(row).queryByRole('button', { name: /פעולות/ })).not.toBeInTheDocument();
    await waitFor(() => expect(repo.createItem).toHaveBeenCalled());

    await act(async () => store(makeItem({ id: 'i4', text: 'כובע', position: 4 })));
    const saved = await within(packing).findByRole('button', { name: 'פעולות לפריט כובע' });
    const savedRow = saved.closest('li')!;
    expect(savedRow).not.toHaveAttribute('aria-busy');
    const savedBox = within(savedRow).getByRole('checkbox', { name: 'כובע' });
    expect(savedBox).toBeEnabled();
    fireEvent.click(savedBox);
    await waitFor(() => expect(repo.updateItem).toHaveBeenCalledWith('i4', { checked: true }));
  });

  it('ignores an empty Enter and explains a too-long item', () => {
    renderPage();
    const input = within(card('ציוד')).getByRole('textbox', { name: 'פריט חדש בציוד' });
    fireEvent.submit(input.closest('form')!);
    expect(repo.createItem).not.toHaveBeenCalled();
    expect(input).not.toHaveAttribute('aria-invalid');

    fireEvent.change(input, { target: { value: 'א'.repeat(301) } });
    expect(within(card('ציוד')).getByText('301 / 300')).toBeInTheDocument();
    fireEvent.submit(input.closest('form')!);
    expect(repo.createItem).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(within(card('ציוד')).getByText('אפשר עד 300 תווים')).toBeInTheDocument();
  });
});

describe('item actions', () => {
  it('moves an item down inside its group from the menu', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'פעולות לפריט מטען' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'הזזה למעלה' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'הזזה למטה' }));
    // Position order: the checked דרכון keeps its slot (1), מטען and נעליים swap.
    await waitFor(() =>
      expect(repo.reorderItems).toHaveBeenCalledWith('list-1', ['i1', 'i3', 'i2']),
    );
    await waitFor(() =>
      expect(
        within(card('ציוד'))
          .getAllByRole('checkbox')
          .map((b) => b.closest('label')?.textContent),
      ).toEqual(['נעליים', 'מטען', 'דרכון']),
    );
    expect(await screen.findByText('מטען עבר למקום 2 מתוך 3')).toBeInTheDocument();
  });

  it('moves an item with Alt+ArrowUp', async () => {
    renderPage();
    const box = within(card('ציוד')).getByRole('checkbox', { name: 'נעליים' });
    box.focus();
    fireEvent.keyDown(box, { key: 'ArrowUp', altKey: true });
    await waitFor(() =>
      expect(repo.reorderItems).toHaveBeenCalledWith('list-1', ['i1', 'i3', 'i2']),
    );
  });

  it('leaves Alt+Arrow to the menu when pressed on the item menu button', async () => {
    renderPage();
    const trigger = screen.getByRole('button', { name: 'פעולות לפריט נעליים' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowUp', altKey: true });
    // A reorder would reach the repo after the optimistic step: let it run first.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(repo.reorderItems).not.toHaveBeenCalled();
  });

  it('edits an item inline (Enter saves, focus back on its menu)', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'פעולות לפריט מטען' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'עריכה' }));
    const field = screen.getByRole('textbox', { name: 'עריכת הפריט' });
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: 'מטען נייד' } });
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => expect(repo.updateItem).toHaveBeenCalledWith('i2', { text: 'מטען נייד' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'פעולות לפריט מטען נייד' })).toHaveFocus(),
    );
  });

  it('Esc cancels an inline edit', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'פעולות לפריט מטען' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'עריכה' }));
    const field = screen.getByRole('textbox', { name: 'עריכת הפריט' });
    fireEvent.change(field, { target: { value: 'משהו אחר' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'עריכת הפריט' })).not.toBeInTheDocument();
    expect(repo.updateItem).not.toHaveBeenCalled();
  });

  it('deletes an item', async () => {
    repo.deleteItem.mockReturnValue(new Promise(() => {}));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'פעולות לפריט מטען' }));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'מחיקה' }));
    await waitFor(() => expect(repo.deleteItem).toHaveBeenCalledWith('i2'));
    await waitFor(() => expect(within(card('ציוד')).queryByText('מטען')).not.toBeInTheDocument());
  });
});

describe('list actions', () => {
  it('asks before deleting a list, with Cancel focused', async () => {
    repo.delete.mockResolvedValue(undefined);
    renderPage();
    fireEvent.click(within(openCardMenu('ציוד')).getByRole('menuitem', { name: 'מחיקת הרשימה' }));
    const dialog = screen.getByRole('alertdialog', { name: 'מחיקת רשימה' });
    expect(dialog).toHaveAccessibleDescription(
      'למחוק את הרשימה „ציוד” (3 פריטים)? אי אפשר לבטל את המחיקה.',
    );
    expect(within(dialog).getByRole('button', { name: 'ביטול' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'כן, למחוק' }));
    await waitFor(() => expect(repo.delete).toHaveBeenCalledWith('list-1'));
    await waitFor(() =>
      expect(screen.queryByRole('article', { name: 'ציוד' })).not.toBeInTheDocument(),
    );
    expect(await screen.findByText('הרשימה ציוד נמחקה')).toBeInTheDocument();
  });

  it('moves a list later on the page', async () => {
    renderPage();
    const menu = openCardMenu('ציוד');
    expect(within(menu).getByRole('menuitem', { name: 'הזזה למקום הקודם' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'הזזה למקום הבא' }));
    await waitFor(() =>
      expect(repo.reorderLists).toHaveBeenCalledWith('trip-1', ['list-2', 'list-1']),
    );
    await waitFor(() =>
      expect(screen.getAllByRole('article').map((a) => a.querySelector('h3')?.textContent)).toEqual(
        ['לזכור', 'ציוד'],
      ),
    );
  });

  it('renames a list in the dialog (optimistic)', async () => {
    renderPage();
    fireEvent.click(within(openCardMenu('ציוד')).getByRole('menuitem', { name: 'שינוי שם' }));
    const dialog = screen.getByRole('dialog', { name: 'עריכת הרשימה' });
    const title = within(dialog).getByRole('textbox', { name: 'שם הרשימה' });
    await waitFor(() => expect(title).toHaveFocus());
    fireEvent.change(title, { target: { value: 'ציוד לרומא' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'שמירה' }));
    await waitFor(() =>
      expect(repo.update).toHaveBeenCalledWith('list-1', { title: 'ציוד לרומא' }),
    );
    expect(await screen.findByRole('article', { name: 'ציוד לרומא' })).toBeInTheDocument();
  });

  it('opens the colour choice on the current colour', async () => {
    renderPage();
    fireEvent.click(within(openCardMenu('ציוד')).getByRole('menuitem', { name: 'צבע' }));
    const dialog = screen.getByRole('dialog', { name: 'עריכת הרשימה' });
    const pink = within(dialog).getByRole('radio', { name: 'ורוד' });
    await waitFor(() => expect(pink).toHaveFocus());
    fireEvent.click(within(dialog).getByRole('radio', { name: 'תכלת' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'שמירה' }));
    await waitFor(() => expect(repo.update).toHaveBeenCalledWith('list-1', { color: '#CDE5FF' }));
  });

  it('copies a list to another trip', async () => {
    tripsRepo.list.mockResolvedValue([
      { id: 'trip-1', name: 'רומא', window: trip.window, dayCount: 3 },
      { id: 'trip-2', name: 'פריז', window: trip.window, dayCount: 3 },
    ]);
    repo.copy.mockResolvedValue(makeList({ id: 'copy', tripId: 'trip-2' }));
    renderPage();
    fireEvent.click(
      within(openCardMenu('ציוד')).getByRole('menuitem', { name: 'העתקה לטיול אחר' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'העתקה לטיול אחר' });
    const select = await within(dialog).findByRole('combobox', { name: 'לאיזה טיול?' });
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['פריז']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'העתקה' }));
    await waitFor(() => expect(repo.copy).toHaveBeenCalledWith('list-1', 'trip-2'));
    expect(await screen.findByText('הרשימה „ציוד” הועתקה לטיול „פריז”')).toBeInTheDocument();
  });

  it('creates a list from the dialog, named after its kind when left empty', async () => {
    repo.create.mockResolvedValue(
      makeList({ id: 'list-3', title: 'נקודות חשובות', kind: 'notes', position: 3 }),
    );
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '+ רשימה חדשה' }));
    const dialog = screen.getByRole('dialog', { name: 'רשימה חדשה' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /נקודות חשובות/ }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'יצירת הרשימה' }));
    });
    await waitFor(() =>
      expect(repo.create).toHaveBeenCalledWith('trip-1', {
        title: 'נקודות חשובות',
        kind: 'notes',
        color: PALETTE[2],
      }),
    );
    expect(await screen.findByRole('article', { name: 'נקודות חשובות' })).toBeInTheDocument();
  });

  it('shows the Hebrew limit message when the server refuses a new list', async () => {
    repo.create.mockRejectedValue(new AppError('validation', { reason: 'too_many_lists' }));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '+ רשימה חדשה' }));
    const dialog = screen.getByRole('dialog', { name: 'רשימה חדשה' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'שם הרשימה' }), {
      target: { value: 'עוד' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'יצירת הרשימה' }));
    expect(await within(dialog).findByText('בטיול אפשר עד 30 רשימות.')).toBeInTheDocument();
  });
});
