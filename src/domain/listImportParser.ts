// AI list import parser (LIST-8, docs/specs/trip-lists.md). Reads the text pasted back from
// ChatGPT or Claude in the format `buildListAiPrompt` asks for:
//
//   # שם הרשימה
//   - פריט
//   - [x] פריט שכבר בוצע
//
// and is lenient about what chats actually send: any number of `#`, bullets `-` `*` `•` `–` `+`,
// numbering `1.` / `1)`, task boxes `[ ]` / `[x]` (with or without a bullet), ☐ / ☑ / ✅ / ✔,
// markdown bold, bidi marks and horizontal rules. Plain lines are items too. The result feeds the
// preview and then the atomic `import_trip_lists` call; every limit mirrors the DB (LIST-2).

import { nameLength } from './guards';
import {
  LIST_ITEM_TEXT_MAX,
  LIST_KIND_DEFAULT_TITLES,
  LIST_TITLE_MAX,
  type ListKind,
  MAX_ITEMS_PER_LIST,
  MAX_LISTS_PER_TRIP,
  normalizeListText,
} from './lists';

/** What the user chose in the import dialog: one kind for every list, or several kinds. */
export type ListImportKind = ListKind | 'multi';

export interface ParsedListItem {
  text: string;
  /** The line had a checked box (`[x]`, ☑, ✅, ✔). */
  checked: boolean;
}

export interface ParsedList {
  /** Normalized, 1..LIST_TITLE_MAX characters (cut if longer, with a `title_too_long` error). */
  title: string;
  kind: ListKind;
  /** 1..MAX_ITEMS_PER_LIST items (lists without items are dropped). */
  items: ParsedListItem[];
  /** 1-based line of the `#` header, or `null` for the implicit list of lines before any header. */
  line: number | null;
}

/**
 * Why a line was not imported as is. The UI maps every code to a Hebrew message.
 * - `item_too_long`: the item is longer than LIST_ITEM_TEXT_MAX characters; it is skipped.
 * - `title_too_long`: the header is longer than LIST_TITLE_MAX; the list is kept with the title
 *   cut to the limit.
 * - `too_many_items`: the list already has MAX_ITEMS_PER_LIST items; reported once, on the first
 *   extra line, and every further item of that list is skipped.
 * - `too_many_lists`: the trip would have more than MAX_LISTS_PER_TRIP lists; reported on the
 *   first header that does not fit, and that list and every later one are skipped.
 * - `empty_list`: a header with no items; the list is dropped (a warning, nothing is lost).
 * - `ignored_line`: chat prose around the lists (an intro before the first header, a closing
 *   remark after the last marked item of a list), not imported. Only when the paste has
 *   structure (a `#` header or a bullet / number / box line); see `parseListImport`.
 */
export type ListImportErrorReason =
  | 'item_too_long'
  | 'title_too_long'
  | 'too_many_items'
  | 'too_many_lists'
  | 'empty_list'
  | 'ignored_line';

export interface ListImportError {
  /** 1-based line number in the pasted text. */
  line: number;
  reason: ListImportErrorReason;
}

export interface ListImportResult {
  lists: ParsedList[];
  /** In line order. None of them blocks the import of `lists`. */
  errors: ListImportError[];
}

export interface ListImportOptions {
  /** Lists the trip already has; they count against MAX_LISTS_PER_TRIP. Default 0. */
  existingListCount?: number;
}

