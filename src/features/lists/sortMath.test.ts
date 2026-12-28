import {
  autoScrollStep,
  clampIndex,
  groupRange,
  landingOffset,
  moveIndex,
  shiftOffsets,
  targetIndex,
  type Box,
} from './sortMath';

/** Rows of a list, top to bottom, `height` px each (or the given heights). */
function rows(heights: number[]): Box[] {
  let top = 100;
  return heights.map((height) => {
    const box = { left: 0, top, width: 300, height };
    top += height;
    return box;
  });
}

/** A two-column RTL grid in reading order: first card on the right. 300×200 cards, 16 px gap. */
function rtlGrid(count: number): Box[] {
  return Array.from({ length: count }, (_, i) => ({
    left: i % 2 === 0 ? 316 : 0,
    top: Math.floor(i / 2) * 216,
    width: 300,
    height: 200,
  }));
}

describe('groupRange', () => {
  const keys = ['open', 'open', 'open', 'pending', 'checked', 'checked'];

  it('finds the run of the same group around an index', () => {
    expect(groupRange(keys, 1)).toEqual({ start: 0, end: 2 });
    expect(groupRange(keys, 3)).toEqual({ start: 3, end: 3 });
    expect(groupRange(keys, 5)).toEqual({ start: 4, end: 5 });
  });

  it('is the whole list when every element has the same group', () => {
    expect(groupRange(['all', 'all', 'all'], 0)).toEqual({ start: 0, end: 2 });
  });

  it('is just the index when it is out of range', () => {
    expect(groupRange(keys, 9)).toEqual({ start: 9, end: 9 });
  });
});

describe('clampIndex', () => {
  it('keeps an index inside the range', () => {
    expect(clampIndex(-1, { start: 2, end: 4 })).toBe(2);
    expect(clampIndex(3, { start: 2, end: 4 })).toBe(3);
    expect(clampIndex(9, { start: 2, end: 4 })).toBe(4);
  });
});

describe('targetIndex (list)', () => {
  const boxes = rows([40, 40, 40, 40]); // middles at 120, 160, 200, 240

  it('stays in place while the pointer is over its own row', () => {
    expect(targetIndex(boxes, 1, { x: 10, y: 150 }, 'list')).toBe(1);
  });

  it('counts the other rows whose middle is above the pointer', () => {
    expect(targetIndex(boxes, 0, { x: 10, y: 205 }, 'list')).toBe(2);
    expect(targetIndex(boxes, 3, { x: 10, y: 130 }, 'list')).toBe(1);
  });

  it('goes to the ends beyond the first and last row', () => {
    expect(targetIndex(boxes, 2, { x: 10, y: -500 }, 'list')).toBe(0);
    expect(targetIndex(boxes, 0, { x: 10, y: 5000 }, 'list')).toBe(3);
  });

  it('ignores the horizontal position', () => {
    expect(targetIndex(boxes, 0, { x: -900, y: 205 }, 'list')).toBe(2);
  });

  it('returns `from` for an empty list', () => {
    expect(targetIndex([], 0, { x: 0, y: 0 }, 'list')).toBe(0);
  });
});

describe('targetIndex (grid)', () => {
  const boxes = rtlGrid(5);

  it('is the slot under the pointer, in reading order (RTL)', () => {
    // Second card is on the left of the first row.
    expect(targetIndex(boxes, 0, { x: 100, y: 100 }, 'grid')).toBe(1);
    // Fifth card: second row is 2, 3; third row starts on the right.
    expect(targetIndex(boxes, 0, { x: 400, y: 500 }, 'grid')).toBe(4);
  });

  it('takes the nearest slot from a gap or outside the cards', () => {
    // Exactly between two cards: the first in reading order wins.
    expect(targetIndex(boxes, 0, { x: 308, y: 300 }, 'grid')).toBe(2);
    expect(targetIndex(boxes, 4, { x: 900, y: -40 }, 'grid')).toBe(0);
    // Below the last, half-empty row on the left: nearest is the fourth card (left, row 2).
    expect(targetIndex(boxes, 0, { x: 50, y: 520 }, 'grid')).toBe(3);
  });
});

describe('shiftOffsets', () => {
  it('slides the rows in between up by the dragged row height when moving down', () => {
    const boxes = rows([40, 30, 50, 40]);
    expect(shiftOffsets(boxes, 0, 2, 'list')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: -40 },
      { x: 0, y: -40 },
      { x: 0, y: 0 },
    ]);
  });

  it('slides the rows in between down when moving up', () => {
    const boxes = rows([40, 30, 50, 40]);
    expect(shiftOffsets(boxes, 3, 1, 'list')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 40 },
      { x: 0, y: 40 },
      { x: 0, y: 0 },
    ]);
  });

  it('moves nothing when the target is the start', () => {
    expect(shiftOffsets(rows([40, 40]), 1, 1, 'list').every((p) => p.x === 0 && p.y === 0)).toBe(
      true,
    );
  });

  it('moves grid cards into the neighbouring slot (RTL reading order)', () => {
    const boxes = rtlGrid(4);
    // Card 0 to slot 2: card 1 (left, row 1) goes to slot 0 (right, row 1), card 2 to slot 1.
    expect(shiftOffsets(boxes, 0, 2, 'grid')).toEqual([
      { x: 0, y: 0 },
      { x: 316, y: 0 },
      { x: -316, y: -216 },
      { x: 0, y: 0 },
    ]);
    // Card 3 to slot 1: cards 1 and 2 move one slot later.
    expect(shiftOffsets(boxes, 3, 1, 'grid')).toEqual([
      { x: 0, y: 0 },
      { x: 316, y: 216 },
      { x: -316, y: 0 },
      { x: 0, y: 0 },
    ]);
  });
});

describe('landingOffset', () => {
  it('adds up the heights of the rows passed over', () => {
    const boxes = rows([40, 30, 50, 40]);
    expect(landingOffset(boxes, 0, 2, 'list')).toEqual({ x: 0, y: 80 });
    expect(landingOffset(boxes, 3, 1, 'list')).toEqual({ x: 0, y: -80 });
    expect(landingOffset(boxes, 2, 2, 'list')).toEqual({ x: 0, y: 0 });
  });

  it('is the target slot in a grid', () => {
    expect(landingOffset(rtlGrid(4), 0, 3, 'grid')).toEqual({ x: -316, y: 216 });
  });
});

describe('moveIndex', () => {
  it('moves one element and keeps the rest in order', () => {
    expect(moveIndex(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveIndex(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(moveIndex(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
    expect(moveIndex(['a', 'b', 'c'], 0, 99)).toEqual(['b', 'c', 'a']);
  });
});

describe('autoScrollStep', () => {
  it('scrolls up near the top, down near the bottom, not in the middle', () => {
    expect(autoScrollStep(300, 0, 600)).toBe(0);
    expect(autoScrollStep(10, 0, 600)).toBeLessThan(0);
    expect(autoScrollStep(590, 0, 600)).toBeGreaterThan(0);
  });

  it('is faster closer to the edge and capped beyond it', () => {
    expect(Math.abs(autoScrollStep(5, 0, 600))).toBeGreaterThan(
      Math.abs(autoScrollStep(40, 0, 600)),
    );
    expect(autoScrollStep(-200, 0, 600)).toBe(-18);
    expect(autoScrollStep(2000, 0, 600)).toBe(18);
  });

  it('uses a smaller zone in a short scroll area', () => {
    expect(autoScrollStep(50, 0, 100)).toBe(0);
    expect(autoScrollStep(5, 0, 100)).toBeLessThan(0);
  });
});
