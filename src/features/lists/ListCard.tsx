import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button, cx, Input, MenuButton, type MenuItem } from '@/components/ui';
import {
  canMoveListItem,
  LIST_ITEM_TEXT_MAX,
  listProgress,
  MAX_ITEMS_PER_LIST,
  moveListItemBy,
  moveListItemTo,
  normalizeListText,
  orderListItems,
  validateListItemText,
  type ListTextError,
  type TripListItem,
  type TripListWithItems,
} from '@/domain';
import {
  isPendingItem,
  useCreateItem,
  useDeleteItem,
  useReorderItems,
  useUpdateItem,
  useUpdateList,
} from './hooks';
import { DRAG_HANDLE_ATTR, DragHandle } from './DragHandle';
import { KIND_ICONS } from './kindIcons';
import { ITEM_ROW_ATTR, ListItemRow } from './ListItemRow';
import { LIST_MESSAGE_PARAMS, listTextErrorMessage } from './listMessages';
import { TextCounter } from './TextCounter';
import { useAnnouncement } from './useAnnouncement';
import { useListErrorToast } from './useListErrorToast';
import { useSortable } from './useSortable';

/** Attribute on a card's heading (focus target after a list is moved or deleted). */
export const LIST_HEADING_ATTR = 'data-list-heading';

/** What a card asks the page to do (the page owns the dialogs). */
export type ListCardAction =
  | { kind: 'edit'; focus: 'title' | 'kind' | 'color' }
  | { kind: 'copy' }
  | { kind: 'export' }
  | { kind: 'delete' }
  | { kind: 'move'; offset: -1 | 1 };

export interface ListCardProps {
  tripId: string;
  entry: TripListWithItems;
  /** 0-based place on the page and the number of lists, for the move actions. */
  index: number;
  total: number;
  canEdit: boolean;
  disabledReason?: string;
  onAction: (action: ListCardAction) => void;
  /** Focus the "פריט חדש" field once (right after the list was created). */
  focusNewItem?: boolean;
  onNewItemFocused?: () => void;
  /** Press on the card's "⋮⋮" handle (LIST-9): the page drags the card. */
  onDragHandlePointerDown?: (e: PointerEvent<HTMLButtonElement>) => void;
}

/** Where focus goes after the items re-render (a move or a check moves the row in the DOM). */
type FocusRequest =
  { itemId: string; target: 'menu' | 'checkbox' | 'handle' } | { itemId: null; target: 'new' };

/** Drag group of a row: placeholders apart, and checked apart from unchecked in a checklist. */
function sortGroupOf(item: TripListItem, checkable: boolean): string {
  if (isPendingItem(item)) return 'pending';
  if (!checkable) return 'all';
  return item.checked ? 'checked' : 'open';
}

/**
 * One list on the lists page (LIST-4): a header band in the list colour with the kind icon, the
 * title, the "7 מתוך 12" progress of a checklist and the list menu; the items (unchecked first,
 * then checked, struck through); and the "פריט חדש" field, which adds on Enter and keeps focus.
 * Items are dragged by their "⋮⋮" handle inside their group (LIST-9); the card's own handle in
 * the header is wired by the page, which drags the cards.
 */
