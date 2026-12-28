import { useCallback, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, ConfirmDialog, LoadingState, useCanEdit, useToast } from '@/components/ui';
import {
  LIST_KIND_DEFAULT_TITLES,
  LIST_KINDS,
  MAX_LISTS_PER_TRIP,
  moveIdBy,
  moveIdTo,
  nextListColor,
  orderLists,
  type ListKind,
  type Trip,
  type TripListWithItems,
} from '@/domain';
import { ListsExportDialog } from '@/features/export';
import { errorMessage } from '@/i18n/errors';
import { CopyListDialog } from './CopyListDialog';
import { DRAG_HANDLE_ATTR } from './DragHandle';
import { useCreateList, useDeleteList, useReorderLists, useTripListsQuery } from './hooks';
import { KIND_ICONS } from './kindIcons';
import { LIST_HEADING_ATTR, ListCard, type ListCardAction } from './ListCard';
import { ListDialog, type ListDialogFocus } from './ListDialog';
import { ListImportDialog } from './ListImportDialog';
import { LIST_MESSAGE_PARAMS } from './listMessages';
import { useAnnouncement } from './useAnnouncement';
import { useListErrorToast } from './useListErrorToast';
import { SORT_GROUP_ATTR, SORT_ID_ATTR, useSortable } from './useSortable';

export interface ListsPageProps {
  trip: Trip;
}

type Dialog =
  | { kind: 'create' }
  | { kind: 'edit'; listId: string; focus: ListDialogFocus }
  | { kind: 'copy'; listId: string }
  | { kind: 'delete'; listId: string }
  | { kind: 'export'; listId: string | null }
  | { kind: 'ai' };

const NO_LISTS: TripListWithItems[] = [];

/** The trip's lists in page order. */
function sortLists(entries: readonly TripListWithItems[]): TripListWithItems[] {
  return orderLists(entries.map((e) => ({ ...e, id: e.list.id, position: e.list.position })));
}

/**
 * The trip's "רשימות" tab (LIST-4, docs/specs/trip-lists.md): a responsive grid of list cards (one
 * column on phones), "+ רשימה חדשה", "ייבוא מ-AI" and "ייצוא" for all lists. Empty: "אין עדיין
 * רשימות" with one quick-create button per kind. Offline the lists stay readable from the cached
 * query and every change is disabled (M7.3).
 */
