// LIST-7: trip lists (to-do, packing, important notes) on desktop and phone.
// Spec: docs/specs/trip-lists.md (LIST-4 UI, LIST-5 export, LIST-6 backup, LIST-8 AI import).

import type { BrowserContext, Locator, Page, Route } from '@playwright/test';
import { FAKE_SUPABASE_URL, rest } from './fake-backend/server';
import type { TripRow } from './fake-backend/db';
import { expectNoA11yViolations } from './support/axe';
import { expect, test, toast } from './support/fixtures';
import { t } from './support/i18n';
import { clickHeaderAction, isPhone, pickColor } from './support/pages';
import { captureShares, saveFileFrom, savedToastKey } from './support/savedFiles';
import { TRIPS } from '../fixtures/testData';

const PALETTE_BY_NAME = {
  pink: '#FFD6E0',
  mint: '#D6F2C9',
  lavender: '#DAD4FA',
} as const;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function listsPath(trip: TripRow): string {
  return `/trips/${trip.id}/lists`;
}

async function openLists(page: Page, trip: TripRow): Promise<void> {
  await page.goto(listsPath(trip));
  await expect(
    page.getByRole('heading', { level: 2, name: new RegExp(`^${t('lists.title')}`) }),
  ).toBeVisible();
}

/** A list card: an `article` named by the list title. */
function card(page: Page, title: string): Locator {
  return page.getByRole('article', { name: title, exact: true });
}

/** The list titles in page order. */
function cardTitles(page: Page): Locator {
  return page.getByRole('article').getByRole('heading', { level: 3 });
}

/** Opens a list's "⋯" menu and selects an action (a menuitem, or the "עם סימון ✓" radio). */
async function listAction(page: Page, title: string, action: string): Promise<void> {
  const label = t('lists.card.menu', { title });
  await card(page, title).getByRole('button', { name: label, exact: true }).click();
  const menu = page.getByRole('menu', { name: label, exact: true });
  await menu
    .getByRole(action === t('lists.card.checkable') ? 'menuitemradio' : 'menuitem', {
      name: action,
      exact: true,
    })
    .click();
  await expect(menu).toBeHidden();
}

/** Opens an item's "⋯" menu and selects an action. */
async function itemAction(list: Locator, text: string, action: string): Promise<void> {
  const label = t('lists.items.menu', { text });
  await list.getByRole('button', { name: label, exact: true }).click();
  await list
    .page()
    .getByRole('menu', { name: label, exact: true })
    .getByRole('menuitem', {
      name: action,
      exact: true,
    })
    .click();
}

const ITEM_MENU_PREFIX = t('lists.items.menu', { text: '' });

/** The item texts of a card, in the order shown (from each item's "⋯" menu name). */
function itemTexts(list: Locator): Promise<string[]> {
  return list
    .getByRole('button', { name: new RegExp(`^${escapeRegExp(ITEM_MENU_PREFIX)}`) })
    .evaluateAll(
      (buttons, prefix) =>
        buttons.map((b) => (b.getAttribute('aria-label') ?? '').slice(prefix.length)),
      ITEM_MENU_PREFIX,
    );
}

async function expectItems(list: Locator, texts: string[]): Promise<void> {
  await expect.poll(() => itemTexts(list)).toEqual(texts);
}

function progress(list: Locator, checked: number, total: number): Locator {
  return list.getByText(t('lists.card.progress', { checked, total }), { exact: true });
}

function newItemField(list: Locator, title: string): Locator {
  return list.getByRole('textbox', { name: t('lists.items.newLabelIn', { title }), exact: true });
}

async function addItems(list: Locator, title: string, texts: string[]): Promise<void> {
  const field = newItemField(list, title);
  for (const text of texts) {
    await field.fill(text);
    await field.press('Enter');
    // Enter adds the item and keeps focus in the empty field, for fast typing.
    await expect(field).toHaveValue('');
    await expect(field).toBeFocused();
  }
}

function listDialog(page: Page, mode: 'create' | 'edit'): Locator {
  return page.getByRole('dialog', {
    name: t(mode === 'create' ? 'lists.dialog.createTitle' : 'lists.dialog.editTitle'),
  });
}

function toolbar(page: Page): Locator {
  return page.getByRole('group', { name: t('lists.toolbar.label') });
}

test.beforeEach(async ({ signIn, page }) => {
  await captureShares(page);
  await signIn();
});

test('trip tabs switch between the timetable and the lists', async ({ page, backend, user }) => {
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  await page.goto(`/trips/${trip.id}`);
  const tabs = page.getByRole('navigation', { name: t('planner.tabs.label') });
  const schedule = tabs.getByRole('link', {
    name: t(isPhone(page) ? 'planner.tabs.scheduleShort' : 'planner.tabs.schedule'),
    exact: true,
  });
  const lists = tabs.getByRole('link', { name: t('planner.tabs.lists'), exact: true });
  await expect(schedule).toHaveAttribute('aria-current', 'page');

  await lists.click();
  await expect(page).toHaveURL(listsPath(trip));
  await expect(lists).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: t('lists.empty.title') })).toBeVisible();

  await schedule.click();
  await expect(page).toHaveURL(`/trips/${trip.id}`);
  await expect(schedule).toHaveAttribute('aria-current', 'page');
});

