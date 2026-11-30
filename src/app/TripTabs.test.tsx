import { fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { HeaderMenuProvider } from '@/components/ui';
import { TripTabs } from './TripTabs';
import { tripViewPath } from './tripViewPath';

function renderTabs(path: string, phone = false) {
  const element = (
    <HeaderMenuProvider collapsed={phone}>
      <TripTabs tripId="trip-1" />
    </HeaderMenuProvider>
  );
  const router = createMemoryRouter(
    [
      { path: '/trips/:tripId', element },
      { path: '/trips/:tripId/lists', element },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('TripTabs (LIST-4)', () => {
  it('builds the URL of each view', () => {
    expect(tripViewPath('t', 'schedule')).toBe('/trips/t');
    expect(tripViewPath('t', 'lists')).toBe('/trips/t/lists');
  });

  it('marks the timetable as the current page on /trips/:id', () => {
    renderTabs('/trips/trip-1');
    const nav = screen.getByRole('navigation', { name: 'תצוגות הטיול' });
    expect(within(nav).getByRole('link', { name: 'לוח זמנים' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: 'רשימות' })).not.toHaveAttribute('aria-current');
  });

  it('navigates to the lists view and marks it current', () => {
    const router = renderTabs('/trips/trip-1');
    fireEvent.click(screen.getByRole('link', { name: 'רשימות' }));
    expect(router.state.location.pathname).toBe('/trips/trip-1/lists');
    expect(screen.getByRole('link', { name: 'רשימות' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'לוח זמנים' })).not.toHaveAttribute('aria-current');
  });

  it('uses a short timetable label in the slim phone header', () => {
    renderTabs('/trips/trip-1/lists', true);
    expect(screen.getByRole('link', { name: 'לו״ז' })).toHaveAttribute('href', '/trips/trip-1');
  });
});