export function ListsPage({ trip }: ListsPageProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const query = useTripListsQuery(trip.id);
  const { canEdit, reason } = useCanEdit();
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pageRef = useRef<HTMLElement>(null);
  const gridRef = useRef<HTMLUListElement>(null);
  const showError = useListErrorToast();
  const createList = useCreateList(trip.id);
  const deleteList = useDeleteList(trip.id);
  const reorderLists = useReorderLists(trip.id);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [quickKind, setQuickKind] = useState<ListKind | null>(null);
  const [focusNewItemOf, setFocusNewItemOf] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useAnnouncement();
  const clearFocusRequest = useCallback(() => setFocusNewItemOf(null), []);

  const lists = useMemo(() => sortLists(query.data ?? NO_LISTS), [query.data]);
  const atLimit = lists.length >= MAX_LISTS_PER_TRIP;
  const canCreate = canEdit && !atLimit;
  const createReason = canEdit ? undefined : reason;
  const findList = (id: string | null) =>
    id === null ? undefined : lists.find((l) => l.list.id === id);

  /** Focuses a list's heading (or the page heading) after the cards re-rendered. */
  function focusHeading(listId: string | null) {
    requestAnimationFrame(() => {
      const card =
        listId === null
          ? null
          : pageRef.current?.querySelector<HTMLElement>(
              `[${LIST_HEADING_ATTR}="${CSS.escape(listId)}"]`,
            );
      (card ?? headingRef.current)?.focus();
    });
  }

  function quickCreate(kind: ListKind) {
    if (!canCreate || createList.isPending) return;
    setQuickKind(kind);
    createList.mutate(
      { title: LIST_KIND_DEFAULT_TITLES[kind], kind, color: nextListColor(lists) },
      {
        onSuccess: (list) => setFocusNewItemOf(list.id),
        onError: showError,
        onSettled: () => setQuickKind(null),
      },
    );
  }

  function moveList(listId: string, offset: -1 | 1) {
    const ids = lists.map((l) => l.list.id);
    const next = moveIdBy(ids, listId, offset);
    if (next.every((id, i) => id === ids[i])) return;
    reorderLists.mutate(next, { onError: showError });
    const entry = findList(listId);
    setAnnouncement(
      t('lists.card.moved', {
        title: entry?.list.title ?? '',
        position: next.indexOf(listId) + 1,
        total: next.length,
      }),
    );
    // The card moves in the DOM; its menu button had focus.
    requestAnimationFrame(() => {
      const heading = pageRef.current?.querySelector<HTMLElement>(
        `[${LIST_HEADING_ATTR}="${CSS.escape(listId)}"]`,
      );
      heading
        ?.closest('article')
        ?.querySelector<HTMLElement>('header [aria-haspopup="menu"]')
        ?.focus();
    });
  }

  /** Drop of a dragged card at page place `to` (LIST-9). */
  function dropList(listId: string, to: number) {
    const ids = lists.map((l) => l.list.id);
    const next = moveIdTo(ids, listId, to);
    if (next.every((id, i) => id === ids[i])) return;
    reorderLists.mutate(next, { onError: showError });
    setAnnouncement(
      t('lists.drag.moved', { position: next.indexOf(listId) + 1, total: next.length }),
    );
    // The card moves in the DOM; its handle had focus.
    requestAnimationFrame(() => {
      gridRef.current
        ?.querySelector(`[${SORT_ID_ATTR}="${CSS.escape(listId)}"]`)
        ?.querySelector<HTMLElement>(`header [${DRAG_HANDLE_ATTR}]`)
        ?.focus();
    });
  }

  const sortable = useSortable({
    containerRef: gridRef,
    mode: 'grid',
    enabled: canEdit,
    orderKey: lists.map((l) => l.list.id).join('|'),
    onDrop: ({ id, to }) => dropList(id, to),
  });

  function onCardAction(listId: string, action: ListCardAction) {
    switch (action.kind) {
      case 'edit':
        setDialog({ kind: 'edit', listId, focus: action.focus });
        break;
      case 'copy':
        setDialog({ kind: 'copy', listId });
        break;
      case 'export':
        setDialog({ kind: 'export', listId });
        break;
      case 'delete':
        setDialog({ kind: 'delete', listId });
        break;
      case 'move':
        moveList(listId, action.offset);
        break;
    }
  }

  function confirmDelete(listId: string) {
    const entry = findList(listId);
    if (!entry || !canEdit) return;
    const index = lists.indexOf(entry);
    const neighbor = lists[index + 1] ?? lists[index - 1];
    setDialog(null);
    deleteList.mutate(listId, {
      onSuccess: () => toast.show(t('lists.deleteConfirm.done', { title: entry.list.title })),
      onError: showError,
    });
    // The card (and the menu button the dialog returns focus to) is gone at once.
    focusHeading(neighbor?.list.id ?? null);
  }

  if (query.isPending) return <LoadingState />;
  if (query.data === undefined) {
    return (
      <div className="grid place-items-center p-6">
        <Card className="max-w-md text-center">
          <h2 className="mt-0 mb-2 text-xl font-bold">{t('lists.loadFailed')}</h2>
          <p role="alert" className="mt-0 mb-4 leading-relaxed text-ink-soft">
            {errorMessage(query.error, t)}
          </p>
          <Button variant="primary" onClick={() => void query.refetch()}>
            {t('common.retry')}
          </Button>
        </Card>
      </div>
    );
  }

  const editing = dialog?.kind === 'edit' ? findList(dialog.listId) : undefined;
  const copying = dialog?.kind === 'copy' ? findList(dialog.listId) : undefined;
  const deleting = dialog?.kind === 'delete' ? findList(dialog.listId) : undefined;

  return (
    <section ref={pageRef} aria-labelledby={headingId} className="mx-auto max-w-[1400px]">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="m-0 me-auto text-lg font-bold text-ink outline-none"
        >
          {t('lists.title')}
          {lists.length > 0 && (
            <span className="ms-2 text-sm font-normal text-ink-soft">
              ({t('lists.count.lists', { count: lists.length })})
            </span>
          )}
        </h2>
        <div role="group" aria-label={t('lists.toolbar.label')} className="flex flex-wrap gap-2">
          {lists.length > 0 && (
            <Button
              variant="primary"
              disabled={!canCreate}
              title={createReason}
              onClick={() => setDialog({ kind: 'create' })}
            >
              {t('lists.toolbar.new')}
            </Button>
          )}
          <Button
            disabled={!canCreate}
            title={createReason}
            onClick={() => setDialog({ kind: 'ai' })}
          >
            {t('lists.toolbar.aiImport')}
          </Button>
          {lists.length > 0 && (
            <Button onClick={() => setDialog({ kind: 'export', listId: null })}>
              {t('lists.toolbar.export')}
            </Button>
          )}
        </div>
      </div>
      {atLimit && (
        <p className="mt-0 mb-3 rounded-xl bg-accent-soft px-3 py-2 text-[13.5px] text-accent-ink">
          {t('lists.limitReached', LIST_MESSAGE_PARAMS)}
        </p>
      )}
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {lists.length === 0 ? (
        <EmptyState
          canEdit={canEdit}
          disabledReason={reason}
          busyKind={quickKind}
          onQuickCreate={quickCreate}
          onCreate={() => setDialog({ kind: 'create' })}
        />
      ) : (
        <ul
          ref={gridRef}
          className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] items-start gap-3 p-0 tablet:gap-4"
        >
          {lists.map((entry, index) => (
            <li
              key={entry.list.id}
              {...{ [SORT_ID_ATTR]: entry.list.id, [SORT_GROUP_ATTR]: 'lists' }}
              // Lifted while dragged (LIST-9): above the other cards, with a deeper shadow.
              className="min-w-0 data-[sorting=lifted]:relative data-[sorting=lifted]:z-10 data-[sorting=lifted]:rounded-[var(--radius-card)] data-[sorting=lifted]:shadow-[var(--shadow-pop)]"
            >
              <ListCard
                tripId={trip.id}
                entry={entry}
                index={index}
                total={lists.length}
                canEdit={canEdit}
                disabledReason={reason}
                onAction={(action) => onCardAction(entry.list.id, action)}
                focusNewItem={focusNewItemOf === entry.list.id}
                onNewItemFocused={clearFocusRequest}
                onDragHandlePointerDown={sortable.onHandlePointerDown}
              />
            </li>
          ))}
        </ul>
      )}

      <ListDialog
        open={dialog?.kind === 'create'}
        onClose={() => setDialog(null)}
        tripId={trip.id}
        defaultColor={nextListColor(lists)}
        onCreated={(list) => setFocusNewItemOf(list.id)}
      />
      <ListDialog
        // A fresh form per list and per opening field.
        key={editing ? `${editing.list.id}-${dialog?.kind === 'edit' ? dialog.focus : ''}` : 'none'}
        open={editing !== undefined}
        onClose={() => setDialog(null)}
        tripId={trip.id}
        list={editing?.list}
        defaultColor={editing?.list.color ?? nextListColor(lists)}
        initialFocus={dialog?.kind === 'edit' ? dialog.focus : 'title'}
      />
      <CopyListDialog
        open={copying !== undefined}
        onClose={() => setDialog(null)}
        tripId={trip.id}
        list={copying?.list ?? null}
      />
      <ConfirmDialog
        open={deleting !== undefined}
        title={t('lists.deleteConfirm.title')}
        message={
          deleting
            ? t('lists.deleteConfirm.message', {
                title: deleting.list.title,
                items:
                  deleting.items.length === 0
                    ? t('lists.count.noItems')
                    : t('lists.count.items', { count: deleting.items.length }),
              })
            : ''
        }
        disabledReason={reason}
        onConfirm={() => deleting && confirmDelete(deleting.list.id)}
        onCancel={() => setDialog(null)}
      />
      <ListsExportDialog
        open={dialog?.kind === 'export'}
        onClose={() => setDialog(null)}
        trip={trip}
        lists={lists}
        listId={dialog?.kind === 'export' ? dialog.listId : null}
      />
      <ListImportDialog
        open={dialog?.kind === 'ai'}
        onClose={() => setDialog(null)}
        trip={trip}
        existingListCount={lists.length}
      />
    </section>
  );
}

