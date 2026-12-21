import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import {
  SORT_GROUP_ATTR,
  SORT_ID_ATTR,
  SORTING_ATTR,
  useSortable,
  type SortDrop,
} from './useSortable';

let frames: FrameRequestCallback[] = [];
function runFrames() {
  const pending = frames;
  frames = [];
  act(() => pending.forEach((cb) => cb(performance.now())));
}

const ROW_HEIGHT = 40;
const TOP = 100;

beforeEach(() => {
  frames = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  // Rows are stacked 40 px high from y = 100; cards sit in a two-column RTL grid; the scroller
  // spans the window height 0–600.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const el = this as HTMLElement;
    const index = Number(el.dataset.index);
    if (el.dataset.testid === 'scroller')
      return DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 600 });
    if (el.dataset.kind === 'row') {
      return DOMRect.fromRect({
        x: 0,
        y: TOP + index * ROW_HEIGHT,
        width: 300,
        height: ROW_HEIGHT,
      });
    }
    if (el.dataset.kind === 'card') {
      return DOMRect.fromRect({
        x: index % 2 === 0 ? 316 : 0,
        y: Math.floor(index / 2) * 216,
        width: 300,
        height: 200,
      });
    }
    return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

interface Row {
  id: string;
  group: string;
}

function Harness({
  rows,
  mode = 'list',
  enabled = true,
  onDrop,
}: {
  rows: Row[];
  mode?: 'list' | 'grid';
  enabled?: boolean;
  onDrop: (drop: SortDrop) => void;
}) {
  const ref = useRef<HTMLUListElement>(null);
  const sortable = useSortable({
    containerRef: ref,
    mode,
    enabled,
    orderKey: rows.map((r) => r.id).join('|'),
    onDrop,
  });
  return (
    <div data-testid="scroller" style={{ overflowY: 'auto' }}>
      <ul ref={ref}>
        {rows.map((row, i) => (
          <li
            key={row.id}
            data-testid={row.id}
            data-index={i}
            data-kind={mode === 'list' ? 'row' : 'card'}
            {...{ [SORT_ID_ATTR]: row.id, [SORT_GROUP_ATTR]: row.group }}
          >
            <button
              type="button"
              aria-label={`handle ${row.id}`}
              onPointerDown={sortable.onHandlePointerDown}
            >
              ⋮⋮
            </button>
            {row.id}
          </li>
        ))}
      </ul>
    </div>
  );
}

const FOUR: Row[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, group: 'all' }));

function setup(props: Partial<Parameters<typeof Harness>[0]> = {}) {
  const onDrop = vi.fn<(drop: SortDrop) => void>();
  const result = render(<Harness rows={FOUR} onDrop={onDrop} {...props} />);
  const scroller = screen.getByTestId('scroller');
  // 2000 px of content in a 600 px window; scrollBy moves scrollTop like a browser.
  Object.defineProperty(scroller, 'scrollHeight', { value: 2000 });
  Object.defineProperty(scroller, 'clientHeight', { value: 600 });
  const scrollBy = vi.fn((_x: number, y: number) => {
    scroller.scrollTop = Math.max(0, Math.min(1400, scroller.scrollTop + y));
  });
  scroller.scrollBy = scrollBy as unknown as typeof scroller.scrollBy;
  return { ...result, onDrop, scrollBy };
}

/** Middle of row `index` (list mode). */
function rowY(index: number) {
  return TOP + index * ROW_HEIGHT + ROW_HEIGHT / 2;
}

function press(id: string, x: number, y: number, pointerType = 'mouse') {
  fireEvent.pointerDown(screen.getByRole('button', { name: `handle ${id}` }), {
    pointerId: 1,
    pointerType,
    button: 0,
    clientX: x,
    clientY: y,
  });
}
function moveTo(x: number, y: number) {
  fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: y });
  runFrames();
}
function release(x: number, y: number) {
  fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y });
}

