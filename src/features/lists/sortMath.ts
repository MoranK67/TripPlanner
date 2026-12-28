// Pure index math for drag-to-reorder on the lists page (LIST-9, docs/specs/trip-lists.md).
// No DOM access here: the engine (useSortable.ts) measures the elements once when a drag starts
// and passes plain boxes in. Boxes are in client (viewport) coordinates at drag start; the pointer
// is passed in the same coordinates, already corrected for any scrolling since then.

export interface Point {
  x: number;
  y: number;
}

/** The part of a DOMRect the math needs. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * `list`: one vertical column (the items of a list), only the pointer's y matters.
 * `grid`: cards in reading order over one or more columns (RTL or LTR, the DOM order decides).
 */
export type SortMode = 'list' | 'grid';

export interface IndexRange {
  /** First index of the range. */
  start: number;
  /** Last index of the range (inclusive). */
  end: number;
}

/**
 * The run of neighbours around `index` with the same group key: an item can only be dropped
 * inside its own group (unchecked or checked items of a checkable list; placeholders are a group
 * of their own). Returns `{ start: index, end: index }` for an out-of-range index.
 */
export function groupRange(keys: readonly string[], index: number): IndexRange {
  if (index < 0 || index >= keys.length) return { start: index, end: index };
  const key = keys[index];
  let start = index;
  let end = index;
  while (start > 0 && keys[start - 1] === key) start--;
  while (end < keys.length - 1 && keys[end + 1] === key) end++;
  return { start, end };
}

export function clampIndex(index: number, range: IndexRange): number {
  return Math.min(range.end, Math.max(range.start, index));
}

function centerY(box: Box): number {
  return box.top + box.height / 2;
}

/** Distance from `p` to the box (0 inside it). */
function distanceToBox(p: Point, box: Box): number {
  const dx = Math.max(box.left - p.x, 0, p.x - (box.left + box.width));
  const dy = Math.max(box.top - p.y, 0, p.y - (box.top + box.height));
  return Math.hypot(dx, dy);
}

/**
 * The index the dragged element (`from`) would get if dropped at `pointer`, before clamping to
 * its group. `list`: the number of other rows whose middle is above the pointer. `grid`: the slot
 * under the pointer, or the nearest slot when the pointer is in a gap or outside the cards.
 */
export function targetIndex(
  boxes: readonly Box[],
  from: number,
  pointer: Point,
  mode: SortMode,
): number {
  if (boxes.length === 0) return from;
  if (mode === 'list') {
    let index = 0;
    boxes.forEach((box, i) => {
      if (i !== from && centerY(box) < pointer.y) index++;
    });
    return index;
  }
  let best = from;
  let bestDistance = Infinity;
  boxes.forEach((box, i) => {
    const d = distanceToBox(pointer, box);
    if (d < bestDistance) {
      best = i;
      bestDistance = d;
    }
  });
  return best;
}

const ZERO: Point = { x: 0, y: 0 };

/**
 * How far each element moves to make room while `from` is held over `to` (index = element). The
 * dragged element itself gets {0, 0} here (it follows the pointer). `list`: the rows in between
 * slide by the dragged row's height. `grid`: the cards in between slide into the neighbouring slot.
 */
export function shiftOffsets(
  boxes: readonly Box[],
  from: number,
  to: number,
  mode: SortMode,
): Point[] {
  const source = boxes[from];
  return boxes.map((box, i) => {
    if (!source || i === from) return ZERO;
    const down = from < to && i > from && i <= to; // moves one slot earlier
    const up = to < from && i >= to && i < from; // moves one slot later
    if (!down && !up) return ZERO;
    if (mode === 'list') return { x: 0, y: down ? -source.height : source.height };
    const slot = boxes[down ? i - 1 : i + 1];
    return slot ? { x: slot.left - box.left, y: slot.top - box.top } : ZERO;
  });
}

/**
 * Where the dragged element lands when dropped at `to`, relative to its own place: the offset
 * that keeps it in its new slot until the list re-renders in the new order.
 */
export function landingOffset(
  boxes: readonly Box[],
  from: number,
  to: number,
  mode: SortMode,
): Point {
  const source = boxes[from];
  const target = boxes[to];
  if (!source || !target || from === to) return ZERO;
  if (mode === 'grid') return { x: target.left - source.left, y: target.top - source.top };
  let y = 0;
  if (to > from) for (let i = from + 1; i <= to; i++) y += boxes[i]?.height ?? 0;
  else for (let i = to; i < from; i++) y -= boxes[i]?.height ?? 0;
  return { x: 0, y };
}

/** Returns a copy of `values` with the element at `from` moved to `to` (both clamped). */
export function moveIndex<T>(values: readonly T[], from: number, to: number): T[] {
  const next = [...values];
  if (from < 0 || from >= next.length) return next;
  const [moved] = next.splice(from, 1) as [T];
  next.splice(Math.min(next.length, Math.max(0, to)), 0, moved);
  return next;
}

/** Edge zone (px) of the scroll area where a drag scrolls the page, and the fastest step. */
export const AUTO_SCROLL_EDGE = 56;
export const AUTO_SCROLL_MAX_STEP = 18;

/**
 * Vertical auto-scroll step for one animation frame: negative near the top edge of the scroll
 * area (`top`..`bottom`), positive near the bottom, 0 elsewhere. Faster the closer to the edge.
 */
export function autoScrollStep(
  pointerY: number,
  top: number,
  bottom: number,
  edge = AUTO_SCROLL_EDGE,
  maxStep = AUTO_SCROLL_MAX_STEP,
): number {
  // A short scroll area gets a smaller zone, so its middle never scrolls.
  const zone = bottom - top <= edge * 2 ? Math.max(0, (bottom - top) / 4) : edge;
  if (zone <= 0) return 0;
  if (pointerY < top + zone) {
    const depth = Math.min(1, (top + zone - pointerY) / zone);
    return -Math.ceil(depth * maxStep);
  }
  if (pointerY > bottom - zone) {
    const depth = Math.min(1, (pointerY - (bottom - zone)) / zone);
    return Math.ceil(depth * maxStep);
  }
  return 0;
}