test('create each kind with its checkbox default, add items with Enter, check and uncheck', async ({
  page,
  backend,
  user,
}) => {
  // Long flow; the fake answers in-process, so a loaded machine slows every step.
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  await openLists(page, trip);
  await expect(page.getByRole('heading', { name: t('lists.empty.title') })).toBeVisible();

  // Quick create (empty state): a to-do list named after its kind; focus goes to "פריט חדש".
  await page.getByRole('button', { name: t('lists.empty.quick.todo') }).click();
  const todoTitle = t('lists.kinds.todo');
  const todo = card(page, todoTitle);
  await expect(todo).toBeVisible();
  await expect(newItemField(todo, todoTitle)).toBeFocused();
  await expect(progress(todo, 0, 0)).toBeVisible();

  // The dialog: a packing list with a title, and a notes list left untitled.
  await toolbar(page)
    .getByRole('button', { name: t('lists.toolbar.new') })
    .click();
  let dialog = listDialog(page, 'create');
  await dialog.getByLabel(t('lists.dialog.titleLabel')).fill('ציוד לרומא');
  await dialog.getByRole('radio', { name: t('lists.kinds.packing') }).check();
  await dialog.getByRole('button', { name: t('lists.dialog.create') }).click();
  await expect(dialog).toBeHidden();
  const packing = card(page, 'ציוד לרומא');
  await expect(newItemField(packing, 'ציוד לרומא')).toBeFocused();

  await toolbar(page)
    .getByRole('button', { name: t('lists.toolbar.new') })
    .click();
  dialog = listDialog(page, 'create');
  await dialog.getByRole('radio', { name: t('lists.kinds.notes') }).check();
  await dialog.getByRole('button', { name: t('lists.dialog.create') }).click();
  await expect(dialog).toBeHidden();
  const notesTitle = t('lists.kinds.notes');
  const notes = card(page, notesTitle);
  await expect(notes).toBeVisible();

  await expect(cardTitles(page)).toHaveText([todoTitle, 'ציוד לרומא', notesTitle]);
  await expect(todo).toHaveAccessibleDescription(t('lists.kinds.todo'));
  await expect(packing).toHaveAccessibleDescription(t('lists.kinds.packing'));
  await expect(notes).toHaveAccessibleDescription(t('lists.kinds.notes'));
  // Checkboxes by kind: on for to-do and packing, off for notes (no progress either).
  await expect(progress(packing, 0, 0)).toBeVisible();
  await expect(notes.getByRole('status').filter({ hasText: /מתוך/ })).toHaveCount(0);
  expect(
    backend.db.tripLists.listsOfTrip(trip.id).map((l) => [l.title, l.kind, l.checkable]),
  ).toEqual([
    [todoTitle, 'todo', true],
    ['ציוד לרומא', 'packing', true],
    [notesTitle, 'notes', false],
  ]);

  // Items with Enter.
  await addItems(todo, todoTitle, ['לבדוק דרכון', 'להזמין מונית', 'לקנות כרטיסים']);
  await expectItems(todo, ['לבדוק דרכון', 'להזמין מונית', 'לקנות כרטיסים']);
  await expect(progress(todo, 0, 3)).toBeVisible();
  await addItems(notes, notesTitle, ['המוזיאון סגור בשני']);
  await expect(notes.getByRole('checkbox')).toHaveCount(0);
  await expectItems(notes, ['המוזיאון סגור בשני']);

  // Checking moves the item to the end and updates the progress; unchecking puts it back.
  const passport = todo.getByRole('checkbox', { name: 'לבדוק דרכון', exact: true });
  // A click, then wait: the checkbox is controlled and its optimistic update is async, so its
  // new state shows a moment after the click (check() / uncheck() assert it at once).
  await passport.click();
  await expect(passport).toBeChecked();
  await expectItems(todo, ['להזמין מונית', 'לקנות כרטיסים', 'לבדוק דרכון']);
  await expect(progress(todo, 1, 3)).toBeVisible();
  await expect
    .poll(() => backend.db.tripLists.items.find((i) => i.text === 'לבדוק דרכון')?.checked)
    .toBe(true);

  await passport.click();
  await expect(passport).not.toBeChecked();
  await expectItems(todo, ['לבדוק דרכון', 'להזמין מונית', 'לקנות כרטיסים']);
  await expect(progress(todo, 0, 3)).toBeVisible();
  await expect
    .poll(() => backend.db.tripLists.items.find((i) => i.text === 'לבדוק דרכון')?.checked)
    .toBe(false);
});

