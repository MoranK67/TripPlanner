import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Button } from './Button';
import { cx } from './cx';
import { placeMenu } from './menuPlacement';

/** True when the trigger sits in right-to-left text (the popover lines up with its left edge). */
function isRtl(el: Element): boolean {
  const direction = getComputedStyle(el).direction;
  if (direction === 'rtl' || direction === 'ltr') return direction === 'rtl';
  return (el.closest('[dir]')?.getAttribute('dir') ?? document.documentElement.dir) === 'rtl';
}

export interface MenuItem {
  /** Stable key. */
  id: string;
  /** Visible text; also the item's accessible name. */
  label: string;
  onSelect: () => void;
  /**
   * Shown but not selectable (`aria-disabled`, still reachable with the arrows, as the ARIA
   * menu pattern recommends, so screen-reader users learn that the action exists).
   */
  disabled?: boolean;
  /** Why the item is disabled (e.g. offline); shown under the label and used as its description. */
  disabledReason?: string;
  /** `danger` for destructive actions (delete). */
  tone?: 'default' | 'danger';
  /**
   * Makes the item a `menuitemradio` with this `aria-checked` state, marked with a ✓ (a choice
   * such as the bank's tag filter, DES-1). Leave it out for plain actions.
   */
  checked?: boolean;
  /** Decoration before the label (e.g. a colour dot); hidden from screen readers. */
  icon?: ReactNode;
}

export interface MenuButtonProps {
  /** Accessible name of the trigger, e.g. "פעולות נוספות". */
  label: string;
  items: readonly MenuItem[];
  /** Visible trigger content. Default: a "⋯" symbol (then `label` names it). */
  trigger?: ReactNode;
  /** Optional muted text at the top of the popover (e.g. the trip's dates); describes the menu. */
  note?: ReactNode;
  /**
   * `icon` (default): a round icon button named by `label`. `text`: a small outlined pill whose
   * visible `trigger` content is its accessible name (WCAG 2.5.3); `label` then names the menu.
   */
  triggerVariant?: 'icon' | 'text';
  className?: string;
}

/**
 * Menu button (ARIA APG "menu button" pattern, PHONE-1): a trigger with `aria-haspopup="menu"`
 * opens a popover `role="menu"` of `role="menuitem"` buttons.
 * Keyboard: Enter / Space / ↓ on the trigger open it on the first item, ↑ on the last; inside,
 * ↑ / ↓ move (wrapping), Home / End jump, Enter / Space choose, Esc and Tab close (Tab does not
 * move on to the next element; focus lands on the trigger). Focus returns
 * to the trigger whenever the menu closes from inside it (choosing an item included, so a dialog
 * opened by the item gives focus back to the trigger). A press outside closes it in place.
 * The popover is `position: fixed` (never clipped by a scroll area or card around the trigger),
 * aligned to the trigger's inline end so it works in RTL and LTR, and always fully on screen: below
 * the trigger, else above it, else moved up to fit; only a menu taller than the window scrolls.
 */