const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/;
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
// A run of # alone, or followed by a space and the title: #1 priority or #hashtag is not a header.
const HEADER = /^#+(?:\s+(.*))?$/;
// Markdown horizontal rules (`---`, `***`, `___`, `===`), ignored like blank lines.
const RULE = /^([-*_=])(\s*\1){2,}$/;
// Code fences (```, ```markdown, ~~~), which chats put around a copyable answer.
const FENCE = /^(?:`{3,}|~{3,})/;
// A dash is a bullet only when no digit follows, so `-5° בלילה` keeps its minus sign.
const BULLET = /^(?:[-–—](?!\d)\s*|[•·▪◦]\s*|[*+]\s+)/;
const NUMBER = /^\d{1,3}[.)]\s+/;
// A task box: `[ ]`, `[x]`, `[X]`, `[v]`, `[✓]`, or a ☐ / ☑ / ✅ / ✔ / ✓ glyph (maybe emoji style).
const BOX = /^(?:\[\s?([xXvV✓✔])?\s?\]|([☐☑✅✔✓])\uFE0F?)\s*/u;
// Control characters the DB rejects (tabs become spaces first); pasted ones are noise, dropped.
// eslint-disable-next-line no-control-regex -- matching control characters is the point.
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;
const BOLD = /\*\*|__/g;

/** One cleaned line: bidi marks and bold markers removed, whitespace collapsed, trimmed. */
function cleanLine(raw: string): string {
  return normalizeListText(
    raw.replace(/\s/g, ' ').replace(CONTROL, '').replace(INVISIBLE, '').replace(BOLD, ''),
  );
}

/** Strips a trailing `:` and closing `#`s from a header title (`## ציוד: ##`). */
function cleanTitle(raw: string): string {
  return normalizeListText(raw.replace(/\s#+\s*$/, '').replace(/[:：]\s*$/, ''));
}

/** First `max` code points of `text`, trimmed. */
function cutTo(text: string, max: number): string {
  return [...text].slice(0, max).join('').trim();
}

interface ItemLine {
  text: string;
  checked: boolean;
  /** The line used a task box, a hint that the list is a checklist. */
  boxed: boolean;
  /** The line had a bullet, a number or a task box (it is not plain prose). */
  marked: boolean;
}

/**
 * Splits an item line into its text and check state: a bullet or a number (`1.` / `1)`), then
 * an optional task box, so `- [x] a` and `1. [x] a` are both a checked `a`.
 */
export function parseListItemLine(line: string): ItemLine {
  let rest = line;
  const bullet = BULLET.exec(rest);
  if (bullet) rest = rest.slice(bullet[0].length);
  const number = bullet ? null : NUMBER.exec(rest);
  if (number) rest = rest.slice(number[0].length);
  let checked = false;
  const box = BOX.exec(rest);
  if (box) {
    const mark = box[1] ?? box[2];
    checked = mark !== undefined && mark !== '☐';
    rest = rest.slice(box[0].length);
  }
  return {
    text: normalizeListText(rest),
    checked,
    boxed: box !== null,
    marked: bullet !== null || number !== null || box !== null,
  };
}

// Words in a header that name a kind, for "several lists" (`multi`). Lower-case; Hebrew has no case.
const KIND_KEYWORDS: readonly [ListKind, readonly string[]][] = [
  ['packing', ['ציוד', 'לארוז', 'אריזה', 'לקחת', 'packing', 'pack', 'gear']],
  [
    'todo',
    ['משימות', 'משימה', 'מטלות', 'לעשות', 'להזמין', 'הכנות', 'todo', 'to-do', 'to do', 'tasks'],
  ],
  ['notes', ['נקודות', 'חשוב', 'הערות', 'טיפים', 'לדעת', 'notes', 'tips']],
];

/**
 * Kind of a list in a "several lists" import: from keywords in its title (`ציוד` → packing,
 * `משימות` → to-do, `נקודות חשובות` → notes); otherwise a checklist when any of its lines had a task
 * box, else notes.
 */
export function inferListKind(title: string, boxed: boolean): ListKind {
  const lower = title.toLowerCase();
  for (const [kind, words] of KIND_KEYWORDS) {
    if (words.some((w) => lower.includes(w))) return kind;
  }
  return boxed ? 'todo' : 'notes';
}

interface Draft {
  title: string;
  /** `false` for an empty `#` title and for the implicit list before the first header. */
  explicitTitle: boolean;
  line: number | null;
  items: ParsedListItem[];
  boxed: boolean;
  /** `too_many_items` already reported. */
  full: boolean;
}

type Entry =
  | { line: number; header: true; title: string; titleTooLong: boolean }
  | { line: number; header: false; item: ItemLine };

/** Non-blank lines that are neither rules nor code fences, classified. */
function readEntries(text: string): Entry[] {
  const entries: Entry[] = [];
  text.split(LINE_BREAK).forEach((raw, index) => {
    const line = index + 1;
    // Rules are matched before the bold markers are removed (`***` and `___` contain them).
    const plain = normalizeListText(raw);
    if (RULE.test(plain) || FENCE.test(plain)) return;
    const clean = cleanLine(raw);
    if (clean === '') return;
    const header = HEADER.exec(clean);
    if (header) {
      const title = cleanTitle(header[1] ?? '');
      const titleTooLong = nameLength(title) > LIST_TITLE_MAX;
      entries.push({
        line,
        header: true,
        title: titleTooLong ? cutTo(title, LIST_TITLE_MAX) : title,
        titleTooLong,
      });
      return;
    }
    const item = parseListItemLine(clean);
    if (item.text !== '') entries.push({ line, header: false, item }); // else a bare bullet / box
  });
  return entries;
}

/**
 * Indexes of the plain (unmarked) lines that are chat prose rather than items. Only when the
 * paste has structure (a header or a marked line); otherwise every line is an item.
 * - Before the first header: every plain line when the paste has headers (an intro); without
 *   headers, plain lines before the first or after the last marked line.
 * - Under a header: plain lines after the last marked item, when the list has marked items (a
 *   closing remark). A list of only plain lines keeps them all.
 */
function proseIndexes(entries: readonly Entry[]): Set<number> {
  const prose = new Set<number>();
  const hasHeaders = entries.some((e) => e.header);
  if (!hasHeaders && !entries.some((e) => !e.header && e.item.marked)) return prose;

  const isMarked = (i: number) => {
    const e = entries[i];
    return e !== undefined && !e.header && e.item.marked;
  };
  // One section per header, plus the lines before the first header (`implicit`).
  const section = (start: number, end: number, implicit: boolean) => {
    let first = -1;
    let last = -1;
    for (let i = start; i < end; i += 1) {
      if (!isMarked(i)) continue;
      if (first < 0) first = i;
      last = i;
    }
    for (let i = start; i < end; i += 1) {
      if (isMarked(i)) continue;
      const before = implicit && (hasHeaders || i < first);
      const after = last >= 0 && i > last;
      if (before || after) prose.add(i);
    }
  };
  let start = 0;
  let implicit = true;
  entries.forEach((e, i) => {
    if (!e.header) return;
    section(start, i, implicit);
    implicit = false;
    start = i + 1;
  });
  section(start, entries.length, implicit);
  return prose;
}

function newDraft(title: string, explicitTitle: boolean, line: number | null): Draft {
  return { title, explicitTitle, line, items: [], boxed: false, full: false };
}

/**
 * Parses pasted AI text into lists (LIST-8). Pure and deterministic; safe to call on every
 * keystroke of the live preview (linear in the text length).
 * - `#` (any number, then a space) starts a list; the text after it is the title (none → the
 *   kind's name). `#1 priority` or `#hashtag` (no space) is not a header.
 * - Lines before the first header form one list titled with the chosen kind's Hebrew name.
 * - Every other non-blank line is an item; bullets, numbering and task boxes are removed, and
 *   `[x]` marks it checked. Blank lines, horizontal rules and code fences are ignored.
 * - Chat prose around structured lists (an intro, a closing remark) is skipped with
 *   `ignored_line` (see `proseIndexes`); a paste of plain lines only is all items.
 * - With a single `kind` every list gets it; with `multi` the kind is inferred (`inferListKind`).
 * - Limits: see `ListImportErrorReason`. Lists with no items are dropped (`empty_list`) and do not
 *   count against MAX_LISTS_PER_TRIP.
 */
export function parseListImport(
  text: string,
  kind: ListImportKind,
  options: ListImportOptions = {},
): ListImportResult {
  const errors: ListImportError[] = [];
  const drafts: Draft[] = [];
  let current: Draft | null = null;
  const entries = readEntries(text);
  const prose = proseIndexes(entries);

  entries.forEach((entry, index) => {
    const { line } = entry;
    if (entry.header) {
      if (entry.titleTooLong) errors.push({ line, reason: 'title_too_long' });
      current = newDraft(entry.title, entry.title !== '', line);
      drafts.push(current);
      return;
    }
    if (prose.has(index)) {
      errors.push({ line, reason: 'ignored_line' });
      return;
    }
    const { item } = entry;
    if (nameLength(item.text) > LIST_ITEM_TEXT_MAX) {
      errors.push({ line, reason: 'item_too_long' });
      return;
    }
    // The implicit list (no header yet) is opened by its first importable item.
    let list: Draft | null = current;
    if (list === null) {
      list = newDraft('', false, null);
      drafts.push(list);
      current = list;
    }
    if (list.items.length >= MAX_ITEMS_PER_LIST) {
      if (!list.full) errors.push({ line, reason: 'too_many_items' });
      list.full = true;
      return;
    }
    list.boxed ||= item.boxed;
    list.items.push({ text: item.text, checked: item.checked });
  });

  const room = Math.max(
    0,
    MAX_LISTS_PER_TRIP - Math.max(0, Math.floor(options.existingListCount ?? 0)),
  );
  const lists: ParsedList[] = [];
  let tooManyReported = false;
  for (const d of drafts) {
    // Only a header can be empty: the implicit list is opened by an item it keeps.
    const line = d.line ?? 1;
    if (d.items.length === 0) {
      errors.push({ line, reason: 'empty_list' });
      continue;
    }
    if (lists.length >= room) {
      if (!tooManyReported) errors.push({ line, reason: 'too_many_lists' });
      tooManyReported = true;
      continue;
    }
    const listKind = kind === 'multi' ? inferListKind(d.title, d.boxed) : kind;
    lists.push({
      title: d.explicitTitle ? d.title : LIST_KIND_DEFAULT_TITLES[listKind],
      kind: listKind,
      items: d.items,
      line: d.line,
    });
  }
  // Stable: errors of the same line keep their order.
  errors.sort((a, b) => a.line - b.line);
  return { lists, errors };
}

/** Total items of a parse result, for the preview and the "נוספו 3 רשימות, 42 פריטים" toast. */
export function countParsedItems(lists: readonly Pick<ParsedList, 'items'>[]): number {
  return lists.reduce((sum, l) => sum + l.items.length, 0);
}
