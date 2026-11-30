// Hebrew messages for trip-list errors (LIST-4): every `listsRepo` reason and every domain text
// error maps to an i18n key under `lists.*`. Unknown reasons fall back to the AppError kind.

import type { TFunction } from 'i18next';
import { toAppError } from '@/data';
import {
  LIST_ITEM_TEXT_MAX,
  LIST_TITLE_MAX,
  MAX_ITEMS_PER_LIST,
  MAX_LISTS_PER_TRIP,
  type ListImportErrorReason,
  type ListTextError,
} from '@/domain';
import { errorMessage } from '@/i18n/errors';

/** Values every list message may interpolate. */
export const LIST_MESSAGE_PARAMS = {
  maxLists: MAX_LISTS_PER_TRIP,
  maxItems: MAX_ITEMS_PER_LIST,
  titleMax: LIST_TITLE_MAX,
  textMax: LIST_ITEM_TEXT_MAX,
} as const;

/** `listsRepo` validation reasons of plain writes (see ListsRepo docs). */
export type ListValidationReason =
  | 'title'
  | 'kind'
  | 'color'
  | 'text'
  | 'position'
  | 'checkable'
  | 'lists'
  | 'too_many_lists'
  | 'too_many_list_items';

export const LIST_VALIDATION_KEYS: Readonly<Record<ListValidationReason, string>> = {
  title: 'lists.errors.validation.title',
  kind: 'lists.errors.validation.kind',
  color: 'lists.errors.validation.color',
  text: 'lists.errors.validation.text',
  position: 'lists.errors.validation.position',
  checkable: 'lists.errors.validation.checkable',
  lists: 'lists.errors.validation.lists',
  too_many_lists: 'lists.errors.validation.too_many_lists',
  too_many_list_items: 'lists.errors.validation.too_many_list_items',
};

/** `listsRepo` not_found reasons. */
export type ListNotFoundReason = 'trip' | 'list' | 'list_item';

export const LIST_NOT_FOUND_KEYS: Readonly<Record<ListNotFoundReason, string>> = {
  trip: 'lists.errors.notFound.trip',
  list: 'lists.errors.notFound.list',
  list_item: 'lists.errors.notFound.list_item',
};

/** Field reasons of one list of an `importMany` call: `list:<n>:<reason>`. */
export type ListImportListReason =
  'title' | 'kind' | 'color' | 'checkable' | 'items' | 'too_many_items';

export const LIST_IMPORT_LIST_KEYS: Readonly<Record<ListImportListReason, string>> = {
  title: 'lists.errors.import.title',
  kind: 'lists.errors.import.kind',
  color: 'lists.errors.import.color',
  checkable: 'lists.errors.import.checkable',
  items: 'lists.errors.import.items',
  too_many_items: 'lists.errors.import.too_many_items',
};

/** Field reasons of one item of an `importMany` call: `list:<n>:item:<m>:<reason>`. */
export type ListImportItemReason = 'text' | 'checked';

export const LIST_IMPORT_ITEM_KEYS: Readonly<Record<ListImportItemReason, string>> = {
  text: 'lists.errors.import.itemText',
  checked: 'lists.errors.import.itemChecked',
};

/** Domain text errors (`validateListTitle` / `validateListItemText`). */
export const LIST_TEXT_ERROR_KEYS: Readonly<Record<ListTextError, string>> = {
  empty: 'lists.textErrors.empty',
  control_char: 'lists.textErrors.control_char',
  too_long: 'lists.textErrors.too_long',
};

/** AI-import parser notes (LIST-8), shown per line in the preview. */
export const LIST_IMPORT_REASON_KEYS: Readonly<Record<ListImportErrorReason, string>> = {
  item_too_long: 'lists.ai.reasons.item_too_long',
  title_too_long: 'lists.ai.reasons.title_too_long',
  too_many_items: 'lists.ai.reasons.too_many_items',
  too_many_lists: 'lists.ai.reasons.too_many_lists',
  empty_list: 'lists.ai.reasons.empty_list',
  ignored_line: 'lists.ai.reasons.ignored_line',
};

const IMPORT_LIST = /^list:(\d+):([a-z_]+)$/;
const IMPORT_ITEM = /^list:(\d+):item:(\d+):([a-z_]+)$/;

function keyFor<K extends string>(map: Readonly<Record<K, string>>, reason: string | undefined) {
  return reason !== undefined && Object.prototype.hasOwnProperty.call(map, reason)
    ? map[reason as K]
    : undefined;
}

/** Hebrew message for a title / item text error, with the limit. */
export function listTextErrorMessage(error: ListTextError, max: number, t: TFunction): string {
  return t(LIST_TEXT_ERROR_KEYS[error], { max });
}

/** Hebrew message for any error of a list write (create, edit, reorder, copy, import). */
export function listErrorMessage(error: unknown, t: TFunction): string {
  const appError = toAppError(error);
  const reason = appError.reason ?? undefined;
  if (appError.kind === 'validation' && reason !== undefined) {
    const general = keyFor(LIST_VALIDATION_KEYS, reason);
    if (general) return t(general, LIST_MESSAGE_PARAMS);
    const item = IMPORT_ITEM.exec(reason);
    if (item) {
      const key = keyFor(LIST_IMPORT_ITEM_KEYS, item[3]);
      if (key) return t(key, { ...LIST_MESSAGE_PARAMS, list: item[1], item: item[2] });
    }
    const list = IMPORT_LIST.exec(reason);
    if (list) {
      const key = keyFor(LIST_IMPORT_LIST_KEYS, list[2]);
      if (key) return t(key, { ...LIST_MESSAGE_PARAMS, list: list[1] });
    }
  }
  if (appError.kind === 'not_found') {
    const key = keyFor(LIST_NOT_FOUND_KEYS, reason);
    if (key) return t(key);
  }
  return errorMessage(appError, t);
}
