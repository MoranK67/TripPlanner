import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { cx, Input, MenuButton, type MenuItem } from '@/components/ui';
import {
  LIST_ITEM_TEXT_MAX,
  normalizeListText,
  validateListItemText,
  type ListTextError,
  type TripListItem,
} from '@/domain';
import { DragHandle } from './DragHandle';
import { listTextErrorMessage } from './listMessages';
import { TextCounter } from './TextCounter';
import { SORT_GROUP_ATTR, SORT_ID_ATTR } from './useSortable';

/** Marks the row element, so the card can move focus back to a row after it re-renders. */
export const ITEM_ROW_ATTR = 'data-list-item';

export interface ListItemRowProps {
  item: TripListItem;
  /** The list has checkboxes ("עם סימון ✓"); otherwise the item shows a bullet. */
  checkable: boolean;
  /** Still being created (optimistic placeholder): shown, but not editable yet. */
  pending: boolean;
  canEdit: boolean;
  /** Why editing is off (offline), for the disabled controls' `title`. */
  disabledReason?: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onToggle: (checked: boolean) => void;
  /** Saves a new text (already normalized and valid). */
  onSaveText: (text: string) => void;
  onDelete: () => void;
  /** −1 = up, +1 = down (inside the item's group: unchecked or checked). */
  onMove: (offset: -1 | 1, via: 'menu' | 'keyboard') => void;
  /** Drag group (LIST-9): a row can only be dropped among rows of the same group. */
  sortGroup: string;
  /** Press on the "⋮⋮" handle; without it (a placeholder) the row has no handle. */
  onDragHandlePointerDown?: (e: PointerEvent<HTMLButtonElement>) => void;
}

/**
 * One item of a list (LIST-4): a real checkbox with the text as its label (struck through when
 * checked) or a bullet, and a "⋯" menu with edit, move up / down and delete. Inline edit: Enter or
 * leaving the field saves, Esc cancels. Alt+↑ / Alt+↓ move the item from the keyboard; the "⋮⋮"
 * handle at the start of the row drags it (LIST-9, the card runs the drag).
 */