test('checkbox toggle, colour, rename, item edit / delete and list delete', async ({
  page,
  backend,
  user,
}) => {
  // Long flow; the fake answers in-process, so a loaded machine slows every step.
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  const store = backend.db.tripLists;
  store.seedList(trip, {
    title: 'משימות',
    kind: 'todo',
    items: ['דרכון', { text: 'ביטוח', checked: true }],
  });
  store.seedList(trip, { title: 'טיפים', kind: 'notes', items: ['מים בבקבוק'] });
  await openLists(page, trip);
  const todo = card(page, 'משימות');
  const tips = card(page, 'טיפים');
  await expect(progress(todo, 1, 2)).toBeVisible();

  // "עם סימון ✓" off: bullets instead of checkboxes; on again for the notes list.
  await listAction(page, 'משימות', t('lists.card.checkable'));
  await expect(todo.getByRole('checkbox')).toHaveCount(0);
  await expect(progress(todo, 1, 2)).toHaveCount(0);
  await listAction(page, 'טיפים', t('lists.card.checkable'));
  await expect(tips.getByRole('checkbox', { name: 'מים בבקבוק' })).toBeVisible();
  await expect(progress(tips, 0, 1)).toBeVisible();
  await expect
    .poll(() => store.listsOfTrip(trip.id).map((l) => l.checkable))
    .toEqual([false, true]);
  // The menu shows the state.
  const menuLabel = t('lists.card.menu', { title: 'משימות' });
  await todo.getByRole('button', { name: menuLabel }).click();
  await expect(
    page.getByRole('menu', { name: menuLabel }).getByRole('menuitemradio', {
      name: t('lists.card.checkable'),
    }),
  ).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');

  // Colour (the edit dialog opens on the colours).
  await listAction(page, 'משימות', t('lists.card.color'));
  let dialog = listDialog(page, 'edit');
  await pickColor(dialog, t('common.colors.mint'));
  await dialog.getByRole('button', { name: t('common.save') }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => store.listsOfTrip(trip.id)[0]?.color).toBe(PALETTE_BY_NAME.mint);
  await expect(todo.locator('header')).toHaveCSS('background-color', 'rgb(214, 242, 201)');

  // Rename.
  await listAction(page, 'משימות', t('lists.card.rename'));
  dialog = listDialog(page, 'edit');
  const titleField = dialog.getByLabel(t('lists.dialog.titleLabel'));
  await expect(titleField).toBeFocused();
  await titleField.fill('הכנות לטיסה');
  await dialog.getByRole('button', { name: t('common.save') }).click();
  await expect(dialog).toBeHidden();
  const renamed = card(page, 'הכנות לטיסה');
  await expect(renamed).toBeVisible();
  await expect.poll(() => store.listsOfTrip(trip.id)[0]?.title).toBe('הכנות לטיסה');

  // Item: edit inline (Enter saves), then delete.
  await itemAction(renamed, 'דרכון', t('lists.items.edit'));
  const edit = renamed.getByRole('textbox', { name: t('lists.items.editLabel') });
  await expect(edit).toBeFocused();
  await edit.fill('דרכון בתוקף');
  await edit.press('Enter');
  await expectItems(renamed, ['דרכון בתוקף', 'ביטוח']);
  await itemAction(renamed, 'ביטוח', t('lists.items.delete'));
  await expectItems(renamed, ['דרכון בתוקף']);
  await expect
    .poll(() => store.items.map((i) => i.text).sort())
    .toEqual(['דרכון בתוקף', 'מים בבקבוק']);

  // Delete the list, with a confirmation.
  await listAction(page, 'הכנות לטיסה', t('lists.card.delete'));
  const confirm = page.getByRole('alertdialog', { name: t('lists.deleteConfirm.title') });
  await expect(confirm).toContainText(
    t('lists.deleteConfirm.message', {
      title: 'הכנות לטיסה',
      items: t('lists.count.items_one'),
    }),
  );
  await confirm.getByRole('button', { name: t('common.confirmDelete') }).click();
  await expect(toast(page, t('lists.deleteConfirm.done', { title: 'הכנות לטיסה' }))).toBeVisible();
  await expect(cardTitles(page)).toHaveText(['טיפים']);
  await expect.poll(() => store.lists.length).toBe(1);
});

test('reorder lists and items from the menus and the keyboard', async ({ page, backend, user }) => {
  // Long flow; the fake answers in-process, so a loaded machine slows every step.
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  const store = backend.db.tripLists;
  store.seedList(trip, {
    title: 'א',
    kind: 'todo',
    items: ['1', '2', '3', { text: '4', checked: true }],
  });
  store.seedList(trip, { title: 'ב', kind: 'packing' });
  store.seedList(trip, { title: 'ג', kind: 'notes' });
  await openLists(page, trip);
  await expect(cardTitles(page)).toHaveText(['א', 'ב', 'ג']);

  // Lists: "הזזה למקום הבא" / "הזזה למקום הקודם".
  await listAction(page, 'א', t('lists.card.moveLater'));
  await expect(cardTitles(page)).toHaveText(['ב', 'א', 'ג']);
  await listAction(page, 'ג', t('lists.card.moveEarlier'));
  await expect(cardTitles(page)).toHaveText(['ב', 'ג', 'א']);
  await expect.poll(() => store.listsOfTrip(trip.id).map((l) => l.title)).toEqual(['ב', 'ג', 'א']);
  // The first list cannot move earlier.
  const label = t('lists.card.menu', { title: 'ב' });
  await card(page, 'ב').getByRole('button', { name: label }).click();
  await expect(
    page.getByRole('menu', { name: label }).getByRole('menuitem', {
      name: t('lists.card.moveEarlier'),
    }),
  ).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');

  // Items: the menu, then Alt+ArrowDown / Alt+ArrowUp on the checkbox (focus stays on it).
  const list = card(page, 'א');
  await expectItems(list, ['1', '2', '3', '4']);
  await itemAction(list, '1', t('lists.items.moveDown'));
  await expectItems(list, ['2', '1', '3', '4']);
  const three = list.getByRole('checkbox', { name: '3', exact: true });
  await three.focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expectItems(list, ['2', '3', '1', '4']);
  await expect(three).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expectItems(list, ['3', '2', '1', '4']);
  // An unchecked item stays above the checked ones.
  const one = list.getByRole('checkbox', { name: '1', exact: true });
  await one.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expectItems(list, ['3', '2', '1', '4']);
  await expect
    .poll(() =>
      store
        .listsOfTrip(trip.id)
        .find((l) => l.title === 'א')!
        .items.map((i) => i.text),
    )
    .toEqual(['3', '2', '1', '4']);
});