export function MenuButton({
  label,
  items,
  trigger,
  note,
  triggerVariant = 'icon',
  className,
}: MenuButtonProps) {
  const textTrigger = triggerVariant === 'text';
  const baseId = useId();
  const triggerId = `${baseId}-trigger`;
  const menuId = `${baseId}-menu`;
  const noteId = `${baseId}-note`;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [open, setOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  // Which item to focus once the menu has rendered (set when it opens).
  const pendingFocus = useRef<'first' | 'last' | null>(null);

  // Keep the whole popover on screen (LIST-4 owner bug 30.11). It is `position: fixed` at window
  // coordinates from the trigger, so no scroll area or card around the trigger can clip it, and
  // `placeMenu` keeps it inside the window: below the trigger, else above, else moved up to fit,
  // else scrolling. Applied to the DOM before paint (no jump), and again while anything scrolls or
  // the window resizes, so it follows the trigger.
  useLayoutEffect(() => {
    const popover = popoverRef.current;
    const trigger = triggerRef.current;
    if (!open || !popover || !trigger) return;
    function place() {
      if (!popover || !trigger) return;
      popover.style.maxHeight = '';
      const size = popover.getBoundingClientRect();
      const result = placeMenu(
        trigger.getBoundingClientRect(),
        { width: size.width, height: size.height },
        { width: window.innerWidth, height: window.innerHeight },
        isRtl(trigger),
      );
      popover.dataset.placement = result.placement;
      popover.style.maxHeight = result.maxHeight === null ? '' : `${result.maxHeight}px`;
      popover.style.top = `${result.top}px`;
      popover.style.left = `${result.left}px`;
      // A transformed or filtered ancestor makes `fixed` relative to itself instead of the window
      // (e.g. a dialog during its opening animation): correct by where the popover really landed.
      const landed = popover.getBoundingClientRect();
      const dx = landed.left - result.left;
      const dy = landed.top - result.top;
      if (dx !== 0 || dy !== 0) {
        popover.style.top = `${result.top - dy}px`;
        popover.style.left = `${result.left - dx}px`;
      }
    }
    place();
    // Scrolling the menu's own list must not re-place it (that would reset its scroll position).
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && popover.contains(e.target)) return;
      place();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('resize', place);
    };
  }, [open]);

  useEffect(() => {
    const target = pendingFocus.current;
    if (!open || target === null) return;
    pendingFocus.current = null;
    const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    (target === 'last' ? items.at(-1) : items[0])?.focus();
  }, [open]);

  // A press anywhere outside closes the menu without moving focus (the user is pointing elsewhere).
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent | MouseEvent) {
      if (e.target instanceof Node && wrapperRef.current?.contains(e.target)) return;
      setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('mousedown', onPointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('mousedown', onPointerDown, true);
    };
  }, [open]);

  function openAt(focus: 'first' | 'last') {
    pendingFocus.current = focus;
    setOpen(true);
  }

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }

  function choose(item: MenuItem) {
    if (item.disabled) return;
    // Focus goes back to the trigger first, so a dialog opened by the item restores it there.
    close(true);
    item.onSelect();
  }

  function onTriggerKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openAt('first');
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      openAt('last');
    }
  }

  function onMenuKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const count = items.length;
    const current = itemRefs.current.findIndex((el) => el === document.activeElement);
    const move = (index: number) => itemRefs.current[(index + count) % count]?.focus();
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        move(current + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        move(current < 0 ? count - 1 : current - 1);
        break;
      case 'Home':
        e.preventDefault();
        move(0);
        break;
      case 'End':
        e.preventDefault();
        move(count - 1);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        close(true);
        break;
      case 'Tab':
        // Tab / Shift+Tab leave the menu: it closes and focus goes back to the trigger (rather
        // than to the element after the item, which is unmounted with the menu), so the next Tab
        // continues from the trigger in the page's normal order.
        e.preventDefault();
        close(true);
        break;
      default:
    }
  }

  return (
    <div ref={wrapperRef} className={cx('relative', className)}>
      <Button
        ref={triggerRef}
        id={triggerId}
        variant="ghost"
        size={textTrigger ? 'sm' : 'icon'}
        aria-label={textTrigger ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onKeyDown={onTriggerKeyDown}
        // Mouse / touch toggle. Keyboard Enter / Space are handled on key down (which cancels the
        // button's own click), so the menu opens on its first item.
        onClick={() => (open ? close(false) : openAt('first'))}
        className={cx(
          // An outline drawn as an inset ring (the Button's own `border-0` would win over a border).
          textTrigger && 'max-w-full gap-1.5 text-ink ring-1 ring-line-strong ring-inset',
          open && 'bg-line text-ink',
        )}
      >
        {trigger ?? (
          <span aria-hidden="true" className="text-xl font-bold">
            ⋯
          </span>
        )}
      </Button>
      {open && (
        <div
          ref={popoverRef}
          // Window coordinates are set before paint by the placement effect above.
          className="fixed z-[1500] w-max max-w-[calc(100vw-16px)] min-w-52 overflow-y-auto rounded-[var(--radius-field)] border border-line bg-panel py-1.5 text-ink shadow-[var(--shadow-pop)] motion-safe:animate-fade-in"
        >
          {note && (
            <p
              id={noteId}
              className="m-0 border-b border-line px-4 pt-1.5 pb-2.5 text-[13px] text-ink-soft"
            >
              {note}
            </p>
          )}
          <div
            id={menuId}
            role="menu"
            // A text trigger names itself by its current value ("סינון: הכול"), so the menu takes
            // the general label instead.
            aria-labelledby={textTrigger ? undefined : triggerId}
            aria-label={textTrigger ? label : undefined}
            aria-describedby={note ? noteId : undefined}
            onKeyDown={onMenuKeyDown}
          >
            {items.map((item, i) => {
              const labelId = `${baseId}-item-${i}`;
              const reasonId = `${baseId}-reason-${i}`;
              const showReason = item.disabled && item.disabledReason;
              const radio = item.checked !== undefined;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[i] = el;
                  }}
                  type="button"
                  role={radio ? 'menuitemradio' : 'menuitem'}
                  aria-checked={radio ? item.checked : undefined}
                  tabIndex={-1}
                  aria-disabled={item.disabled || undefined}
                  aria-labelledby={labelId}
                  aria-describedby={showReason ? reasonId : undefined}
                  onClick={() => choose(item)}
                  className={cx(
                    'flex min-h-10 w-full cursor-pointer flex-col items-start justify-center border-0 bg-transparent px-4 py-2 text-start text-sm font-medium outline-none pointer-coarse:min-h-11',
                    'focus-visible:bg-accent-soft hover:bg-line',
                    item.tone === 'danger' ? 'text-danger-ink' : 'text-ink',
                    item.disabled && 'cursor-not-allowed opacity-55',
                  )}
                >
                  {radio || item.icon ? (
                    <span className="flex items-center gap-2">
                      {radio && (
                        <span aria-hidden="true" className="w-3.5 shrink-0 text-accent-ink">
                          {item.checked ? '✓' : ''}
                        </span>
                      )}
                      {item.icon && (
                        <span aria-hidden="true" className="flex shrink-0">
                          {item.icon}
                        </span>
                      )}
                      <span id={labelId}>{item.label}</span>
                    </span>
                  ) : (
                    <span id={labelId}>{item.label}</span>
                  )}
                  {showReason && (
                    <span
                      id={reasonId}
                      className="text-xs leading-snug font-normal whitespace-normal text-ink-soft"
                    >
                      {item.disabledReason}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
