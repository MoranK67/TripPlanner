import type { PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { cx } from '@/components/ui';

/** Marks a drag handle, so the page can put focus back on it after a drop. */
export const DRAG_HANDLE_ATTR = 'data-drag-handle';

export interface DragHandleProps {
  /** The item text or list title, for the label "גרירה לשינוי הסדר: …". */
  name: string;
  disabled: boolean;
  /** Why it is disabled (offline), shown as the tooltip. */
  disabledReason?: string;
  onPointerDown: (e: PointerEvent<HTMLButtonElement>) => void;
  className?: string;
}

/**
 * "⋮⋮" (LIST-9): the only place a row or a card can be dragged from. A real button with a 44 px
 * touch target on touch screens; `touch-action: none` on the handle alone, so the page still
 * scrolls everywhere else. Keyboard users move items with the menu or Alt+Arrow instead.
 */
export function DragHandle({
  name,
  disabled,
  disabledReason,
  onPointerDown,
  className,
}: DragHandleProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      {...{ [DRAG_HANDLE_ATTR]: '' }}
      aria-label={t('lists.drag.handle', { name })}
      disabled={disabled}
      title={disabled ? disabledReason : undefined}
      onPointerDown={onPointerDown}
      // Long press on a phone must not open the browser's context menu or callout.
      onContextMenu={(e) => e.preventDefault()}
      className={cx(
        'inline-flex h-9 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg border-0 bg-transparent p-0 text-[15px] leading-none tracking-[-0.2em] select-none [-webkit-touch-callout:none] active:cursor-grabbing enabled:hover:bg-panel/50 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:size-11',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-ink',
        className,
      )}
    >
      <span aria-hidden="true">⋮⋮</span>
    </button>
  );
}
