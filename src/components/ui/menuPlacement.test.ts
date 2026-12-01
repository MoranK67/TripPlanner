import { MENU_TRIGGER_GAP as GAP, MENU_VIEWPORT_MARGIN as M, placeMenu } from './menuPlacement';

const view = { width: 390, height: 844 };
/** A 36 px trigger whose top is at `top`, its left edge at `left`. */
function trigger(top: number, left = 300) {
  return { top, bottom: top + 36, left, right: left + 36 };
}

describe('placeMenu', () => {
  it('opens below the trigger when it fits', () => {
    expect(placeMenu(trigger(100, 100), { width: 220, height: 400 }, view, true)).toEqual({
      placement: 'down',
      top: 136 + GAP,
      left: 100,
      maxHeight: null,
    });
  });

  it('opens above the trigger near the bottom of the window', () => {
    const result = placeMenu(trigger(700), { width: 220, height: 400 }, view, true);
    expect(result.placement).toBe('up');
    expect(result.top).toBe(700 - GAP - 400);
  });

  it('moves up just enough to be fully visible when it fits neither below nor above', () => {
    // A short window (360 × 600) with the trigger at 175: 9 menu items do not fit either side.
    const result = placeMenu(
      trigger(175),
      { width: 220, height: 420 },
      { width: 360, height: 600 },
      true,
    );
    expect(result).toMatchObject({ placement: 'shifted', top: 600 - M - 420, maxHeight: null });
    expect(result.top + 420).toBeLessThanOrEqual(600 - M);
  });

  it('scrolls only when it is taller than the window', () => {
    const result = placeMenu(trigger(100), { width: 220, height: 1200 }, view, true);
    expect(result).toMatchObject({ placement: 'scroll', top: M, maxHeight: 844 - 2 * M });
  });

  it('lines up with the inline end of the trigger and stays inside the window', () => {
    // RTL: the popover's left edge at the trigger's left edge.
    expect(placeMenu(trigger(100, 40), { width: 220, height: 100 }, view, true).left).toBe(40);
    // LTR: its right edge at the trigger's right edge.
    expect(placeMenu(trigger(100, 300), { width: 220, height: 100 }, view, false).left).toBe(116);
    // Pushed back inside when it would leave the window.
    expect(placeMenu(trigger(100, 300), { width: 220, height: 100 }, view, true).left).toBe(
      390 - M - 220,
    );
    expect(placeMenu(trigger(100, 0), { width: 220, height: 100 }, view, false).left).toBe(M);
  });
});
