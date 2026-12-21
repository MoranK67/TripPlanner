// Drag-to-reorder engine for the lists page (LIST-9, docs/specs/trip-lists.md), modelled on the
// timetable's pointer engine (src/features/schedule/drag/usePointerDrag.ts):
//   - pointer events for mouse, pen and touch; a drag starts only from a handle (`touch-action:
//     none` on the handle), so touch needs no long press and the page still scrolls elsewhere;
//   - the sortable elements are measured once at drag start; one requestAnimationFrame loop does
//     the reads (auto-scroll, target index) and then the writes (transforms);
//   - no React re-render while dragging: the dragged element and the ones making room are moved
//     with inline `transform`s and marked with `data-sorting` (styled with Tailwind data variants);
//   - Escape or pointercancel puts everything back; a drop in the original place makes no call;
//   - after a drop the elements stay in their new places until the parent re-renders in the new
//     order (`orderKey` changes), so the optimistic update never flashes the old order.
// The pure index math lives in sortMath.ts; the engine is a plain object so the hook only wires it.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type PointerEvent,
  type RefObject,
} from 'react';
import {
  autoScrollStep,
  clampIndex,
  groupRange,
  landingOffset,
  moveIndex,
  shiftOffsets,
  targetIndex,
  type Box,
  type IndexRange,
  type Point,
  type SortMode,
} from './sortMath';

/** On each sortable element (a direct child of the container): its id. */
export const SORT_ID_ATTR = 'data-sort-id';
/** On each sortable element: its group; a drop is clamped to the dragged element's group. */
export const SORT_GROUP_ATTR = 'data-sort-group';
/** Set by the engine while sorting: `lifted` on the dragged element, `shift` on the others. */
export const SORTING_ATTR = 'data-sorting';

export interface SortDrop {
  id: string;
  /** Old and new index among all sortable elements, in DOM order. */
  from: number;
  to: number;
  /** New index inside the dragged element's group. */
  groupIndex: number;
  /** Every sortable id in the new DOM order. */
  ids: string[];
}

export interface SortableConfig {
  /** Parent of the sortable elements (`[data-sort-id]` children). */
  containerRef: RefObject<HTMLElement>;
  mode: SortMode;
  /** Off (offline, M7.3): presses on a handle do nothing and a running drag is cancelled. */
  enabled: boolean;
  /** Changes whenever the rendered order changes (e.g. the ids joined). */
  orderKey: string;
  /** Called once per drop that changes the order. */
  onDrop: (drop: SortDrop) => void;
  /** Pointer movement (px) before a press becomes a drag. */
  moveThreshold?: number;
}

export interface Sortable {
  /** For the handle's `onPointerDown`. The handle must be inside a sortable element. */
  onHandlePointerDown: (e: PointerEvent<HTMLElement>) => void;
}

interface Session {
  pointerId: number;
  elements: HTMLElement[];
  boxes: Box[];
  from: number;
  range: IndexRange;
  to: number;
  start: Point;
  pointer: Point;
  scroller: HTMLElement;
  scrollStart: Point;
  /** Furthest scroll position at drag start: the lifted element must not grow the page. */
  maxScrollY: number;
  started: boolean;
  raf: number | undefined;
}