test('copy a list to another trip: appended there, every item unchecked', async ({
  page,
  backend,
  user,
}) => {
  // Long flow; the fake answers in-process, so a loaded machine slows every step.
  test.slow();
  const rome = backend.db.seedTrip(user, TRIPS.rome);
  const lisbon = backend.db.seedTrip(user, TRIPS.lisbon);
  backend.db.tripLists.seedList(rome, {
    title: 'ציוד',
    kind: 'packing',
    items: [{ text: 'מטען', checked: true }, 'כובע'],
  });
  backend.db.tripLists.seedList(lisbon, { title: 'קיים', kind: 'notes', items: ['x'] });
  await openLists(page, rome);

  await listAction(page, 'ציוד', t('lists.card.copy'));
  const dialog = page.getByRole('dialog', { name: t('lists.copy.title') });
  await expect(dialog).toHaveAccessibleDescription(t('lists.copy.description', { title: 'ציוד' }));
  await dialog.getByLabel(t('lists.copy.tripLabel')).selectOption({ label: TRIPS.lisbon.name });
  await dialog.getByRole('button', { name: t('lists.copy.submit') }).click();
  await expect(dialog).toBeHidden();
  await expect(
    toast(page, t('lists.copy.done', { title: 'ציוד', trip: TRIPS.lisbon.name })),
  ).toBeVisible();

  await openLists(page, lisbon);
  await expect(cardTitles(page)).toHaveText(['קיים', 'ציוד']);
  const copy = card(page, 'ציוד');
  // Same order as the source, all unchecked.
  await expectItems(copy, ['מטען', 'כובע']);
  await expect(copy.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(progress(copy, 0, 2)).toBeVisible();
  // The source keeps its check.
  expect(backend.db.tripLists.listsOfTrip(rome.id)[0]!.items.map((i) => i.checked)).toEqual([
    true,
    false,
  ]);
});

test('export one list and all lists as PNG and PDF', async ({ page, backend, user }) => {
  // Long flow; the fake answers in-process, so a loaded machine slows every step.
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  backend.db.tripLists.seedList(trip, {
    title: 'ציוד',
    kind: 'packing',
    items: ['מטען', { text: 'כובע', checked: true }],
  });
  backend.db.tripLists.seedList(trip, { title: 'טיפים', kind: 'notes', items: ['מים'] });
  await openLists(page, trip);
  const dialog = page.getByRole('dialog', { name: t('export.lists.title') });
  const png = dialog.getByRole('button', { name: t('export.png') });
  const pdf = dialog.getByRole('button', { name: t('export.pdf') });
  const saved = toast(page, t(savedToastKey(page, 'export')));

  // From a card: "רשימה זו" is preselected.
  await listAction(page, 'ציוד', t('lists.card.export'));
  const one = dialog.getByRole('radio', { name: new RegExp(t('export.lists.scopeOne')) });
  await expect(one).toBeChecked();
  let file = await saveFileFrom(page, () => png.click());
  expect(file.name).toBe(`${TRIPS.rome.name} - ציוד.png`);
  expect(file.bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  await expect(dialog).toBeHidden();
  await expect(saved).toBeVisible();

  // From a card, "כל הרשימות" as PDF.
  await listAction(page, 'טיפים', t('lists.card.export'));
  await dialog.getByRole('radio', { name: new RegExp(t('export.lists.scopeAll')) }).check();
  file = await saveFileFrom(page, () => pdf.click());
  expect(file.name).toBe(`${TRIPS.rome.name} - רשימות.pdf`);
  expect(file.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  await expect(dialog).toBeHidden();

  // The page's "ייצוא": all the lists, no scope question.
  await toolbar(page)
    .getByRole('button', { name: t('lists.toolbar.export') })
    .click();
  await expect(dialog.getByText(t('export.lists.allHint_two'))).toBeVisible();
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  file = await saveFileFrom(page, () => png.click());
  expect(file.name).toBe(`${TRIPS.rome.name} - רשימות.png`);
  file = await (async () => {
    await toolbar(page)
      .getByRole('button', { name: t('lists.toolbar.export') })
      .click();
    return saveFileFrom(page, () => pdf.click());
  })();
  expect(file.name).toBe(`${TRIPS.rome.name} - רשימות.pdf`);
  expect(file.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
});

test('AI import of several lists: preview, notes on skipped lines, colour, one atomic call', async ({
  page,
  backend,
  user,
}) => {
  // Long flow; the fake answers in-process, so a loaded machine slows every step.
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  await openLists(page, trip);
  await toolbar(page)
    .getByRole('button', { name: t('lists.toolbar.aiImport') })
    .click();
  const dialog = page.getByRole('dialog', { name: t('lists.ai.title') });
  await dialog.getByRole('radio', { name: t('lists.ai.kinds.multi') }).check();
  await dialog.getByLabel(t('lists.ai.textLabel')).fill(
    [
      'הנה הרשימות שביקשת:', // 1: prose before the first header
      '# ציוד לטיול', // 2
      '- דרכון', // 3
      '- [x] מטען', // 4
      '# משימות לפני הטיול', // 5
      '1. להזמין מלון', // 6
      '2. לבטל עיתון', // 7
      '# כותרת ריקה', // 8: no items
      '# נקודות חשובות', // 9
      '- המוזיאון סגור בימי שני', // 10
      'בהצלחה!', // 11: prose after the last item
    ].join('\n'),
  );

  const summary = t('lists.ai.summary', {
    lists: t('lists.count.lists_other', { count: 3 }),
    items: t('lists.count.items_other', { count: 5 }),
  });
  // Shown, and announced (debounced) in the live region.
  await expect(dialog.locator('p:not([role="status"])', { hasText: summary })).toBeVisible();
  await expect(dialog.getByRole('status').filter({ hasText: summary })).toHaveText(summary);
  const preview = dialog.getByRole('list', { name: t('lists.ai.previewLabel') });
  const rows = preview.getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('ציוד לטיול');
  await expect(rows.nth(0)).toContainText(
    t('lists.ai.listDetail', { kind: t('lists.kinds.packing'), items: t('lists.count.items_two') }),
  );
  await expect(rows.nth(1)).toContainText(
    t('lists.ai.listDetail', { kind: t('lists.kinds.todo'), items: t('lists.count.items_two') }),
  );
  await expect(rows.nth(2)).toContainText(
    t('lists.ai.listDetail', { kind: t('lists.kinds.notes'), items: t('lists.count.items_one') }),
  );
  const issues = dialog.getByRole('list', { name: t('lists.ai.issuesTitle_other', { count: 3 }) });
  await expect(issues.getByRole('listitem')).toHaveText([
    t('lists.ai.issue', { line: 1, message: t('lists.ai.reasons.ignored_line') }),
    t('lists.ai.issue', { line: 8, message: t('lists.ai.reasons.empty_list') }),
    t('lists.ai.issue', { line: 11, message: t('lists.ai.reasons.ignored_line') }),
  ]);

  // A colour per list before importing.
  // The trigger is named after the list and its colour (the first new list starts pink).
  const colorMenu = t('lists.ai.colorMenu', { title: 'ציוד לטיול' });
  const trigger = (color: string) =>
    preview.getByRole('button', {
      name: t('lists.ai.colorTrigger', { title: 'ציוד לטיול', color: t(`common.colors.${color}`) }),
      exact: true,
    });
  await trigger('pink').click();
  await page
    .getByRole('menu', { name: colorMenu })
    .getByRole('menuitemradio', { name: t('common.colors.lavender') })
    .click();
  await expect(trigger('lavender')).toBeVisible();

  await dialog.getByRole('button', { name: t('lists.ai.submit_other', { count: 3 }) }).click();
  await expect(dialog).toBeHidden();
  await expect(
    toast(
      page,
      t('lists.ai.success', {
        lists: t('lists.count.lists_other', { count: 3 }),
        items: t('lists.count.items_other', { count: 5 }),
      }),
    ),
  ).toBeVisible();
  expect(backend.requestsTo(rest('POST', 'rpc/import_trip_lists'))).toHaveLength(1);

  await expect(cardTitles(page)).toHaveText(['ציוד לטיול', 'משימות לפני הטיול', 'נקודות חשובות']);
  await expect(progress(card(page, 'ציוד לטיול'), 1, 2)).toBeVisible();
  await expect(card(page, 'נקודות חשובות').getByRole('checkbox')).toHaveCount(0);
  const stored = backend.db.tripLists.listsOfTrip(trip.id);
  expect(stored.map((l) => [l.kind, l.checkable])).toEqual([
    ['packing', true],
    ['todo', true],
    ['notes', false],
  ]);
  expect(stored[0]!.color).toBe(PALETTE_BY_NAME.lavender);
  expect(stored[0]!.items.map((i) => [i.text, i.checked])).toEqual([
    ['דרכון', false],
    ['מטען', true],
  ]);
});

test('limits: 30 lists and 300 items disable adding; a server limit error rolls back', async ({
  page,
  backend,
  user,
}) => {
  // Long flow; the fake answers in-process, so a loaded machine slows every step.
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  const store = backend.db.tripLists;
  store.seedList(trip, {
    title: 'מלאה',
    kind: 'todo',
    items: Array.from({ length: 300 }, (_, i) => `פריט ${i + 1}`),
  });
  store.seedList(trip, { title: 'קטנה', kind: 'todo', items: ['a'] });
  await openLists(page, trip);

  const full = card(page, 'מלאה');
  await expect(newItemField(full, 'מלאה')).toBeDisabled();
  await expect(full.getByText(t('lists.items.full', { maxItems: 300 }))).toBeVisible();

  // The server refuses (e.g. another device filled the list meanwhile): the item goes away.
  backend.fail(
    rest('POST', 'trip_list_items'),
    {
      kind: 'http',
      status: 400,
      body: { code: 'P0001', message: 'TP_LIMIT', details: 'too_many_list_items', hint: '' },
    },
    1,
  );
  const small = card(page, 'קטנה');
  const field = newItemField(small, 'קטנה');
  await field.fill('b');
  await field.press('Enter');
  await expect(
    toast(page, t('lists.errors.validation.too_many_list_items', { maxItems: 300 })),
  ).toBeVisible();
  await expectItems(small, ['a']);

  // 30 lists: "+ רשימה חדשה" and the AI import are off, with a note. (Another trip: a reload
  // would show this one's lists from the fresh persisted cache, without the new ones.)
  const full30 = backend.db.seedTrip(user, TRIPS.lisbon);
  for (let i = 1; i <= 30; i += 1) store.seedList(full30, { title: `רשימה ${i}`, kind: 'notes' });
  await openLists(page, full30);
  await expect(page.getByText(t('lists.limitReached', { maxLists: 30 }))).toBeVisible();
  await expect(toolbar(page).getByRole('button', { name: t('lists.toolbar.new') })).toBeDisabled();
  await expect(
    toolbar(page).getByRole('button', { name: t('lists.toolbar.aiImport') }),
  ).toBeDisabled();
});

// --- list menu placement -----------------------------------------------------------------------

/**
 * The open list menu and its last item ("מחיקת הרשימה") are fully inside the viewport and not
 * covered or clipped (the top element at the item's centre is the item), and the item works.
 * Checked without letting Playwright scroll the page first, which would hide a clipped menu. A
 * menu that scrolls (max-height) is scrolled to its end first, as a user would.
 */
async function expectLastMenuItemReachable(
  page: Page,
  title: string,
): Promise<{ placement: string | null; scrolls: boolean }> {
  const label = t('lists.card.menu', { title });
  await card(page, title).getByRole('button', { name: label, exact: true }).click();
  const menu = page.getByRole('menu', { name: label, exact: true });
  await expect(menu).toBeVisible();
  // The popover around the menu: it carries the placement and is the scroll container.
  const popover = menu.locator('xpath=..');
  await expect(popover).toHaveAttribute('data-placement', /^(down|up|shifted|scroll)$/);
  const placement = await popover.getAttribute('data-placement');
  const last = menu.getByRole('menuitem', { name: t('lists.card.delete'), exact: true });
  const scrolls = await popover.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollHeight > el.clientHeight + 1;
  });
  const viewport = page.viewportSize()!;
  for (const [what, target] of [
    ['menu', popover],
    ['last item', last],
  ] as const) {
    const box = await target.boundingBox();
    expect(box, `${what} has a box`).not.toBeNull();
    expect(box!.y, `${what} top inside the viewport`).toBeGreaterThanOrEqual(-0.5);
    expect(box!.x, `${what} left inside the viewport`).toBeGreaterThanOrEqual(-0.5);
    expect(box!.y + box!.height, `${what} bottom inside the viewport`).toBeLessThanOrEqual(
      viewport.height + 0.5,
    );
    expect(box!.x + box!.width, `${what} right inside the viewport`).toBeLessThanOrEqual(
      viewport.width + 0.5,
    );
  }
  const onTop = await last.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && el.contains(hit);
  });
  expect(onTop, 'the last menu item is not covered or clipped').toBe(true);

  await last.click();
  const confirm = page.getByRole('alertdialog', { name: t('lists.deleteConfirm.title') });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: t('common.cancel') }).click();
  await expect(confirm).toBeHidden();
  return { placement, scrolls };
}