describe('useSortable (list)', () => {
  it('drops a row on a new place with the full new order', () => {
    const { onDrop } = setup();
    press('a', 10, rowY(0));
    moveTo(10, rowY(0) + 10);
    moveTo(10, rowY(2) + 5);
    release(10, rowY(2) + 5);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledWith({
      id: 'a',
      from: 0,
      to: 2,
      groupIndex: 2,
      ids: ['b', 'c', 'a', 'd'],
    });
  });

  it('lifts the dragged row and slides the others while dragging', () => {
    setup();
    press('a', 10, rowY(0));
    moveTo(10, rowY(1) + 5);
    expect(screen.getByTestId('a')).toHaveAttribute(SORTING_ATTR, 'lifted');
    expect(screen.getByTestId('a').style.transform).toBe('translate3d(0px, 45px, 0px)');
    expect(screen.getByTestId('b')).toHaveAttribute(SORTING_ATTR, 'shift');
    expect(screen.getByTestId('b').style.transform).toBe('translate3d(0px, -40px, 0px)');
    expect(screen.getByTestId('c').style.transform).toBe('');
  });

  it('makes no call when dropped in its own place, and puts everything back', () => {
    const { onDrop } = setup();
    press('b', 10, rowY(1));
    moveTo(10, rowY(2) + 5);
    moveTo(10, rowY(1));
    release(10, rowY(1));
    expect(onDrop).not.toHaveBeenCalled();
    expect(screen.getByTestId('b').style.transform).toBe('');
  });

  it('a press without moving is not a drag', () => {
    const { onDrop } = setup();
    press('a', 10, rowY(0));
    release(10, rowY(0) + 2);
    expect(onDrop).not.toHaveBeenCalled();
    expect(screen.getByTestId('a')).not.toHaveAttribute(SORTING_ATTR);
  });

  it('Escape cancels the drag', () => {
    const { onDrop } = setup();
    press('a', 10, rowY(0));
    moveTo(10, rowY(3));
    fireEvent.keyDown(window, { key: 'Escape' });
    release(10, rowY(3));
    expect(onDrop).not.toHaveBeenCalled();
    expect(screen.getByTestId('a').style.transform).toBe('');
    expect(screen.getByTestId('b').style.transform).toBe('');
  });

  it('a cancelled pointer (pointercancel) cancels the drag', () => {
    const { onDrop } = setup();
    press('a', 10, rowY(0), 'touch');
    moveTo(10, rowY(3));
    fireEvent.pointerCancel(window, { pointerId: 1 });
    release(10, rowY(3));
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('starts at once on touch (the handle has touch-action: none)', () => {
    const { onDrop } = setup();
    press('d', 10, rowY(3), 'touch');
    moveTo(10, rowY(0));
    release(10, rowY(0));
    expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ id: 'd', from: 3, to: 0 }));
  });

  it('keeps a drop inside the row group', () => {
    const rows: Row[] = [
      { id: 'a', group: 'open' },
      { id: 'b', group: 'open' },
      { id: 'p', group: 'pending' },
      { id: 'c', group: 'checked' },
      { id: 'd', group: 'checked' },
    ];
    const { onDrop } = setup({ rows });
    // An unchecked row dragged far down stops at the end of the unchecked rows.
    press('a', 10, rowY(0));
    moveTo(10, rowY(4) + 10);
    release(10, rowY(4) + 10);
    expect(onDrop).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'a', from: 0, to: 1, groupIndex: 1 }),
    );
    // A checked row dragged to the top stops at the first checked place.
    press('d', 10, rowY(4));
    moveTo(10, 0);
    release(10, 0);
    expect(onDrop).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'd', from: 4, to: 3, groupIndex: 0 }),
    );
  });

  it('does nothing when disabled (offline)', () => {
    const { onDrop } = setup({ enabled: false });
    press('a', 10, rowY(0));
    moveTo(10, rowY(3));
    release(10, rowY(3));
    expect(onDrop).not.toHaveBeenCalled();
    expect(screen.getByTestId('a')).not.toHaveAttribute(SORTING_ATTR);
  });

  it('cancels a running drag when editing turns off', () => {
    const { onDrop, rerender } = setup();
    press('a', 10, rowY(0));
    moveTo(10, rowY(3));
    rerender(<Harness rows={FOUR} onDrop={onDrop} enabled={false} />);
    release(10, rowY(3));
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('auto-scrolls near the bottom and top edge of the scroll area', () => {
    const { scrollBy } = setup();
    press('a', 10, rowY(0));
    moveTo(10, 595);
    expect(scrollBy).toHaveBeenCalledWith(0, expect.any(Number));
    expect(scrollBy.mock.calls.at(-1)?.[1]).toBeGreaterThan(0);
    moveTo(10, 3);
    expect(scrollBy.mock.calls.at(-1)?.[1]).toBeLessThan(0);
    release(10, 3);
  });

  it('never scrolls past the end of the content or above the top', () => {
    const { scrollBy } = setup();
    const scroller = screen.getByTestId('scroller');
    press('a', 10, rowY(0));
    moveTo(10, 3);
    expect(scrollBy).not.toHaveBeenCalled(); // already at the top
    scroller.scrollTop = 1395;
    moveTo(10, 599);
    expect(scrollBy).toHaveBeenLastCalledWith(0, 5);
    moveTo(10, 598);
    expect(scrollBy).toHaveBeenCalledTimes(1);
    release(10, 598);
  });

  it('keeps the dragged row under the pointer while the page scrolls', () => {
    setup();
    const scroller = screen.getByTestId('scroller');
    press('a', 10, rowY(0));
    moveTo(10, rowY(0) + 10);
    scroller.scrollTop = 100;
    moveTo(10, rowY(0) + 10);
    // The content moved up 100 px: the row is moved 100 px further down to stay under the pointer,
    // and the target is computed in content coordinates (row 2's place).
    expect(screen.getByTestId('a').style.transform).toBe('translate3d(0px, 110px, 0px)');
    expect(screen.getByTestId('c').style.transform).toBe('translate3d(0px, -40px, 0px)');
    release(10, rowY(0) + 10);
  });

  it('holds the dropped rows until the new order renders, then clears them', () => {
    const { onDrop, rerender } = setup();
    press('a', 10, rowY(0));
    moveTo(10, rowY(2) + 5);
    release(10, rowY(2) + 5);
    expect(screen.getByTestId('a').style.transform).toBe('translate3d(0px, 80px, 0px)');
    const next = ['b', 'c', 'a', 'd'].map((id) => ({ id, group: 'all' }));
    rerender(<Harness rows={next} onDrop={onDrop} />);
    for (const id of ['a', 'b', 'c', 'd']) {
      expect(screen.getByTestId(id).style.transform).toBe('');
      expect(screen.getByTestId(id)).not.toHaveAttribute(SORTING_ATTR);
    }
  });
});

