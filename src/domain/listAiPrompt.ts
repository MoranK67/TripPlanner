// Ready-made message for an AI chat (LIST-8): the user copies it from the lists import dialog,
// pastes it into ChatGPT or Claude, and pastes the answer back. The format it asks for is exactly
// what `parseListImport` reads (round-trip tested), and its limits come from the same constants.

import { type AiPromptTrip, describeTripDates } from './aiPrompt';
import type { ListImportKind } from './listImportParser';
import { LIST_KIND_DEFAULT_TITLES, LIST_TITLE_MAX, type ListKind } from './lists';

/** Items the prompt asks for at most, per list: enough for a real list, well below the limit. */
export const LIST_AI_MAX_ITEMS = 40;
/** Item length the prompt asks for at most: concise, well below LIST_ITEM_TEXT_MAX. */
export const LIST_AI_ITEM_MAX = 80;

/** Every choice of the import dialog, in the order it offers them. */
export const LIST_IMPORT_KINDS: readonly ListImportKind[] = ['todo', 'packing', 'notes', 'multi'];

/** What each kind of list should contain, in the words of the prompt. */
const KIND_REQUEST: Readonly<Record<ListKind, string>> = {
  todo: 'רשימת משימות להכנה לטיול: מה צריך לעשות, להזמין ולסדר לפני הטיול ובמהלכו (למשל מסמכים, כרטיסים, הזמנות, ביטוח, כסף).',
  packing:
    'רשימת ציוד לטיול: מה לארוז, בהתאם ליעד, לעונה ולמספר הימים (למשל בגדים, מסמכים, טואלטיקה, אלקטרוניקה, תרופות).',
  notes:
    'רשימת נקודות חשובות לדעת על היעד: דברים שכדאי לזכור (למשל תחבורה, כסף ותשלומים, מנהגים, בטיחות, שעות פתיחה, מספרי חירום).',
};

/**
 * Example answers per kind. They must stay valid for `parseListImport` (tested), because the AI
 * copies their shape.
 */
export const LIST_AI_PROMPT_EXAMPLES: Readonly<Record<ListKind, readonly string[]>> = {
  todo: ['# משימות', '- להזמין ביטוח נסיעות', '- לבדוק תוקף דרכון', '- להוריד מפות לא מקוונות'],
  packing: ['# ציוד לטיול', '- מטען לטלפון', '- נעלי הליכה נוחות', '- מטריה מתקפלת'],
  notes: [
    '# נקודות חשובות',
    '- תחבורה ציבורית: לקנות כרטיס יומי',
    '- רוב המוזיאונים סגורים ביום שני',
  ],
};

/** The example block of the prompt: one list, or one list per kind for `multi`. */
export function listAiPromptExample(kind: ListImportKind): string[] {
  if (kind !== 'multi') return [...LIST_AI_PROMPT_EXAMPLES[kind]];
  const kinds: readonly ListKind[] = ['todo', 'packing', 'notes'];
  return kinds.flatMap((k, i) => [...(i > 0 ? [''] : []), ...LIST_AI_PROMPT_EXAMPLES[k]]);
}

/**
 * Hebrew message asking an AI chat for lists for the trip (LIST-8): the destination (the trip
 * name), the dates and the number of days, what the chosen kind of list should contain, and the
 * `# title` / `- item` format with concise items and no other text. For `multi` it asks for three
 * lists, one per kind, titled with the kinds' Hebrew names (so the parser infers each kind).
 * Plain text, ready for the clipboard.
 */
export function buildListAiPrompt(trip: AiPromptTrip, kind: ListImportKind): string {
  const destination = trip.name.trim();
  const multi = kind === 'multi';
  const request = multi
    ? [
        'בבקשה הכינו שלוש רשימות לטיול, בפורמט שאפשר להדביק כמו שהוא באפליקציה לתכנון הטיול:',
        `1. "${LIST_KIND_DEFAULT_TITLES.todo}" — ${KIND_REQUEST.todo}`,
        `2. "${LIST_KIND_DEFAULT_TITLES.packing}" — ${KIND_REQUEST.packing}`,
        `3. "${LIST_KIND_DEFAULT_TITLES.notes}" — ${KIND_REQUEST.notes}`,
      ]
    : [
        `בבקשה הכינו ${KIND_REQUEST[kind]}`,
        'הרשימה צריכה להיות בפורמט שאפשר להדביק כמו שהוא באפליקציה לתכנון הטיול.',
      ];
  return [
    `אנחנו מתכננים טיול ל${destination}, ${describeTripDates(trip.window)}.`,
    ...request,
    '',
    'כללים:',
    multi
      ? `- כל רשימה מתחילה בשורת כותרת: התו "#", רווח ושם הרשימה בדיוק כמו למעלה (${Object.values(
          LIST_KIND_DEFAULT_TITLES,
        )
          .map((t) => `"# ${t}"`)
          .join(', ')}).`
      : `- הרשימה מתחילה בשורת כותרת: התו "#", רווח ושם קצר לרשימה, עד ${LIST_TITLE_MAX} תווים (למשל "# ${LIST_KIND_DEFAULT_TITLES[kind]}").`,
    '- כל פריט בשורה נפרדת שמתחילה ב-"- " (מקף ורווח).',
    `- פריטים קצרים וממוקדים: עד ${LIST_AI_ITEM_MAX} תווים לפריט, בלי הסברים ארוכים.`,
    `- לכל היותר ${LIST_AI_MAX_ITEMS} פריטים ${multi ? 'בכל רשימה' : 'ברשימה'}, בלי כפילויות.`,
    '- בלי תתי-פריטים, מספור, הדגשות (**) או אימוג׳י.',
    '- בלי שום טקסט אחר לפני הרשימה או אחריה — רק הכותרות והפריטים.',
    '',
    'דוגמה לפורמט:',
    ...listAiPromptExample(kind),
  ].join('\n');
}