test('the list menu fits the screen: short card, and a card at the bottom of the screen', async ({
  page,
  backend,
  user,
}) => {
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  const store = backend.db.tripLists;
  store.seedList(trip, { title: 'קצרה', kind: 'todo', items: ['אחד'] });
  for (let i = 1; i <= 4; i += 1) {
    store.seedList(trip, { title: `אמצע ${i}`, kind: 'packing', items: ['a', 'b', 'c', 'd'] });
  }
  store.seedList(trip, { title: 'בתחתית', kind: 'notes', items: ['אחד', 'שניים'] });
  await openLists(page, trip);

  // A short card (one item): the menu is taller than the card and must not be clipped by it.
  await expectLastMenuItemReachable(page, 'קצרה');

  // Phone (one column, the page scrolls): a short card whose menu button sits at the bottom of the
  // screen. The menu opens upward or scrolls, and its last item can still be reached.
  if (!isPhone(page)) return;
  const trigger = card(page, 'בתחתית').getByRole('button', {
    name: t('lists.card.menu', { title: 'בתחתית' }),
    exact: true,
  });
  await trigger.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  const box = await trigger.boundingBox();
  const height = page.viewportSize()!.height;
  expect(box!.y + box!.height, 'the menu button is near the bottom').toBeGreaterThan(height - 150);
  const bottom = await expectLastMenuItemReachable(page, 'בתחתית');
  expect(
    bottom.placement !== 'down',
    `at the bottom the menu does not open downward (placement ${bottom.placement})`,
  ).toBe(true);
});

