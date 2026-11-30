import type { AiPromptTrip } from './aiPrompt';
import {
  buildListAiPrompt,
  LIST_AI_ITEM_MAX,
  LIST_AI_MAX_ITEMS,
  LIST_AI_PROMPT_EXAMPLES,
  LIST_IMPORT_KINDS,
  listAiPromptExample,
} from './listAiPrompt';
import { parseListImport } from './listImportParser';
import { LIST_ITEM_TEXT_MAX, LIST_KIND_DEFAULT_TITLES, LIST_KINDS, LIST_TITLE_MAX } from './lists';

const rome: AiPromptTrip = {
  name: ' רומא ',
  window: { startDate: '2027-03-01', startMinute: 600, endDate: '2027-03-05', endMinute: 1200 },
};

/** The lines after "דוגמה לפורמט:", i.e. the example answer the AI copies. */
function exampleOf(prompt: string): string {
  const marker = 'דוגמה לפורמט:\n';
  return prompt.slice(prompt.indexOf(marker) + marker.length);
}

describe('buildListAiPrompt', () => {
  it('offers every kind and "several lists"', () => {
    expect(LIST_IMPORT_KINDS).toEqual(['todo', 'packing', 'notes', 'multi']);
  });

  it.each(LIST_IMPORT_KINDS)('%s: names the destination, the dates and the days', (kind) => {
    const prompt = buildListAiPrompt(rome, kind);
    expect(prompt).toContain('טיול לרומא, בתאריכים 1.3.2027–5.3.2027 (5 ימים).');
  });

  it('describes a one-day trip', () => {
    const prompt = buildListAiPrompt(
      { name: 'חיפה', window: { ...rome.window, endDate: '2027-03-01' } },
      'todo',
    );
    expect(prompt).toContain('בתאריך 1.3.2027 (יום אחד)');
  });

  it('asks for the # title / - item format with concise items and nothing else', () => {
    const prompt = buildListAiPrompt(rome, 'packing');
    expect(prompt).toContain('שורת כותרת: התו "#"');
    expect(prompt).toContain('שמתחילה ב-"- "');
    expect(prompt).toContain(`עד ${LIST_AI_ITEM_MAX} תווים לפריט`);
    expect(prompt).toContain(`לכל היותר ${LIST_AI_MAX_ITEMS} פריטים ברשימה`);
    expect(prompt).toContain(`עד ${LIST_TITLE_MAX} תווים`);
    expect(prompt).toContain('בלי שום טקסט אחר');
  });

  it('asks for concise items well below the stored limit', () => {
    expect(LIST_AI_ITEM_MAX).toBeLessThan(LIST_ITEM_TEXT_MAX);
  });

  it.each([
    ['todo', 'רשימת משימות'],
    ['packing', 'רשימת ציוד'],
    ['notes', 'נקודות חשובות לדעת'],
  ] as const)('%s: asks for that kind of list', (kind, phrase) => {
    const prompt = buildListAiPrompt(rome, kind);
    expect(prompt).toContain(phrase);
    expect(prompt).toContain(`"# ${LIST_KIND_DEFAULT_TITLES[kind]}"`);
  });

  it('multi: asks for three lists titled with the kind names', () => {
    const prompt = buildListAiPrompt(rome, 'multi');
    expect(prompt).toContain('שלוש רשימות');
    for (const kind of LIST_KINDS) {
      expect(prompt).toContain(`"# ${LIST_KIND_DEFAULT_TITLES[kind]}"`);
    }
    expect(prompt).toContain('בכל רשימה');
  });

  it('ends with the example block', () => {
    for (const kind of LIST_IMPORT_KINDS) {
      expect(exampleOf(buildListAiPrompt(rome, kind))).toBe(listAiPromptExample(kind).join('\n'));
    }
  });
});

describe('round trip: the prompt example parses cleanly', () => {
  it.each(LIST_KINDS)('%s', (kind) => {
    const result = parseListImport(exampleOf(buildListAiPrompt(rome, kind)), kind);
    expect(result.errors).toEqual([]);
    expect(result.lists).toHaveLength(1);
    expect(result.lists[0]?.kind).toBe(kind);
    expect(result.lists[0]?.items).toHaveLength(LIST_AI_PROMPT_EXAMPLES[kind].length - 1);
    expect(result.lists[0]?.items.every((i) => !i.checked)).toBe(true);
  });

  it('multi: one list per kind, each kind inferred from its title', () => {
    const result = parseListImport(exampleOf(buildListAiPrompt(rome, 'multi')), 'multi');
    expect(result.errors).toEqual([]);
    expect(result.lists.map((l) => [l.title, l.kind])).toEqual(
      LIST_KINDS.map((k) => [LIST_KIND_DEFAULT_TITLES[k], k]),
    );
  });

  it('a typical chat answer with ## headers, bold, numbering and a rule still parses', () => {
    const answer = [
      '## **משימות**',
      '1. להזמין ביטוח נסיעות',
      '2. לבדוק תוקף דרכון',
      '',
      '## **ציוד לטיול**',
      '* מטען לטלפון',
      '* **נעלי הליכה** נוחות',
      '',
      '---',
      '## נקודות חשובות:',
      '- רוב המוזיאונים סגורים ביום שני',
    ].join('\n');
    const result = parseListImport(answer, 'multi');
    expect(result.errors).toEqual([]);
    expect(result.lists.map((l) => l.kind)).toEqual(['todo', 'packing', 'notes']);
    expect(result.lists[1]?.items.map((i) => i.text)).toEqual(['מטען לטלפון', 'נעלי הליכה נוחות']);
  });

  it('every example item respects the asked length', () => {
    for (const kind of LIST_KINDS) {
      for (const line of LIST_AI_PROMPT_EXAMPLES[kind]) {
        expect([...line].length).toBeLessThanOrEqual(LIST_AI_ITEM_MAX);
      }
    }
  });
});