describe('useSortable (lifecycle)', () => {
  it('unmounting mid-drag restores the page and ignores the later release', () => {
    const { onDrop, unmount } = setup();
    press('a', 10, rowY(0));
    moveTo(10, rowY(2) + 5);
    expect(document.body.style.cursor).toBe('grabbing');
    expect(document.body.style.userSelect).toBe('none');
    unmount();
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
    release(10, rowY(2) + 5);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('a new order between the press and the first move cancels the press', () => {
    const { onDrop, rerender } = setup();
    press('a', 10, rowY(0));
    const next = ['b', 'a', 'c', 'd'].map((id) => ({ id, group: 'all' }));
    rerender(<Harness rows={next} onDrop={onDrop} />);
    moveTo(10, rowY(3));
    release(10, rowY(3));
    expect(onDrop).not.toHaveBeenCalled();
    for (const id of ['a', 'b', 'c', 'd']) {
      expect(screen.getByTestId(id)).not.toHaveAttribute(SORTING_ATTR);
    }
  });

  it('releasing does not add an auto-scroll step', () => {
    const { scrollBy } = setup();
    press('a', 10, rowY(0));
    moveTo(10, rowY(0) + 10);
    release(10, 595);
    expect(scrollBy).not.toHaveBeenCalled();
  });
});

describe('useSortable (grid)', () => {
  it('drops a card on the slot under the pointer in reading order (RTL)', () => {
    const { onDrop } = setup({ mode: 'grid' });
    // Card a (top right) to the second row's left slot (index 3).
    press('a', 400, 100);
    moveTo(380, 110);
    moveTo(100, 300);
    expect(screen.getByTestId('a').style.transform).toBe('translate3d(-300px, 200px, 0px)');
    release(100, 300);
    expect(onDrop).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a', from: 0, to: 3, ids: ['b', 'c', 'd', 'a'] }),
    );
  });
});