/**
 * Every item of an open menu (menuitem and menuitemradio): its centre is inside the window and
 * the top element there belongs to the item, so nothing (a card, <main>'s scroll area, another
 * layer) clips or covers it. A scrolling menu is scrolled to each item first, as a user would.
 */
async function expectEveryMenuItemReachable(menu: Locator): Promise<void> {
  const items = menu.locator('[role="menuitem"], [role="menuitemradio"]');
  const count = await items.count();
  expect(count, 'the menu has items').toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const result = await items.nth(i).evaluate((el) => {
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const inside = x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
      const hit = document.elementFromPoint(x, y);
      return {
        name: el.textContent?.trim() ?? '',
        inside,
        onTop: hit !== null && el.contains(hit),
        x: Math.round(x),
        y: Math.round(y),
        window: `${window.innerWidth}x${window.innerHeight}`,
      };
    });
    expect(
      result.inside,
      `"${result.name}" centre (${result.x},${result.y}) in ${result.window}`,
    ).toBe(true);
    expect(result.onTop, `"${result.name}" is not clipped or covered at its centre`).toBe(true);
  }
}

// The owner's bug (30.11): with a single short card the page is short, and <main> (its own scroll
// area) clipped the menu. The popover is now `position: fixed` (src/components/ui/menuPlacement.ts).
for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1280, height: 560 },
  { width: 360, height: 600 },
]) {
  for (const shrunk of [false, true]) {
    const name =
      `one short list: every menu item reachable at ${viewport.width}x${viewport.height}` +
      (shrunk ? ', root shrunk by a mobile toolbar' : '');
    test.describe(() => {
      test.use({ viewport });
      test(name, async ({ page, backend, user }) => {
        const trip = backend.db.seedTrip(user, TRIPS.rome);
        backend.db.tripLists.seedList(trip, { title: 'יחידה', kind: 'todo', items: ['אחד'] });
        await openLists(page, trip);
        await expect(cardTitles(page)).toHaveText(['יחידה']);
        if (shrunk) {
          // Like a mobile browser toolbar taking 60 px: the app root (and so <main>) is shorter.
          await page.addStyleTag({ content: '#root { height: calc(100% - 60px) }' });
        }

        const label = t('lists.card.menu', { title: 'יחידה' });
        await card(page, 'יחידה').getByRole('button', { name: label, exact: true }).click();
        const menu = page.getByRole('menu', { name: label, exact: true });
        await expect(menu).toBeVisible();
        await expect(menu.locator('xpath=..')).toHaveAttribute(
          'data-placement',
          /^(down|up|shifted|scroll)$/,
        );
        await expectEveryMenuItemReachable(menu);

        await menu.getByRole('menuitem', { name: t('lists.card.delete'), exact: true }).click();
        await expect(
          page.getByRole('alertdialog', { name: t('lists.deleteConfirm.title') }),
        ).toBeVisible();
      });
    });
  }
}