const SHIFT_TRANSITION = 'transform 160ms ease';
/** How long a dropped element may wait for the new order before it is put back anyway. */
const SETTLE_TIMEOUT_MS = 1500;
const RETURN_MS = 180;
const DEFAULT_THRESHOLD = 4;

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** The nearest scrolling ancestor (the app's <main>), or the document's scroller. */
function scrollParent(element: HTMLElement): HTMLElement {
  // An ancestor that can scroll vertically and has something to scroll wins; otherwise the
  // first one that could (`overflow-x: auto` alone also computes `overflow-y: auto`).
  let candidate: HTMLElement | null = null;
  for (let el = element.parentElement; el; el = el.parentElement) {
    const { overflowY } = window.getComputedStyle(el);
    if (overflowY !== 'auto' && overflowY !== 'scroll' && overflowY !== 'overlay') continue;
    if (el.scrollHeight > el.clientHeight) return el;
    candidate ??= el;
  }
  return candidate ?? (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

function isDocumentScroller(el: HTMLElement): boolean {
  return el === document.scrollingElement || el === document.documentElement;
}

function scrollOf(el: HTMLElement): Point {
  return isDocumentScroller(el)
    ? { x: window.scrollX, y: window.scrollY }
    : { x: el.scrollLeft, y: el.scrollTop };
}

function viewOf(el: HTMLElement): { top: number; bottom: number } {
  if (isDocumentScroller(el)) return { top: 0, bottom: window.innerHeight };
  const rect = el.getBoundingClientRect();
  return { top: rect.top, bottom: rect.bottom };
}

function maxScrollOf(el: HTMLElement): number {
  const height = isDocumentScroller(el) ? window.innerHeight : el.clientHeight;
  return Math.max(0, el.scrollHeight - height);
}

function scrollStep(el: HTMLElement, dy: number) {
  if (isDocumentScroller(el)) window.scrollBy?.(0, dy);
  else el.scrollBy?.(0, dy);
}

function translate(p: Point): string {
  return p.x === 0 && p.y === 0 ? '' : `translate3d(${p.x}px, ${p.y}px, 0)`;
}

function sortableChildren(container: HTMLElement): HTMLElement[] {
  return Array.from(container.children).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute(SORT_ID_ATTR),
  );
}

interface SortEngine {
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  /** The parent rendered a new order. */
  orderChanged: () => void;
  /** Ends a running drag without a drop. */
  cancel: () => void;
  dispose: () => void;
}

/** The engine: plain DOM code, reading the latest config through `getConfig`. */
export function createSortEngine(getConfig: () => SortableConfig): SortEngine {
  let session: Session | null = null;
  /** Elements still carrying engine styles after a drag (until reset). */
  let touched: HTMLElement[] = [];
  let settleTimer: number | undefined;
  let removeListeners = () => {};

  function reset(animate: boolean) {
    window.clearTimeout(settleTimer);
    const elements = touched;
    if (elements.length === 0) return;
    const transition = animate && !reducedMotion() ? `transform ${RETURN_MS}ms ease` : '';
    for (const el of elements) {
      el.style.transition = transition;
      el.style.transform = '';
    }
    const clear = () => {
      for (const el of elements) {
        el.style.transition = '';
        el.removeAttribute(SORTING_ATTR);
      }
      if (touched === elements) touched = [];
    };
    if (transition) settleTimer = window.setTimeout(clear, RETURN_MS);
    else clear();
  }

  /** One step of a running drag: auto-scroll (optional), target index, transforms. */
  function update(s: Session, autoScroll: boolean) {
    const { mode } = getConfig();
    // Reads …
    if (autoScroll) {
      const view = viewOf(s.scroller);
      const step = autoScrollStep(s.pointer.y, view.top, view.bottom);
      const current = scrollOf(s.scroller).y;
      if (step < 0 ? current > 0 : step > 0 && current < s.maxScrollY) {
        scrollStep(s.scroller, step < 0 ? step : Math.min(step, s.maxScrollY - current));
      }
    }
    const scroll = scrollOf(s.scroller);
    const scrolled = { x: scroll.x - s.scrollStart.x, y: scroll.y - s.scrollStart.y };
    const content = { x: s.pointer.x + scrolled.x, y: s.pointer.y + scrolled.y };
    const to = clampIndex(targetIndex(s.boxes, s.from, content, mode), s.range);
    // … then writes.
    if (to !== s.to) {
      s.to = to;
      const offsets = shiftOffsets(s.boxes, s.from, to, mode);
      s.elements.forEach((el, i) => {
        if (i !== s.from) el.style.transform = translate(offsets[i] ?? { x: 0, y: 0 });
      });
    }
    const dragged = s.elements[s.from];
    if (dragged) {
      const dx = mode === 'list' ? 0 : s.pointer.x - s.start.x + scrolled.x;
      dragged.style.transform = translate({ x: dx, y: s.pointer.y - s.start.y + scrolled.y });
    }
  }

  function frame() {
    const s = session;
    if (!s?.started) return;
    update(s, true);
    s.raf = requestAnimationFrame(frame);
  }

  function begin(s: Session) {
    s.started = true;
    const transition = reducedMotion() ? '' : SHIFT_TRANSITION;
    s.elements.forEach((el, i) => {
      el.setAttribute(SORTING_ATTR, i === s.from ? 'lifted' : 'shift');
      el.style.transition = i === s.from ? '' : transition;
    });
    touched = s.elements;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'grabbing';
    s.raf = requestAnimationFrame(frame);
  }

  function finish(drop: boolean) {
    const s = session;
    if (!s) return;
    session = null;
    removeListeners();
    removeListeners = () => {};
    if (s.raf !== undefined) cancelAnimationFrame(s.raf);
    if (!s.started) return;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    const cfg = getConfig();
    if (!drop || s.to === s.from || !cfg.enabled) {
      reset(true);
      return;
    }
    // Hold the dropped element in its new slot until the parent renders the new order.
    const dragged = s.elements[s.from];
    if (dragged) {
      dragged.style.transition = reducedMotion() ? '' : SHIFT_TRANSITION;
      dragged.style.transform = translate(landingOffset(s.boxes, s.from, s.to, cfg.mode));
    }
    settleTimer = window.setTimeout(() => reset(false), SETTLE_TIMEOUT_MS);
    const ids = s.elements.map((el) => el.getAttribute(SORT_ID_ATTR) ?? '');
    const id = ids[s.from] ?? '';
    const next = moveIndex(ids, s.from, s.to);
    cfg.onDrop({ id, from: s.from, to: s.to, groupIndex: s.to - s.range.start, ids: next });
  }

  function onPointerDown(e: PointerEvent<HTMLElement>) {
    const cfg = getConfig();
    const container = cfg.containerRef.current;
    if (!cfg.enabled || !container || session) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const element = e.currentTarget.closest<HTMLElement>(`[${SORT_ID_ATTR}]`);
    if (!element || element.parentElement !== container) return;
    const elements = sortableChildren(container);
    const from = elements.indexOf(element);
    if (from < 0) return;
    // Measure without the leftovers of a previous drop.
    reset(false);
    const keys = elements.map((el) => el.getAttribute(SORT_GROUP_ATTR) ?? '');
    const scroller = scrollParent(container);
    const pointer = { x: e.clientX, y: e.clientY };
    const s: Session = {
      pointerId: e.pointerId,
      elements,
      boxes: elements.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      }),
      from,
      range: groupRange(keys, from),
      to: from,
      start: pointer,
      pointer,
      scroller,
      scrollStart: scrollOf(scroller),
      maxScrollY: maxScrollOf(scroller),
      started: false,
      raf: undefined,
    };
    session = s;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Capture is an optimisation: the window listeners below still see every move.
    }

    const onMove = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== s.pointerId || session !== s) return;
      s.pointer = { x: ev.clientX, y: ev.clientY };
      if (s.started) {
        ev.preventDefault();
        return; // the frame loop picks up the new position
      }
      const moved = Math.hypot(ev.clientX - s.start.x, ev.clientY - s.start.y);
      if (moved >= (getConfig().moveThreshold ?? DEFAULT_THRESHOLD)) begin(s);
    };
    const onUp = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== s.pointerId) return;
      s.pointer = { x: ev.clientX, y: ev.clientY };
      if (s.started) {
        // The release position decides the drop; no extra auto-scroll step at release.
        if (s.raf !== undefined) cancelAnimationFrame(s.raf);
        s.raf = undefined;
        update(s, false);
      }
      finish(true);
    };
    const onCancel = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId === s.pointerId) finish(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && s.started) {
        ev.preventDefault();
        ev.stopPropagation();
        finish(false);
      }
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    removeListeners = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
    };
  }

  return {
    onPointerDown,
    orderChanged: () => {
      // A drop landed: drop its held styles before paint. A drag still running has stale
      // measurements (the data changed under it): cancel it.
      // A press that has not become a drag yet is cancelled too.
      if (session) finish(false);
      else reset(false);
    },
    cancel: () => finish(false),
    dispose: () => {
      finish(false);
      reset(false);
    },
  };
}

/** Wires a sort engine to a component: one engine per mount, always reading the latest config. */
export function useSortable(config: SortableConfig): Sortable {
  const configRef = useRef(config);
  const engineRef = useRef<SortEngine | null>(null);
  useLayoutEffect(() => {
    configRef.current = config;
  });
  useLayoutEffect(() => {
    const engine = createSortEngine(() => configRef.current);
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    engineRef.current?.orderChanged();
  }, [config.orderKey]);
  useEffect(() => {
    if (!config.enabled) engineRef.current?.cancel();
  }, [config.enabled]);
  const onHandlePointerDown = useCallback((e: PointerEvent<HTMLElement>) => {
    engineRef.current?.onPointerDown(e);
  }, []);
  return { onHandlePointerDown };
}