export function ListCard({
  tripId,
  entry,
  index,
  total,
  canEdit,
  disabledReason,
  onAction,
  focusNewItem = false,
  onNewItemFocused,
  onDragHandlePointerDown,
}: ListCardProps) {
  const { t } = useTranslation();
  const { list } = entry;
  const titleId = useId();
  const kindId = useId();
  const cardRef = useRef<HTMLElement>(null);
  const newItemRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef<HTMLUListElement>(null);
  const showError = useListErrorToast();
  const updateList = useUpdateList(tripId);
  const updateItem = useUpdateItem(tripId);
  const deleteItem = useDeleteItem(tripId);
  const reorderItems = useReorderItems(tripId);
  const [announcement, setAnnouncement] = useAnnouncement();

  const items = orderListItems(entry.items, list.checkable);
  const progress = listProgress(entry.items);
  // Positions of saved items only: a placeholder still being created cannot be reordered yet.
  const saved = entry.items.filter((i) => !isPendingItem(i));

  const focusRequest = useRef<FocusRequest | null>(null);
  useLayoutEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    focusRequest.current = null;
    const card = cardRef.current;
    if (!card) return;
    if (request.target === 'new') {
      newItemRef.current?.focus();
      return;
    }
    const row = card.querySelector(`[${ITEM_ROW_ATTR}="${CSS.escape(request.itemId)}"]`);
    const selector =
      request.target === 'checkbox'
        ? 'input[type="checkbox"]'
        : request.target === 'handle'
          ? `[${DRAG_HANDLE_ATTR}]`
          : '[aria-haspopup="menu"]';
    row?.querySelector<HTMLElement>(selector)?.focus();
  });

  useEffect(() => {
    if (!focusNewItem) return;
    // After the create dialog closed (it returns focus to its opener first).
    const frame = requestAnimationFrame(() => {
      newItemRef.current?.focus();
      onNewItemFocused?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusNewItem, onNewItemFocused]);

  function toggle(item: TripListItem, checked: boolean) {
    // The row moves (checked items go last): keep focus on its checkbox.
    focusRequest.current = { itemId: item.id, target: 'checkbox' };
    updateItem.mutate({ id: item.id, patch: { checked } }, { onError: showError });
  }

  function move(item: TripListItem, offset: -1 | 1, via: 'menu' | 'keyboard') {
    if (!canMoveListItem(saved, list.checkable, item.id, offset)) return;
    const ids = moveListItemBy(saved, list.checkable, item.id, offset);
    // The row moves in the DOM: keep focus on the control the user was on.
    const active = document.activeElement;
    const onCheckbox =
      via === 'keyboard' && active instanceof HTMLInputElement && active.type === 'checkbox';
    const onHandle = via === 'keyboard' && active?.hasAttribute(DRAG_HANDLE_ATTR) === true;
    focusRequest.current = {
      itemId: item.id,
      target: onCheckbox ? 'checkbox' : onHandle ? 'handle' : 'menu',
    };
    reorderItems.mutate({ listId: list.id, ids }, { onError: showError });
    // Announce the new place among the visible order.
    const display = orderListItems(
      saved.map((i) => ({ ...i, position: ids.indexOf(i.id) })),
      list.checkable,
    );
    setAnnouncement(
      t('lists.items.moved', {
        text: item.text,
        position: display.findIndex((i) => i.id === item.id) + 1,
        total: display.length,
      }),
    );
  }

  /** Drop of a dragged row at `groupIndex` inside its group (LIST-9). */
  function drop(itemId: string, groupIndex: number) {
    const item = saved.find((i) => i.id === itemId);
    if (!item) return;
    const ids = moveListItemTo(saved, list.checkable, itemId, groupIndex);
    const before = orderListItems(saved, false).map((i) => i.id);
    if (ids.every((id, i) => id === before[i])) return;
    focusRequest.current = { itemId, target: 'handle' };
    reorderItems.mutate({ listId: list.id, ids }, { onError: showError });
    const display = orderListItems(
      saved.map((i) => ({ ...i, position: ids.indexOf(i.id) })),
      list.checkable,
    );
    setAnnouncement(
      t('lists.drag.moved', {
        position: display.findIndex((i) => i.id === itemId) + 1,
        total: display.length,
      }),
    );
  }

  const sortable = useSortable({
    containerRef: itemsRef,
    mode: 'list',
    enabled: canEdit,
    orderKey: items.map((i) => i.id).join('|'),
    onDrop: ({ id, groupIndex }) => drop(id, groupIndex),
  });

  function remove(item: TripListItem) {
    const at = items.findIndex((i) => i.id === item.id);
    const neighbor = items[at + 1] ?? items[at - 1];
    focusRequest.current =
      neighbor && !isPendingItem(neighbor)
        ? { itemId: neighbor.id, target: 'menu' }
        : { itemId: null, target: 'new' };
    deleteItem.mutate(item.id, { onError: showError });
  }

  const menuItems: MenuItem[] = [
    {
      id: 'rename',
      label: t('lists.card.rename'),
      disabled: !canEdit,
      disabledReason,
      onSelect: () => onAction({ kind: 'edit', focus: 'title' }),
    },
    {
      id: 'color',
      label: t('lists.card.color'),
      disabled: !canEdit,
      disabledReason,
      icon: (
        <span
          className="size-3.5 rounded-full border border-block-edge/20"
          style={{ backgroundColor: list.color }}
        />
      ),
      onSelect: () => onAction({ kind: 'edit', focus: 'color' }),
    },
    {
      id: 'kind',
      label: t('lists.card.kind'),
      disabled: !canEdit,
      disabledReason,
      onSelect: () => onAction({ kind: 'edit', focus: 'kind' }),
    },
    {
      id: 'checkable',
      label: t('lists.card.checkable'),
      checked: list.checkable,
      disabled: !canEdit,
      disabledReason,
      onSelect: () =>
        updateList.mutate(
          { id: list.id, patch: { checkable: !list.checkable } },
          { onError: showError },
        ),
    },
    {
      id: 'earlier',
      label: t('lists.card.moveEarlier'),
      disabled: !canEdit || index === 0,
      disabledReason: canEdit ? undefined : disabledReason,
      onSelect: () => onAction({ kind: 'move', offset: -1 }),
    },
    {
      id: 'later',
      label: t('lists.card.moveLater'),
      disabled: !canEdit || index >= total - 1,
      disabledReason: canEdit ? undefined : disabledReason,
      onSelect: () => onAction({ kind: 'move', offset: 1 }),
    },
    {
      id: 'copy',
      label: t('lists.card.copy'),
      disabled: !canEdit,
      disabledReason,
      onSelect: () => onAction({ kind: 'copy' }),
    },
    { id: 'export', label: t('lists.card.export'), onSelect: () => onAction({ kind: 'export' }) },
    {
      id: 'delete',
      label: t('lists.card.delete'),
      tone: 'danger',
      disabled: !canEdit,
      disabledReason,
      onSelect: () => onAction({ kind: 'delete' }),
    },
  ];

  return (
    <article
      ref={cardRef}
      aria-labelledby={titleId}
      aria-describedby={kindId}
      // No overflow clipping here: the list and item menus open below their buttons and must be
      // able to extend past the card (owner bug 30.11). The header band rounds its own corners.
      className="rounded-[var(--radius-card)] border border-line bg-panel shadow-[var(--shadow-card)]"
    >
      <header
        className={cx(
          'flex items-start gap-2 rounded-t-[calc(var(--radius-card)-1px)] py-1.5 pe-1 text-block-ink',
          onDragHandlePointerDown ? 'ps-1' : 'ps-3.5',
        )}
        style={{ backgroundColor: list.color }}
      >
        {onDragHandlePointerDown && (
          <DragHandle
            name={list.title}
            disabled={!canEdit}
            disabledReason={disabledReason}
            onPointerDown={onDragHandlePointerDown}
            className="-me-1 text-block-ink-soft"
          />
        )}
        <span aria-hidden="true" className="mt-2 shrink-0 text-[17px] leading-none">
          {KIND_ICONS[list.kind]}
        </span>
        <div className="min-w-0 flex-1 py-1.5">
          <h3
            id={titleId}
            tabIndex={-1}
            {...{ [LIST_HEADING_ATTR]: list.id }}
            className="m-0 text-[15.5px] leading-snug font-semibold [overflow-wrap:anywhere] outline-none focus-visible:underline"
          >
            {list.title}
          </h3>
          <p id={kindId} className="m-0 text-[12px] text-block-ink-soft">
            {t('lists.kinds.' + list.kind)}
          </p>
        </div>
        {list.checkable && (
          <p
            role="status"
            className="m-0 mt-2 shrink-0 rounded-full bg-panel/60 px-2 py-0.5 text-[12.5px] font-medium whitespace-nowrap tabular-nums"
          >
            <span aria-hidden="true">
              {t('lists.card.progress', { checked: progress.checked, total: progress.total })}
            </span>
            <span className="sr-only">
              {t('lists.card.progressLabel', {
                checked: progress.checked,
                total: progress.total,
              })}
            </span>
          </p>
        )}
        <MenuButton
          label={t('lists.card.menu', { title: list.title })}
          items={menuItems}
          className="shrink-0"
        />
      </header>

      <p role="status" className="sr-only">
        {announcement}
      </p>

      {items.length === 0 ? (
        <p className="m-0 px-3.5 pt-3 pb-1 text-[13.5px] text-ink-soft">{t('lists.items.empty')}</p>
      ) : (
        <ul
          ref={itemsRef}
          aria-label={t('lists.items.label', { title: list.title })}
          className="m-0 list-none p-0"
        >
          {items.map((item) => {
            const pending = isPendingItem(item);
            return (
              <ListItemRow
                key={item.id}
                item={item}
                checkable={list.checkable}
                pending={pending}
                canEdit={canEdit}
                disabledReason={disabledReason}
                canMoveUp={!pending && canMoveListItem(saved, list.checkable, item.id, -1)}
                canMoveDown={!pending && canMoveListItem(saved, list.checkable, item.id, 1)}
                onToggle={(checked) => toggle(item, checked)}
                onSaveText={(text) =>
                  updateItem.mutate({ id: item.id, patch: { text } }, { onError: showError })
                }
                onDelete={() => remove(item)}
                onMove={(offset, via) => move(item, offset, via)}
                sortGroup={sortGroupOf(item, list.checkable)}
                onDragHandlePointerDown={pending ? undefined : sortable.onHandlePointerDown}
              />
            );
          })}
        </ul>
      )}

      <NewItemForm
        tripId={tripId}
        listId={list.id}
        listTitle={list.title}
        full={entry.items.length >= MAX_ITEMS_PER_LIST}
        canEdit={canEdit}
        disabledReason={disabledReason}
        inputRef={newItemRef}
      />
    </article>
  );
}

/** "פריט חדש": Enter adds the item and keeps focus in the field, for fast typing. */
function NewItemForm({
  tripId,
  listId,
  listTitle,
  full,
  canEdit,
  disabledReason,
  inputRef,
}: {
  tripId: string;
  listId: string;
  listTitle: string;
  full: boolean;
  canEdit: boolean;
  disabledReason?: string;
  inputRef: RefObject<HTMLInputElement>;
}) {
  const { t } = useTranslation();
  const showError = useListErrorToast();
  const createItem = useCreateItem(tripId);
  const errorId = useId();
  const noteId = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState<ListTextError | null>(null);
  const disabled = !canEdit || full;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (disabled) return;
    const normalized = normalizeListText(text);
    const invalid = validateListItemText(normalized);
    if (invalid !== null) {
      // An empty Enter is a no-op, not an error (the user just pressed Enter twice).
      if (invalid !== 'empty') setError(invalid);
      return;
    }
    createItem.mutate({ listId, text: normalized }, { onError: showError });
    setText('');
    setError(null);
    inputRef.current?.focus();
  }

  const note = full ? t('lists.items.full', LIST_MESSAGE_PARAMS) : null;
  const describedBy = [error !== null && errorId, note && noteId].filter(Boolean).join(' ');

  return (
    <form noValidate onSubmit={submit} className="px-3 pt-2 pb-3">
      <div className="flex items-center gap-1.5">
        <Input
          ref={inputRef}
          value={text}
          disabled={disabled}
          title={canEdit ? undefined : disabledReason}
          placeholder={t('lists.items.newPlaceholder')}
          aria-label={t('lists.items.newLabelIn', { title: listTitle })}
          aria-invalid={error !== null || undefined}
          aria-describedby={describedBy || undefined}
          enterKeyHint="enter"
          autoComplete="off"
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          className="min-h-10 py-2 text-[14.5px]"
        />
        <Button
          type="submit"
          size="icon"
          variant="soft"
          disabled={disabled}
          aria-label={t('lists.items.addLabel')}
          className="shrink-0"
        >
          <span aria-hidden="true">+</span>
        </Button>
      </div>
      {error !== null && (
        <p id={errorId} className="mt-1 mb-0 text-[12.5px] text-danger-ink">
          {listTextErrorMessage(error, LIST_ITEM_TEXT_MAX, t)}
        </p>
      )}
      {note && (
        <p id={noteId} className="mt-1 mb-0 text-[12.5px] text-ink-soft">
          {note}
        </p>
      )}
      <TextCounter text={text} max={LIST_ITEM_TEXT_MAX} />
    </form>
  );
}