// --- offline ----------------------------------------------------------------------------------

/** localStorage key of the persisted query cache (src/app/queryPersistence.ts). */
const CACHE_KEY = 'trip-planner.query-cache';
const API = `${FAKE_SUPABASE_URL}/**`;
const abortApi = (route: Route) => route.abort('internetdisconnected');

declare global {
  interface Window {
    __e2eOnline?: boolean;
  }
}

/** As offline.spec.ts: the API is unreachable and every load reports `navigator.onLine` false. */
async function goOffline(context: BrowserContext): Promise<void> {
  await context.route(API, abortApi);
  await context.addInitScript(() => {
    window.__e2eOnline = false;
    Object.defineProperty(Navigator.prototype, 'onLine', {
      configurable: true,
      get: () => window.__e2eOnline !== false,
    });
  });
}

async function goOnline(context: BrowserContext, page: Page): Promise<void> {
  await context.unroute(API, abortApi);
  await page.evaluate(() => {
    window.__e2eOnline = true;
    window.dispatchEvent(new Event('online'));
  });
}

test('offline: lists stay readable from the cache and every edit is disabled', async ({
  page,
  context,
  backend,
  user,
}) => {
  // Long flow; the fake answers in-process, so a loaded machine slows every step.
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  backend.db.tripLists.seedList(trip, {
    title: 'ציוד',
    kind: 'packing',
    items: ['מטען', { text: 'כובע', checked: true }],
  });
  await openLists(page, trip);
  await expect(card(page, 'ציוד')).toBeVisible();
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), CACHE_KEY))
    .toContain('כובע');

  await goOffline(context);
  const requestsBefore = backend.requests.length;
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: t('app.offline') })).toBeVisible();
  const list = card(page, 'ציוד');
  await expectItems(list, ['מטען', 'כובע']);
  await expect(progress(list, 1, 2)).toBeVisible();
  await expect(list.getByRole('checkbox', { name: 'מטען' })).toBeDisabled();
  await expect(newItemField(list, 'ציוד')).toBeDisabled();
  await expect(toolbar(page).getByRole('button', { name: t('lists.toolbar.new') })).toBeDisabled();
  await expect(
    toolbar(page).getByRole('button', { name: t('lists.toolbar.aiImport') }),
  ).toBeDisabled();
  // The menus stay open for reading; the changes say why they are off. Export still works.
  const label = t('lists.card.menu', { title: 'ציוד' });
  await list.getByRole('button', { name: label }).click();
  const menu = page.getByRole('menu', { name: label });
  for (const action of [t('lists.card.rename'), t('lists.card.delete'), t('lists.card.copy')]) {
    await expect(menu.getByRole('menuitem', { name: action })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  }
  await expect(menu.getByRole('menuitem', { name: t('lists.card.export') })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.keyboard.press('Escape');
  expect(backend.requests.slice(requestsBefore)).toEqual([]);

  await goOnline(context, page);
  await expect(page.getByText(t('app.offline'))).toHaveCount(0);
  await expect(list.getByRole('checkbox', { name: 'מטען' })).toBeEnabled();
  await expect(newItemField(list, 'ציוד')).toBeEnabled();
});

// --- backup -----------------------------------------------------------------------------------

