import type { TFunction } from 'i18next';
import { formatNumericDate, type Trip } from '@/domain';
import type { ListsExportText } from './drawLists';

/** Words drawn on the lists export (LIST-5), from `export.*`; the layout carries only numbers. */
export function listsExportText(trip: Pick<Trip, 'window'>, t: TFunction): ListsExportText {
  return {
    subtitle: t('export.subtitle', {
      start: formatNumericDate(trip.window.startDate),
      end: formatNumericDate(trip.window.endDate),
    }),
    progress: (checked, total) => t('export.lists.progress', { checked, total }),
    continued: t('export.lists.continued'),
    empty: t('export.lists.empty'),
    pageOf: (page, total) => t('export.pageOf', { page, total }),
  };
}
