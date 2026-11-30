// LIST-6 in the restore dialog: list counts, list warnings and list error messages.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ToastProvider } from '@/components/ui';
import { AppError } from '@/data';
import i18n from '@/i18n';
import {
  BACKUP_LIST_WARNING_KEYS,
  IMPORT_LIST_ITEM_REASON_KEYS,
  IMPORT_LIST_REASON_KEYS,
  importErrorMessage,
  listWarningMessage,
} from './backupMessages';
import { BackupImportDialog } from './BackupImportDialog';

const repo = vi.hoisted(() => ({ exportAll: vi.fn(), importAll: vi.fn() }));

vi.mock('@/data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/data')>();
  return { ...actual, backupRepo: repo };
});

const t = i18n.t.bind(i18n);

const window = {
  startDate: '2026-05-01',
  startMinute: 600,
  endDate: '2026-05-03',
  endMinute: 1080,
};

const file = {
  format: 'trip-planner-backup',
  version: 3,
  exportedAt: '2026-11-30T08:00:00.000Z',
  trips: [
    {
      name: 'רומא',
      window,
      colorCursor: 0,
      activities: [],
      lists: [
        {
          title: 'ציוד',
          kind: 'packing',
          color: 'red',
          checkable: true,
          items: [
            { text: 'דרכון', checked: true },
            { text: '', checked: false },
            { text: 'מטען', checked: false },
          ],
        },
        { title: 'נקודות', kind: 'notes', color: '#CDE5FF', checkable: false, items: [] },
      ],
    },
  ],
};

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BackupImportDialog open onClose={onClose} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText('קובץ הגיבוי'), {
    target: { files: [new File([JSON.stringify(file)], 'backup.json')] },
  });
  return { onClose };
}

beforeEach(() => {
  repo.importAll.mockReset();
});

describe('backup with lists (LIST-6)', () => {
  it('shows the list counts and the list warnings in the preview', async () => {
    setup();
    const trips = await screen.findByRole('list', { name: 'הטיולים בקובץ' });
    expect(
      screen.getByText('בקובץ: טיול אחד · בלי אטרקציות · שתי רשימות, שני פריטים'),
    ).toBeInTheDocument();
    expect(within(trips).getByText('שתי רשימות, שני פריטים')).toBeInTheDocument();
    expect(
      screen.getByText('רשימה "ציוד" בטיול "רומא": הצבע של הרשימה לא תקין, והוחלף בצבע אחר'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'פריט מספר 2 ברשימה "ציוד" בטיול "רומא": הפריט חסר או ארוך מ־300 תווים, ולא ישוחזר',
      ),
    ).toBeInTheDocument();
  });

  it('counts the restored lists in the toast', async () => {
    repo.importAll.mockResolvedValue({ trips: 1, activities: 0, lists: 2, listItems: 2 });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'הוספת טיול אחד' }));
    expect(
      await screen.findByText('הגיבוי שוחזר: נוספו טיול אחד, בלי אטרקציות, שתי רשימות, שני פריטים'),
    ).toBeInTheDocument();
  });

  it('keeps the old toast for a backup without lists', async () => {
    repo.importAll.mockResolvedValue({ trips: 1, activities: 0 });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'הוספת טיול אחד' }));
    expect(
      await screen.findByText('הגיבוי שוחזר: נוספו טיול אחד, בלי אטרקציות'),
    ).toBeInTheDocument();
  });
});

describe('Hebrew list messages', () => {
  it.each([
    ['list warnings', BACKUP_LIST_WARNING_KEYS],
    ['list import reasons', IMPORT_LIST_REASON_KEYS],
    ['list item import reasons', IMPORT_LIST_ITEM_REASON_KEYS],
  ])('%s', (_name, keys: Readonly<Record<string, string>>) => {
    for (const key of Object.values(keys)) expect(i18n.exists(key), key).toBe(true);
  });

  it('names the list and item of a warning without a title', () => {
    expect(
      listWarningMessage(
        {
          code: 'list_title_invalid',
          tripIndex: 1,
          tripName: null,
          listIndex: 2,
          listTitle: null,
          itemIndex: null,
        },
        t,
      ),
    ).toBe('רשימה מספר 3 בטיול מספר 2: שם הרשימה חסר או ארוך מ־60 תווים, והרשימה לא תשוחזר');
  });

  const trips = [
    {
      name: 'רומא',
      window,
      colorCursor: 0,
      activities: [],
      lists: [
        { title: 'ציוד', kind: 'packing' as const, color: '#FFD6E0', checkable: true, items: [] },
      ],
    },
  ];

  it.each([
    [
      { reason: 'list:1:too_many_items', location: { tripIndex: 0, activityIndex: null } },
      'רשימה מספר 1 ("ציוד") בטיול "רומא": ברשימה יותר מ־300 פריטים',
    ],
    [
      { reason: 'trip:1:list:1:title' },
      'רשימה מספר 1 ("ציוד") בטיול "רומא": שם הרשימה חסר או ארוך מ־60 תווים',
    ],
    [
      { reason: 'trip:1:list:2:item:4:text' },
      'פריט מספר 4 ברשימה מספר 2 בטיול "רומא": הפריט חסר או ארוך מ־300 תווים',
    ],
    [{ reason: 'trip:1:too_many_lists' }, 'טיול "רומא": בטיול יותר מ־30 רשימות'],
    [
      { reason: 'too_many_list_items_total' },
      'בקובץ יותר מ־20,000 פריטי רשימות, ואפשר לשחזר עד 20,000 בכל פעם.',
    ],
    [
      { reason: 'too_many_lists', location: { tripIndex: 0, activityIndex: null } },
      'טיול "רומא": בטיול יותר מ־30 רשימות',
    ],
    [
      { reason: 'list:1:item:2', location: { tripIndex: 0, activityIndex: null } },
      'פריט מספר 2 ברשימה מספר 1 ("ציוד") בטיול "רומא": הפריט פגום',
    ],
    [
      { reason: 'lists', location: { tripIndex: 0, activityIndex: null } },
      'טיול "רומא": הרשימות של הטיול לא תקינות',
    ],
  ])('maps %o to Hebrew', (options, detail) => {
    const error = new AppError('validation', options);
    expect(importErrorMessage(error, trips, t)).toBe(
      `השחזור לא הצליח, ושום טיול לא נוסף. ${detail}`,
    );
  });
});
