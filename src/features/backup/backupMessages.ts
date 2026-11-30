// Hebrew messages for backup files (FR-8.1, FR-8.2): every parse error, warning and import error
// reason maps to an i18n key under `backup.*`. The maps are full `Record`s over the domain's code
// unions, so a new code fails the typecheck until it gets a Hebrew message.

import type { TFunction } from 'i18next';
import { toAppError, type AppErrorLocation } from '@/data';
import {
  ACTIVITY_NAME_MAX,
  LIST_ITEM_TEXT_MAX,
  LIST_TITLE_MAX,
  MAX_ITEMS_PER_LIST,
  MAX_LISTS_PER_TRIP,
  MAX_BACKUP_ACTIVITIES,
  MAX_BACKUP_LIST_ITEMS,
  MAX_BACKUP_TRIPS,
  MAX_TRIP_DAYS,
  TRIP_NAME_MAX,
  type BackupFormat,
  type BackupListWarning,
  type BackupListWarningCode,
  type BackupParseError,
  type BackupTrip,
  type BackupWarning,
  type BackupWarningCode,
  type TripWindowError,
} from '@/domain';
import { errorMessage } from '@/i18n/errors';

/** Values every backup message may interpolate. */
export const BACKUP_MESSAGE_PARAMS = {
  tripNameMax: TRIP_NAME_MAX,
  activityNameMax: ACTIVITY_NAME_MAX,
  maxTrips: MAX_BACKUP_TRIPS,
  maxActivities: MAX_BACKUP_ACTIVITIES,
  maxDays: MAX_TRIP_DAYS,
  listTitleMax: LIST_TITLE_MAX,
  listItemMax: LIST_ITEM_TEXT_MAX,
  maxLists: MAX_LISTS_PER_TRIP,
  maxListItems: MAX_ITEMS_PER_LIST,
  maxBackupListItems: MAX_BACKUP_LIST_ITEMS.toLocaleString('he-IL'),
} as const;

export const BACKUP_FORMAT_KEYS: Readonly<Record<BackupFormat, string>> = {
  prototype: 'backup.formats.prototype',
  app: 'backup.formats.app',
};

export const BACKUP_PARSE_ERROR_KEYS: Readonly<Record<BackupParseError, string>> = {
  too_large: 'backup.parseErrors.too_large',
  invalid_json: 'backup.parseErrors.invalid_json',
  unknown_format: 'backup.parseErrors.unknown_format',
  unsupported_version: 'backup.parseErrors.unsupported_version',
  invalid_structure: 'backup.parseErrors.invalid_structure',
  no_trips: 'backup.parseErrors.no_trips',
  no_valid_trips: 'backup.parseErrors.no_valid_trips',
  too_many_trips: 'backup.parseErrors.too_many_trips',
  too_many_activities: 'backup.parseErrors.too_many_activities',
};

export const BACKUP_WARNING_KEYS: Readonly<Record<BackupWarningCode, string>> = {
  trip_invalid: 'backup.warnings.trip_invalid',
  trip_name_invalid: 'backup.warnings.trip_name_invalid',
  trip_window_invalid: 'backup.warnings.trip_window_invalid',
  activity_invalid: 'backup.warnings.activity_invalid',
  activity_name_invalid: 'backup.warnings.activity_name_invalid',
  activity_duration_invalid: 'backup.warnings.activity_duration_invalid',
  activity_color_replaced: 'backup.warnings.activity_color_replaced',
  activity_tag_dropped: 'backup.warnings.activity_tag_dropped',
  placement_invalid: 'backup.warnings.placement_invalid',
  placement_out_of_range: 'backup.warnings.placement_out_of_range',
  placement_overlap: 'backup.warnings.placement_overlap',
};

