import { fireEvent, render, screen } from '@testing-library/react';
import { MenuButton, type MenuItem } from './MenuButton';

function setup(overrides: Partial<MenuItem>[] = []) {
  const edit = vi.fn();
  const remove = vi.fn();
  const leave = vi.fn();
  const items: MenuItem[] = [
    { id: 'edit', label: 'עריכה', onSelect: edit, ...overrides[0] },
    { id: 'delete', label: 'מחיקה', onSelect: remove, tone: 'danger', ...overrides[1] },
    { id: 'out', label: 'יציאה', onSelect: leave, ...overrides[2] },
  ];
  render(
    <>
      <MenuButton label="פעולות נוספות" items={items} note="1.5–3.5 · 3 ימים" />
      <button type="button">אחר</button>
    </>,
  );
  const trigger = screen.getByRole('button', { name: 'פעולות נוספות' });
  return { trigger, edit, remove, leave };
}

const menuItem = (name: string) => screen.getByRole('menuitem', { name });

describe('MenuButton', () => {
  it('is a collapsed menu button until opened', () => {
    const { trigger } = setup();
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('opens on click: a labelled menu with the note as its description, first item focused', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'פעולות נוספות' });
    expect(menu).toHaveAccessibleDescription('1.5–3.5 · 3 ימים');
    expect(trigger).toHaveAttribute('aria-controls', menu.id);
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      'עריכה',
      'מחיקה',
      'יציאה',
    ]);
    expect(menuItem('עריכה')).toHaveFocus();
  });

  it.each(['Enter', ' ', 'ArrowDown'])('opens with %j on the first item', (key) => {
    const { trigger } = setup();
    trigger.focus();
    fireEvent.keyDown(trigger, { key });
    expect(menuItem('עריכה')).toHaveFocus();
  });

  it('opens with ArrowUp on the last item', () => {
    const { trigger } = setup();
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(menuItem('יציאה')).toHaveFocus();
  });

  it('moves with the arrows (wrapping), Home and End', () => {
    const { trigger } = setup();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = screen.getByRole('menu');
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(menuItem('מחיקה')).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(menuItem('עריכה')).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(menuItem('יציאה')).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(menuItem('עריכה')).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'End' });
    expect(menuItem('יציאה')).toHaveFocus();
  });

  it('choosing an item closes the menu, returns focus to the trigger, then runs the action', () => {
    const { trigger, remove } = setup();
    let focusedDuringSelect: Element | null = null;
    remove.mockImplementation(() => {
      focusedDuringSelect = document.activeElement;
    });
    fireEvent.click(trigger);
    fireEvent.click(menuItem('מחיקה'));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(focusedDuringSelect).toBe(trigger);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('Escape and Tab close the menu and return focus to the trigger', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Tab' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('a press outside closes it; the trigger toggles it', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    fireEvent.mouseDown(screen.getByRole('button', { name: 'אחר' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('a disabled item stays reachable, shows its reason and does nothing', () => {
    const { trigger, edit } = setup([{ disabled: true, disabledReason: 'אין חיבור לאינטרנט' }]);
    fireEvent.click(trigger);
    const item = menuItem('עריכה');
    expect(item).toHaveFocus();
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveAccessibleDescription('אין חיבור לאינטרנט');
    fireEvent.click(item);
    expect(edit).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  describe('choice menus (DES-1)', () => {
    function renderChoice(onPick = vi.fn()) {
      render(
        <MenuButton
          label="סינון לפי תגית"
          triggerVariant="text"
          trigger={
            <>
              סינון: הכול<span aria-hidden="true">▾</span>
            </>
          }
          items={[
            { id: 'all', label: 'הכול', checked: true, onSelect: () => onPick('all') },
            {
              id: 'a',
              label: 'מרכז (2)',
              checked: false,
              icon: <span data-testid="dot" />,
              onSelect: () => onPick('a'),
            },
          ]}
        />,
      );
      return onPick;
    }

    it('names a text trigger by its visible content and the menu by the label', () => {
      renderChoice();
      const trigger = screen.getByRole('button', { name: 'סינון: הכול' });
      expect(trigger).not.toHaveAttribute('aria-label');
      fireEvent.click(trigger);
      screen.getByRole('menu', { name: 'סינון לפי תגית' });
    });

    it('renders checked items as menuitemradio with a hidden ✓ and icon', () => {
      const onPick = renderChoice();
      fireEvent.click(screen.getByRole('button', { name: 'סינון: הכול' }));
      const all = screen.getByRole('menuitemradio', { name: 'הכול' });
      const tag = screen.getByRole('menuitemradio', { name: 'מרכז (2)' });
      expect(all).toHaveAttribute('aria-checked', 'true');
      expect(tag).toHaveAttribute('aria-checked', 'false');
      expect(screen.getByTestId('dot').parentElement).toHaveAttribute('aria-hidden', 'true');
      expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
      fireEvent.keyDown(all, { key: 'ArrowDown' });
      expect(tag).toHaveFocus();
      fireEvent.click(tag);
      expect(onPick).toHaveBeenCalledWith('a');
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('keeps plain items as menuitem', () => {
      const { trigger } = setup();
      fireEvent.click(trigger);
      expect(screen.getAllByRole('menuitem')).toHaveLength(3);
      expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument();
    });
  });
});

describe('MenuButton placement (never clipped, always on screen)', () => {
  /**
   * Fakes layout in a 768 px tall window: the trigger at `triggerTop` (36 px tall, left edge at
   * 300), the popover `menuHeight` × 220 px wherever its style puts it, as a browser would.
   */
  function layout(triggerTop: number, menuHeight: number) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute('aria-haspopup') === 'menu') {
        const top = triggerTop;
        return {
          top,
          bottom: top + 36,
          left: 300,
          right: 336,
          width: 36,
          height: 36,
          x: 300,
          y: top,
        } as DOMRect;
      }
      const top = Number.parseFloat(this.style.top) || 0;
      const left = Number.parseFloat(this.style.left) || 0;
      const max = Number.parseFloat(this.style.maxHeight);
      const height = Number.isNaN(max) ? menuHeight : Math.min(menuHeight, max);
      return {
        top,
        bottom: top + height,
        left,
        right: left + 220,
        width: 220,
        height,
        x: left,
        y: top,
      } as DOMRect;
    });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const popover = () => screen.getByRole('menu').parentElement!;

  it('is fixed to the window, so no scroll area or card around the trigger can clip it', () => {
    layout(100, 200);
    const { trigger } = setup();
    fireEvent.click(trigger);
    expect(popover()).toHaveClass('fixed');
    expect(popover()).not.toHaveClass('absolute');
  });

  it('opens below the trigger when it fits', () => {
    layout(100, 200);
    const { trigger } = setup();
    fireEvent.click(trigger);
    expect(popover()).toHaveAttribute('data-placement', 'down');
    expect(popover().style.top).toBe('142px');
    expect(popover().style.maxHeight).toBe('');
  });

  it('flips above the trigger near the bottom of the window', () => {
    layout(712, 300);
    const { trigger } = setup();
    fireEvent.click(trigger);
    expect(popover()).toHaveAttribute('data-placement', 'up');
    expect(popover().style.top).toBe(`${712 - 6 - 300}px`);
  });

  it('moves up to be fully visible when it fits neither below nor above (no hidden items)', () => {
    layout(300, 500);
    const { trigger } = setup();
    fireEvent.click(trigger);
    expect(popover()).toHaveAttribute('data-placement', 'shifted');
    expect(popover().style.top).toBe(`${768 - 8 - 500}px`);
    expect(popover().style.maxHeight).toBe('');
  });

  it('follows the trigger when the page scrolls', () => {
    layout(100, 200);
    const { trigger } = setup();
    fireEvent.click(trigger);
    layout(50, 200);
    fireEvent.scroll(window);
    expect(popover().style.top).toBe('92px');
  });
});
