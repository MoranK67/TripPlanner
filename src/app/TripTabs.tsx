import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router-dom';
import { cx, useHeaderMenuCollapsed } from '@/components/ui';
import { tripViewPath, type TripView } from './tripViewPath';

/**
 * "לוח זמנים" | "רשימות" (LIST-4): the trip page's two views as tab-like navigation links (each
 * view has its own URL, so they are links with `aria-current="page"`, not ARIA tabs). Rendered in
 * the header bar next to the trip selector; on phones (PHONE-1) they stay in the slim row as a
 * compact segmented control with a short label for the timetable.
 */
export function TripTabs({ tripId }: { tripId: string }) {
  const { t } = useTranslation();
  const compact = useHeaderMenuCollapsed();
  const tabs: { view: TripView; label: string }[] = [
    {
      view: 'schedule',
      label: compact ? t('planner.tabs.scheduleShort') : t('planner.tabs.schedule'),
    },
    { view: 'lists', label: t('planner.tabs.lists') },
  ];
  return (
    <nav aria-label={t('planner.tabs.label')} className="shrink-0">
      <ul className="m-0 flex list-none gap-0.5 rounded-full bg-accent-soft p-0.5">
        {tabs.map((tab) => (
          <li key={tab.view} className="flex">
            <NavLink
              to={tripViewPath(tripId, tab.view)}
              // The timetable URL is a prefix of the lists URL: match it exactly.
              end
              className={({ isActive }) =>
                cx(
                  'inline-flex items-center rounded-full font-medium whitespace-nowrap no-underline transition-colors',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink',
                  compact
                    ? 'min-h-9 px-2.5 text-[13px] pointer-coarse:min-h-11'
                    : 'min-h-8 px-3.5 text-sm pointer-coarse:min-h-10',
                  isActive
                    ? 'bg-panel text-accent-ink shadow-[var(--shadow-card)]'
                    : 'text-ink-soft hover:bg-accent-soft-hover hover:text-ink',
                )
              }
            >
              {tab.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