/** Problems in a trip's lists (LIST-6, backup version 3). */
export const BACKUP_LIST_WARNING_KEYS: Readonly<Record<BackupListWarningCode, string>> = {
  lists_invalid: 'backup.listWarnings.lists_invalid',
  list_invalid: 'backup.listWarnings.list_invalid',
  list_title_invalid: 'backup.listWarnings.list_title_invalid',
  list_color_replaced: 'backup.listWarnings.list_color_replaced',
  list_item_invalid: 'backup.listWarnings.list_item_invalid',
  lists_truncated: 'backup.listWarnings.lists_truncated',
  list_items_truncated: 'backup.listWarnings.list_items_truncated',
};

/** `backupRepo.importAll` validation reasons without a location (see BackupRepo docs). */
export type ImportGeneralReason =
  'trips' | 'too_many_trips' | 'too_many_activities' | 'too_many_list_items_total';
/** Reasons with a trip location. */
export type ImportTripReason =
  'trip' | 'name' | 'color_cursor' | 'lists' | 'too_many_lists' | TripWindowError;
/** Reasons with an activity location (validation, `overlap`, `outside_trip_window`). */
export type ImportActivityReason =
  | 'item'
  | 'name'
  | 'duration_minutes'
  | 'color'
  | 'scheduled_date'
  | 'start_minute'
  | 'overlap'
  | 'outside_trip_window';

export const IMPORT_GENERAL_REASON_KEYS: Readonly<Record<ImportGeneralReason, string>> = {
  trips: 'backup.importErrors.general.trips',
  too_many_trips: 'backup.importErrors.general.too_many_trips',
  too_many_activities: 'backup.importErrors.general.too_many_activities',
  too_many_list_items_total: 'backup.importErrors.general.too_many_list_items_total',
};

export const IMPORT_TRIP_REASON_KEYS: Readonly<Record<ImportTripReason, string>> = {
  trip: 'backup.importErrors.trip.trip',
  name: 'backup.importErrors.trip.name',
  color_cursor: 'backup.importErrors.trip.color_cursor',
  lists: 'backup.importErrors.trip.lists',
  too_many_lists: 'backup.importErrors.trip.too_many_lists',
  invalid_date: 'backup.importErrors.trip.invalid_date',
  invalid_start_minute: 'backup.importErrors.trip.invalid_start_minute',
  invalid_end_minute: 'backup.importErrors.trip.invalid_end_minute',
  end_not_after_start: 'backup.importErrors.trip.end_not_after_start',
  too_long: 'backup.importErrors.trip.too_long',
};

export const IMPORT_ACTIVITY_REASON_KEYS: Readonly<Record<ImportActivityReason, string>> = {
  item: 'backup.importErrors.activity.item',
  name: 'backup.importErrors.activity.name',
  duration_minutes: 'backup.importErrors.activity.duration_minutes',
  color: 'backup.importErrors.activity.color',
  scheduled_date: 'backup.importErrors.activity.scheduled_date',
  start_minute: 'backup.importErrors.activity.start_minute',
  overlap: 'backup.importErrors.activity.overlap',
  outside_trip_window: 'backup.importErrors.activity.outside_trip_window',
};

/** Reasons of one list of a trip: `list:<n>:<reason>` (LIST-6, the atomic restore). */
export type ImportListReason =
  'list' | 'title' | 'kind' | 'color' | 'checkable' | 'items' | 'too_many_items';

export const IMPORT_LIST_REASON_KEYS: Readonly<Record<ImportListReason, string>> = {
  list: 'backup.importErrors.list.list',
  title: 'backup.importErrors.list.title',
  kind: 'backup.importErrors.list.kind',
  color: 'backup.importErrors.list.color',
  checkable: 'backup.importErrors.list.checkable',
  items: 'backup.importErrors.list.items',
  too_many_items: 'backup.importErrors.list.too_many_items',
};

/** Reasons of one list item: `list:<n>:item:<m>:<reason>`. */
export type ImportListItemReason = 'item' | 'text' | 'checked';

export const IMPORT_LIST_ITEM_REASON_KEYS: Readonly<Record<ImportListItemReason, string>> = {
  item: 'backup.importErrors.listItem.item',
  text: 'backup.importErrors.listItem.text',
  checked: 'backup.importErrors.listItem.checked',
};