function EmptyState({
  canEdit,
  disabledReason,
  busyKind,
  onQuickCreate,
  onCreate,
}: {
  canEdit: boolean;
  disabledReason?: string;
  busyKind: ListKind | null;
  onQuickCreate: (kind: ListKind) => void;
  onCreate: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Card className="mx-auto mt-2 max-w-xl px-5 py-7 text-center tablet:px-8">
      <h3 className="mt-0 mb-2 text-lg font-bold text-ink">{t('lists.empty.title')}</h3>
      <p className="mt-0 mb-5 leading-relaxed text-ink-soft">{t('lists.empty.body')}</p>
      <div
        role="group"
        aria-label={t('lists.empty.quickLabel')}
        className="flex flex-col flex-wrap justify-center gap-2 tablet:flex-row"
      >
        {LIST_KINDS.map((kind) => (
          <Button
            key={kind}
            disabled={!canEdit || (busyKind !== null && busyKind !== kind)}
            loading={busyKind === kind}
            title={canEdit ? undefined : disabledReason}
            onClick={() => onQuickCreate(kind)}
          >
            <span aria-hidden="true">{KIND_ICONS[kind]}</span>
            {t(`lists.empty.quick.${kind}`)}
          </Button>
        ))}
      </div>
      <Button
        variant="ghost"
        className="mt-3"
        disabled={!canEdit}
        title={canEdit ? undefined : disabledReason}
        onClick={onCreate}
      >
        {t('lists.toolbar.new')}
      </Button>
    </Card>
  );
}