export function ListItemRow({
  item,
  checkable,
  pending,
  canEdit,
  disabledReason,
  canMoveUp,
  canMoveDown,
  onToggle,
  onSaveText,
  onDelete,
  onMove,
  sortGroup,
  onDragHandlePointerDown,
}: ListItemRowProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const editable = canEdit && !pending;
  const rowRef = useRef<HTMLLIElement>(null);
  // After Enter / Esc in the edit field, focus goes back to the item's menu button (the field is
  // gone); after leaving the field with a click or Tab, it stays where the user put it.
  const refocusMenu = useRef(false);
  useEffect(() => {
    if (editing || !refocusMenu.current) return;
    refocusMenu.current = false;
    rowRef.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
  }, [editing]);

  function onKeyDown(e: KeyboardEvent<HTMLLIElement>) {
    if (editing || !editable || !e.altKey) return;
    // The "⋯" trigger and its open menu have their own arrow keys.
    if (e.target instanceof Element && e.target.closest('[aria-haspopup="menu"], [role="menu"]')) {
      return;
    }
    if (e.key === 'ArrowUp' && canMoveUp) {
      e.preventDefault();
      onMove(-1, 'keyboard');
    } else if (e.key === 'ArrowDown' && canMoveDown) {
      e.preventDefault();
      onMove(1, 'keyboard');
    }
  }

  const items: MenuItem[] = [
    {
      id: 'edit',
      label: t('lists.items.edit'),
      disabled: !editable,
      disabledReason,
      onSelect: () => setEditing(true),
    },
    {
      id: 'up',
      label: t('lists.items.moveUp'),
      disabled: !editable || !canMoveUp,
      disabledReason: editable ? undefined : disabledReason,
      onSelect: () => onMove(-1, 'menu'),
    },
    {
      id: 'down',
      label: t('lists.items.moveDown'),
      disabled: !editable || !canMoveDown,
      disabledReason: editable ? undefined : disabledReason,
      onSelect: () => onMove(1, 'menu'),
    },
    {
      id: 'delete',
      label: t('lists.items.delete'),
      tone: 'danger',
      disabled: !editable,
      disabledReason,
      onSelect: onDelete,
    },
  ];

  const textClass = cx(
    'min-w-0 flex-1 text-[14.5px] leading-snug [overflow-wrap:anywhere]',
    item.checked && checkable && 'text-ink-soft line-through decoration-ink-soft',
  );

  return (
    <li
      ref={rowRef}
      {...{ [ITEM_ROW_ATTR]: item.id, [SORT_ID_ATTR]: item.id, [SORT_GROUP_ATTR]: sortGroup }}
      onKeyDown={onKeyDown}
      aria-busy={pending || undefined}
      className={cx(
        'flex items-start gap-1 border-b border-line ps-1 pe-1 last:border-b-0',
        // Lifted while dragged (LIST-9): above its neighbours, on the card's background.
        'data-[sorting=lifted]:relative data-[sorting=lifted]:z-10 data-[sorting=lifted]:rounded-lg data-[sorting=lifted]:bg-panel data-[sorting=lifted]:shadow-[var(--shadow-block-hover)]',
        pending && 'opacity-60',
      )}
    >
      {onDragHandlePointerDown && !editing ? (
        <DragHandle
          name={item.text}
          disabled={!editable}
          disabledReason={disabledReason}
          onPointerDown={onDragHandlePointerDown}
          className="text-ink-soft"
        />
      ) : (
        // Same box as the handle, so the texts of all rows line up.
        <span aria-hidden="true" className="h-9 w-7 shrink-0 pointer-coarse:size-11" />
      )}
      {editing ? (
        <EditItemForm
          item={item}
          onDone={(text, refocus) => {
            setEditing(false);
            refocusMenu.current = refocus;
            if (text !== null && text !== item.text) onSaveText(text);
          }}
        />
      ) : checkable ? (
        <label
          className={cx(
            'flex min-h-11 min-w-0 flex-1 items-start gap-2.5 py-2.5',
            editable ? 'cursor-pointer' : 'cursor-default',
          )}
          title={canEdit ? undefined : disabledReason}
        >
          <input
            type="checkbox"
            checked={item.checked}
            disabled={!editable}
            onChange={(e) => onToggle(e.target.checked)}
            className="m-0 mt-px size-[18px] shrink-0 cursor-[inherit] accent-accent-ink"
          />
          <span className={textClass}>{item.text}</span>
        </label>
      ) : (
        <p className="m-0 flex min-h-11 min-w-0 flex-1 items-start gap-2.5 py-2.5">
          <span aria-hidden="true" className="w-[18px] shrink-0 text-center text-ink-soft">
            •
          </span>
          <span className={textClass}>{item.text}</span>
        </p>
      )}
      {!editing && !pending && (
        <MenuButton
          label={t('lists.items.menu', { text: item.text })}
          items={items}
          className="shrink-0"
        />
      )}
      {/* Keeps the row the same size while the item is saved, so nothing jumps when its menu
          button appears (same box as an icon Button). */}
      {!editing && pending && (
        <span aria-hidden="true" className="size-9 shrink-0 pointer-coarse:size-11" />
      )}
    </li>
  );
}

function EditItemForm({
  item,
  onDone,
}: {
  item: TripListItem;
  /** `text`: the new valid text, `null` = cancelled. `refocus`: ended with Enter / Esc. */
  onDone: (text: string | null, refocus: boolean) => void;
}) {
  const { t } = useTranslation();
  const errorId = useId();
  const [text, setText] = useState(item.text);
  const [error, setError] = useState<ListTextError | null>(null);
  // Enter / Esc end the edit; the blur that follows the unmount must not end it again.
  const done = useRef(false);

  function finish(value: string | null, refocus: boolean) {
    if (done.current) return;
    done.current = true;
    onDone(value, refocus);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const normalized = normalizeListText(text);
    const invalid = validateListItemText(normalized);
    if (invalid !== null) {
      setError(invalid);
      return;
    }
    finish(normalized, true);
  }

  return (
    <form noValidate onSubmit={submit} className="min-w-0 flex-1 py-1.5">
      <Input
        // Opened from the menu on purpose: the field the user asked for takes focus.
        autoFocus
        value={text}
        aria-label={t('lists.items.editLabel')}
        aria-invalid={error !== null || undefined}
        aria-describedby={error !== null ? errorId : undefined}
        enterKeyHint="done"
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(null, true);
          }
        }}
        onBlur={() => {
          // Leaving the field saves; an invalid text is dropped rather than trapping the user.
          const normalized = normalizeListText(text);
          finish(validateListItemText(normalized) === null ? normalized : null, false);
        }}
        className="min-h-10 py-1.5 text-[14.5px]"
      />
      {error !== null && (
        <p id={errorId} className="mt-1 mb-0 text-[12.5px] text-danger-ink">
          {listTextErrorMessage(error, LIST_ITEM_TEXT_MAX, t)}
        </p>
      )}
      <TextCounter text={text} max={LIST_ITEM_TEXT_MAX} />
    </form>
  );
}