/** `[trip:<t>:]list:<n>[:item:<m>][:<reason>]` (1-based), from the restore's error reason. */
const LIST_REASON = /^(?:trip:(\d+):)?list:(\d+)(?::item:(\d+))?(?::([a-z_]+))?$/;
/** `trip:<t>:<reason>` not split into a location by the data layer. */
const TRIP_REASON = /^trip:(\d+):([a-z_]+)$/;

function keyFor<K extends string>(map: Readonly<Record<K, string>>, reason: string | null) {
  return reason !== null && Object.prototype.hasOwnProperty.call(map, reason)
    ? map[reason as K]
    : undefined;
}

function hasText(name: string | null | undefined): name is string {
  return typeof name === 'string' && name.trim() !== '';
}

/** `טיול "רומא"`, or `טיול מספר 3` when the file has no usable name. */
function tripLabel(name: string | null | undefined, index: number, t: TFunction): string {
  return hasText(name)
    ? t('backup.where.trip', { name })
    : t('backup.where.tripNumber', { n: index + 1 });
}

function placeLabel(
  tripName: string | null | undefined,
  tripIndex: number,
  activityName: string | null | undefined,
  activityIndex: number | null,
  t: TFunction,
): string {
  const trip = tripLabel(tripName, tripIndex, t);
  if (activityIndex === null) return trip;
  const activity = hasText(activityName)
    ? t('backup.where.activity', { name: activityName })
    : t('backup.where.activityNumber', { n: activityIndex + 1 });
  return t('backup.where.activityInTrip', { activity, trip });
}

/** One warning as a Hebrew line: `<where>: <what happens>`. Indexes are file positions. */
export function warningMessage(warning: BackupWarning, t: TFunction): string {
  return t('backup.where.line', {
    where: placeLabel(
      warning.tripName,
      warning.tripIndex,
      warning.activityName,
      warning.activityIndex,
      t,
    ),
    message: t(BACKUP_WARNING_KEYS[warning.code], BACKUP_MESSAGE_PARAMS),
  });
}

/**
 * One list warning as a Hebrew line: `<where>: <what happens>`, where is the trip, the list (by
 * title or number) and, for an item, its number. Indexes are file positions.
 */
export function listWarningMessage(warning: BackupListWarning, t: TFunction): string {
  let where = tripLabel(warning.tripName, warning.tripIndex, t);
  if (warning.listIndex !== null) {
    const list = hasText(warning.listTitle)
      ? t('backup.where.list', { name: warning.listTitle })
      : t('backup.where.listNumber', { n: warning.listIndex + 1 });
    const inList =
      warning.itemIndex === null
        ? list
        : t('backup.where.itemInList', {
            item: t('backup.where.itemNumber', { n: warning.itemIndex + 1 }),
            list,
          });
    where = t('backup.where.listInTrip', { list: inList, trip: where });
  }
  return t('backup.where.line', {
    where,
    message: t(BACKUP_LIST_WARNING_KEYS[warning.code], BACKUP_MESSAGE_PARAMS),
  });
}

export function parseErrorMessage(error: BackupParseError, t: TFunction): string {
  return t(BACKUP_PARSE_ERROR_KEYS[error], BACKUP_MESSAGE_PARAMS);
}

/** "3 טיולים" / "שתי אטרקציות" / "בלי אטרקציות". */
export function tripCountLabel(count: number, t: TFunction): string {
  return t('backup.count.trips', { count });
}

/** "3 רשימות" (LIST-6). */
export function listCountLabel(count: number, t: TFunction): string {
  return t('backup.count.lists', { count });
}

/** "42 פריטים" (LIST-6). */
export function listItemCountLabel(count: number, t: TFunction): string {
  return t('backup.count.listItems', { count });
}

export function activityCountLabel(count: number, t: TFunction): string {
  return count === 0 ? t('backup.count.noActivities') : t('backup.count.activities', { count });
}