test('backup round trip: a trip with lists is saved and restored with its lists in order', async ({
  page,
  backend,
  user,
}) => {
  // Long flow; the fake answers in-process, so a loaded machine slows every step.
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome, [{ name: 'פנתאון' }]);
  const store = backend.db.tripLists;
  const a = store.seedList(trip, { title: 'א משימות', kind: 'todo', items: ['1', '2'] });
  const b = store.seedList(trip, {
    title: 'ב ציוד',
    kind: 'packing',
    color: PALETTE_BY_NAME.mint,
    items: [{ text: 'מטען', checked: true }, 'כובע', 'משקפיים'],
  });
  const c = store.seedList(trip, { title: 'ג טיפים', kind: 'notes', items: ['מים'] });
  // Page order differs from insertion order: ג, א, ב; and the items of ב: משקפיים, מטען, כובע.
  c.position = 1;
  a.position = 2;
  b.position = 3;
  store.items.find((i) => i.text === 'משקפיים')!.position = 0;

  await page.goto('/trips');
  await expect(page.getByRole('link', { name: new RegExp(TRIPS.rome.name) })).toBeVisible();
  const file = await saveFileFrom(page, () => clickHeaderAction(page, t('backup.export.open')));
  expect(file.name).toMatch(/\.json$/);
  await expect(
    toast(page, t(savedToastKey(page, 'backup'), { trips: t('backup.count.trips_one') })),
  ).toBeVisible();
  const json = JSON.parse(file.bytes.toString('utf8')) as unknown;
  expect(JSON.stringify(json)).toContain('ג טיפים');

  // Restore (add-only): a second copy of the trip.
  await clickHeaderAction(page, t('backup.import.open'));
  const dialog = page.getByRole('dialog', { name: t('backup.import.title') });
  await dialog
    .getByLabel(t('backup.import.fileLabel'))
    .setInputFiles({ name: file.name, mimeType: 'application/json', buffer: file.bytes });
  await expect(
    dialog.getByText(
      t('backup.preview.contentsWithLists', {
        trips: t('backup.count.trips_one'),
        activities: t('backup.count.activities_one'),
        lists: t('backup.count.lists_other', { count: 3 }),
        items: t('backup.count.listItems_other', { count: 6 }),
      }),
    ),
  ).toBeVisible();
  await dialog.getByRole('button', { name: t('backup.import.submit_one') }).click();
  await expect(dialog).toBeHidden();
  await expect(
    toast(
      page,
      t('backup.import.successWithLists', {
        trips: t('backup.count.trips_one'),
        activities: t('backup.count.activities_one'),
        lists: t('backup.count.lists_other', { count: 3 }),
        items: t('backup.count.listItems_other', { count: 6 }),
      }),
    ),
  ).toBeVisible();
  expect(backend.requestsTo(rest('POST', 'rpc/import_trips'))).toHaveLength(1);

  const restored = backend.db.trips.find((tr) => tr.id !== trip.id);
  expect(restored).toBeDefined();
  const lists = store.listsOfTrip(restored!.id);
  expect(lists.map((l) => [l.title, l.kind, l.checkable, l.position])).toEqual([
    ['ג טיפים', 'notes', false, 1],
    ['א משימות', 'todo', true, 2],
    ['ב ציוד', 'packing', true, 3],
  ]);
  expect(lists[2]!.color).toBe(PALETTE_BY_NAME.mint);
  expect(lists[2]!.items.map((i) => [i.text, i.checked])).toEqual([
    ['משקפיים', false],
    ['מטען', true],
    ['כובע', false],
  ]);

  await openLists(page, restored!);
  await expect(cardTitles(page)).toHaveText(['ג טיפים', 'א משימות', 'ב ציוד']);
  await expectItems(card(page, 'ב ציוד'), ['משקפיים', 'כובע', 'מטען']);
  await expect(progress(card(page, 'ב ציוד'), 1, 3)).toBeVisible();
});

// --- accessibility ----------------------------------------------------------------------------

test('axe: empty state, lists page and the lists dialogs', async ({ page, backend, user }) => {
  // Eight full-page scans (~2.5 s each on the phone project).
  test.slow();
  const trip = backend.db.seedTrip(user, TRIPS.rome);
  const empty = backend.db.seedTrip(user, TRIPS.lisbon);
  backend.db.tripLists.seedList(trip, {
    title: 'ציוד',
    kind: 'packing',
    items: ['מטען', { text: 'כובע', checked: true }],
  });
  backend.db.tripLists.seedList(trip, { title: 'טיפים', kind: 'notes', items: ['מים'] });
  await openLists(page, empty);
  await expect(page.getByRole('heading', { name: t('lists.empty.title') })).toBeVisible();
  await expectNoA11yViolations(page, 'lists (empty)');

  await openLists(page, trip);
  await expect(card(page, 'טיפים')).toBeVisible();
  await expectNoA11yViolations(page, 'lists page');

  await toolbar(page)
    .getByRole('button', { name: t('lists.toolbar.new') })
    .click();
  const create = listDialog(page, 'create');
  await expect(create).toBeVisible();
  await expectNoA11yViolations(page, 'list dialog (new)');
  await create.getByRole('button', { name: t('common.cancel') }).click();
  await expect(create).toBeHidden();

  await toolbar(page)
    .getByRole('button', { name: t('lists.toolbar.aiImport') })
    .click();
  const ai = page.getByRole('dialog', { name: t('lists.ai.title') });
  await expect(ai).toBeVisible();
  await expectNoA11yViolations(page, 'lists AI import (empty)');
  await ai.getByLabel(t('lists.ai.textLabel')).fill('שלום\n# ציוד\n- מטען\n# ריק');
  await expect(ai.getByRole('list', { name: t('lists.ai.previewLabel') })).toBeVisible();
  await expectNoA11yViolations(page, 'lists AI import (preview + notes)');
  await ai.getByRole('button', { name: t('common.cancel') }).click();
  await expect(ai).toBeHidden();

  await listAction(page, 'ציוד', t('lists.card.export'));
  const exportDialog = page.getByRole('dialog', { name: t('export.lists.title') });
  await expect(exportDialog).toBeVisible();
  await expectNoA11yViolations(page, 'lists export dialog');
  await page.keyboard.press('Escape');
  await expect(exportDialog).toBeHidden();

  await listAction(page, 'ציוד', t('lists.card.copy'));
  const copy = page.getByRole('dialog', { name: t('lists.copy.title') });
  await expect(copy.getByLabel(t('lists.copy.tripLabel'))).toBeVisible();
  await expectNoA11yViolations(page, 'copy list dialog');
  await page.keyboard.press('Escape');
  await expect(copy).toBeHidden();

  await listAction(page, 'ציוד', t('lists.card.delete'));
  const confirm = page.getByRole('alertdialog', { name: t('lists.deleteConfirm.title') });
  await expect(confirm).toBeVisible();
  await expectNoA11yViolations(page, 'delete list confirm');
});
