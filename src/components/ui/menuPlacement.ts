// Where a MenuButton popover goes (PHONE-1, LIST-4 owner bug 30.11). The popover is
// `position: fixed`, so no scrolling or clipping ancestor (the app's <main> scroll area, a card)
// can cut it off; these numbers keep it fully inside the window instead.

/** Space kept between the popover and the window edges, in px. */
export const MENU_VIEWPORT_MARGIN = 8;
/** Gap between the trigger and the popover, in px. */
export const MENU_TRIGGER_GAP = 6;

export interface MenuRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface MenuPlacement {
  /**
   * `down` below the trigger, `up` above it, `shifted` moved up from below just enough to fit the
   * window (it may cover the trigger), `scroll` as tall as the window and scrolling.
   */
  placement: 'down' | 'up' | 'shifted' | 'scroll';
  /** Window coordinates of the popover's top-left corner (CSS px, for `position: fixed`). */
  top: number;
  left: number;
  /** Set only for `scroll`: the popover's max height. */
  maxHeight: number | null;
}

/**
 * Places a `width` × `height` popover for a trigger at `trigger` in a `viewport` (the window):
 * below the trigger when it fits; else above it when it fits there; else as low as possible while
 * still fully visible; a popover taller than the window scrolls. Horizontally it lines up with the
 * trigger's inline end (the left edge in RTL, the right edge in LTR) and is kept inside the window.
 */
export function placeMenu(
  trigger: MenuRect,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  rtl: boolean,
): MenuPlacement {
  const m = MENU_VIEWPORT_MARGIN;
  const gap = MENU_TRIGGER_GAP;
  const { width, height } = size;
  const maxBottom = viewport.height - m;

  let placement: MenuPlacement['placement'];
  let top: number;
  let maxHeight: number | null = null;
  if (trigger.bottom + gap + height <= maxBottom) {
    placement = 'down';
    top = trigger.bottom + gap;
  } else if (trigger.top - gap - height >= m) {
    placement = 'up';
    top = trigger.top - gap - height;
  } else if (height <= viewport.height - 2 * m) {
    placement = 'shifted';
    top = maxBottom - height;
  } else {
    placement = 'scroll';
    top = m;
    maxHeight = Math.max(0, viewport.height - 2 * m);
  }

  const preferred = rtl ? trigger.left : trigger.right - width;
  const maxLeft = Math.max(m, viewport.width - m - width);
  const left = Math.min(Math.max(preferred, m), maxLeft);
  return { placement, top, left, maxHeight };
}