/**
 * The restore's list errors (LIST-6): `list:<n>…` with a trip location, a raw
 * `trip:<t>:list:<n>…`, or `trip:<t>:too_many_lists`. `null` for any other reason.
 */
function listImportDetail(
  reason: string | null,
  location: AppErrorLocation | null,
  trips: readonly BackupTrip[],
  t: TFunction,
): string | null {
  if (reason === null) return null;
  const tripAt = (index: number) => tripLabel(trips[index]?.name, index, t);
  const tripMatch = TRIP_REASON.exec(reason);
  if (tripMatch) {
    const key = keyFor(IMPORT_TRIP_REASON_KEYS, tripMatch[2] ?? null);
    if (!key) return null;
    return t('backup.where.line', {
      where: tripAt(Number(tripMatch[1]) - 1),
      message: t(key, BACKUP_MESSAGE_PARAMS),
    });
  }
  const match = LIST_REASON.exec(reason);
  if (!match) return null;
  const [, rawTrip, rawList = '1', rawItem, code] = match;
  const tripIndex = rawTrip !== undefined ? Number(rawTrip) - 1 : location?.tripIndex;
  if (tripIndex === undefined) return null;
  const listIndex = Number(rawList) - 1;
  const title = trips[tripIndex]?.lists?.[listIndex]?.title;
  // The list number as the server counts it, with its title when the file has one.
  const listLabel = hasText(title)
    ? t('backup.where.listNumberNamed', { n: listIndex + 1, name: title })
    : t('backup.where.listNumber', { n: listIndex + 1 });
  const where =
    rawItem === undefined
      ? listLabel
      : t('backup.where.itemInList', {
          item: t('backup.where.itemNumber', { n: Number(rawItem) }),
          list: listLabel,
        });
  const key =
    rawItem === undefined
      ? keyFor(IMPORT_LIST_REASON_KEYS, code ?? 'list')
      : keyFor(IMPORT_LIST_ITEM_REASON_KEYS, code ?? 'item');
  return t('backup.where.line', {
    where: t('backup.where.listInTrip', { list: where, trip: tripAt(tripIndex) }),
    message: t(key ?? IMPORT_LIST_REASON_KEYS.list, BACKUP_MESSAGE_PARAMS),
  });
}

/**
 * Hebrew message for a failed `backupRepo.importAll(trips)`. A network error may hide a commit
 * (DEC-033), so it says the outcome is unknown and asks the user to check the trips list before
 * importing again. Other errors rolled everything back; a `location` names the trip / activity.
 */
export function importErrorMessage(
  error: unknown,
  trips: readonly BackupTrip[],
  t: TFunction,
): string {
  const appError = toAppError(error);
  if (appError.kind === 'network') {
    return t('backup.import.uncertain', {
      reason: t(
        appError.reason === 'timeout' ? 'backup.import.timeout' : 'backup.import.connectionLost',
      ),
    });
  }

  const listDetail = listImportDetail(appError.reason, appError.location, trips, t);
  if (listDetail !== null) return t('backup.import.failed', { reason: listDetail });

  let detail: string;
  const location = appError.location;
  if (location) {
    const trip = trips[location.tripIndex];
    const activity =
      location.activityIndex === null ? undefined : trip?.activities[location.activityIndex];
    const key =
      location.activityIndex === null
        ? keyFor(IMPORT_TRIP_REASON_KEYS, appError.reason)
        : keyFor(IMPORT_ACTIVITY_REASON_KEYS, appError.reason);
    detail = t('backup.where.line', {
      where: placeLabel(trip?.name, location.tripIndex, activity?.name, location.activityIndex, t),
      message: key ? t(key, BACKUP_MESSAGE_PARAMS) : errorMessage(appError, t),
    });
  } else {
    const key =
      appError.kind === 'validation'
        ? keyFor(IMPORT_GENERAL_REASON_KEYS, appError.reason)
        : undefined;
    detail = key ? t(key, BACKUP_MESSAGE_PARAMS) : errorMessage(appError, t);
  }
  return t('backup.import.failed', { reason: detail });
}
