import {
  countParsedItems,
  inferListKind,
  parseListImport,
  parseListItemLine,
  type ParsedListItem,
} from './listImportParser';
import {
  LIST_ITEM_TEXT_MAX,
  LIST_TITLE_MAX,
  MAX_ITEMS_PER_LIST,
  MAX_LISTS_PER_TRIP,
} from './lists';

const RLM = String.fromCharCode(0x200f);
const LRM = String.fromCharCode(0x200e);
const BOM = String.fromCharCode(0xfeff);
const LS = String.fromCharCode(0x2028);
const VS16 = String.fromCharCode(0xfe0f);

const open = (text: string): ParsedListItem => ({ text, checked: false });
const done = (text: string): ParsedListItem => ({ text, checked: true });

describe('parseListItemLine', () => {
  it.each([
    ['- דרכון', 'דרכון', false],
    ['-דרכון', 'דרכון', false],
    ['* דרכון', 'דרכון', false],
    ['• דרכון', 'דרכון', false],
    ['– דרכון', 'דרכון', false],
    ['+ דרכון', 'דרכון', false],
    ['1. דרכון', 'דרכון', false],
    ['12) דרכון', 'דרכון', false],
    ['[ ] דרכון', 'דרכון', false],
    ['[] דרכון', 'דרכון', false],
    ['[x] דרכון', 'דרכון', true],
    ['[X] דרכון', 'דרכון', true],
    ['[v] דרכון', 'דרכון', true],
    ['- [ ] דרכון', 'דרכון', false],
    ['- [x] דרכון', 'דרכון', true],
    ['* [x] דרכון', 'דרכון', true],
    ['☐ דרכון', 'דרכון', false],
    ['☑ דרכון', 'דרכון', true],
    ['✅ דרכון', 'דרכון', true],
    [`✔${VS16} דרכון`, 'דרכון', true],
    ['דרכון', 'דרכון', false],
    ['*דגש* חשוב', '*דגש* חשוב', false],
    ['+972 טלפון', '+972 טלפון', false],
    ['2027 שנה', '2027 שנה', false],
    ['-5° בלילה', '-5° בלילה', false],
    ['- -5° בלילה', '-5° בלילה', false],
    ['–3 מעלות', '–3 מעלות', false],
    ['1. [x] done', 'done', true],
    ['2) ☐ open', 'open', false],
    ['-', '', false],
    ['[x]', '', true],
  ])('%j → %j (checked %s)', (line, text, checked) => {
    const result = parseListItemLine(line);
    expect(result.text).toBe(text);
    expect(result.checked).toBe(checked);
  });

  it('reports task boxes', () => {
    expect(parseListItemLine('- [ ] a').boxed).toBe(true);
    expect(parseListItemLine('- a').boxed).toBe(false);
  });

  it.each([
    ['- a', true],
    ['1. a', true],
    ['[ ] a', true],
    ['a', false],
    ['-5°', false],
  ])('%j is marked: %s', (line, marked) => {
    expect(parseListItemLine(line).marked).toBe(marked);
  });
});

describe('inferListKind', () => {
  it.each([
    ['ציוד לטיול', false, 'packing'],
    ['מה לארוז', false, 'packing'],
    ['Packing list', false, 'packing'],
    ['משימות', false, 'todo'],
    ['דברים לעשות לפני הטיול', false, 'todo'],
    ['To-Do', false, 'todo'],
    ['נקודות חשובות', false, 'notes'],
    ['טיפים', false, 'notes'],
    ['מסעדות מומלצות', false, 'notes'],
    ['מסעדות מומלצות', true, 'todo'],
    ['', false, 'notes'],
  ] as const)('%j (boxed %s) → %s', (title, boxed, kind) => {
    expect(inferListKind(title, boxed)).toBe(kind);
  });
});

describe('parseListImport', () => {
  it('reads the prompt format', () => {
    const text = ['# ציוד לטיול', '- מטען', '- דרכון', '', '# משימות', '- ביטוח'].join('\n');
    expect(parseListImport(text, 'packing')).toEqual({
      lists: [
        { title: 'ציוד לטיול', kind: 'packing', items: [open('מטען'), open('דרכון')], line: 1 },
        { title: 'משימות', kind: 'packing', items: [open('ביטוח')], line: 5 },
      ],
      errors: [],
    });
  });

  it('infers each kind for "several lists"', () => {
    const text = ['# משימות', '- ביטוח', '# ציוד לטיול', '- מטען', '# נקודות חשובות', '- טיפ'];
    const { lists } = parseListImport(text.join('\n'), 'multi');
    expect(lists.map((l) => l.kind)).toEqual(['todo', 'packing', 'notes']);
  });

  it('accepts any number of #, closing #, a trailing colon and bold', () => {
    const text = ['### **ציוד:** ##', '- a', '#  משימות', '- b'].join('\n');
    expect(parseListImport(text, 'todo').lists.map((l) => l.title)).toEqual(['ציוד', 'משימות']);
  });

  it.each(['#1 priority', '#hashtag', '##כותרת'])(
    '%j (no space after the #) is an item, not a header',
    (line) => {
      // Plain line first: a plain line before the list's first marked item is an item.
      const result = parseListImport(['# רשימה', line, `- ${line}`].join('\n'), 'todo');
      expect(result.lists).toHaveLength(1);
      expect(result.lists[0]?.items).toEqual([open(line), open(line)]);
    },
  );

  it('a lone run of # is a header without a title', () => {
    const result = parseListImport(['###', '- a'].join('\n'), 'packing');
    expect(result.lists[0]).toMatchObject({ title: 'ציוד לטיול', line: 1 });
  });

  it('uses the kind name for an empty header', () => {
    const { lists } = parseListImport('#\n- a', 'notes');
    expect(lists[0]?.title).toBe('נקודות חשובות');
    expect(parseListImport('##  \n- [x] a', 'multi').lists[0]).toMatchObject({
      title: 'משימות',
      kind: 'todo',
    });
  });

  it('a paste of plain lines only is all items', () => {
    const text = ['דרכון', 'מטען', '', 'מטריה'].join('\n');
    expect(parseListImport(text, 'packing')).toEqual({
      lists: [
        {
          title: 'ציוד לטיול',
          kind: 'packing',
          items: [open('דרכון'), open('מטען'), open('מטריה')],
          line: null,
        },
      ],
      errors: [],
    });
  });

  it('a header followed by plain lines only keeps them all', () => {
    const result = parseListImport(['# ציוד', 'דרכון', 'מטען'].join('\n'), 'packing');
    expect(result.lists[0]?.items).toEqual([open('דרכון'), open('מטען')]);
    expect(result.errors).toEqual([]);
  });

  it('puts marked lines before the first header into one list named after the kind', () => {
    const text = ['- דרכון', '* מטען', '', '# אחר', '- x'].join('\n');
    expect(parseListImport(text, 'packing').lists).toEqual([
      { title: 'ציוד לטיול', kind: 'packing', items: [open('דרכון'), open('מטען')], line: null },
      { title: 'אחר', kind: 'packing', items: [open('x')], line: 4 },
    ]);
  });

  it('names the implicit list by the inferred kind for "several lists"', () => {
    expect(parseListImport('- a\n- b', 'multi').lists[0]).toMatchObject({
      title: 'נקודות חשובות',
      kind: 'notes',
    });
  });

  it('keeps the check state of task boxes', () => {
    const text = ['# משימות', '- [x] ביטוח', '- [ ] כרטיסים', '[X] דרכון', '1. [x] מפות'];
    expect(parseListImport(text.join('\n'), 'todo').lists[0]?.items).toEqual([
      done('ביטוח'),
      open('כרטיסים'),
      done('דרכון'),
      done('מפות'),
    ]);
  });

  it('ignores blank lines, horizontal rules and bare bullets', () => {
    const text = ['', '# א', '   ', '---', '- a', '***', '-', '___', '- b', '==='].join('\n');
    const result = parseListImport(text, 'todo');
    expect(result.lists[0]?.items).toEqual([open('a'), open('b')]);
    expect(result.errors).toEqual([]);
  });

  it('cleans RTL marks, BOM, bold and extra spaces', () => {
    const text = `${BOM}# ${RLM}ציוד${LRM}\r\n- **מטען**   נייד${RLM}\r\n- __דרכון__`;
    expect(parseListImport(text, 'packing').lists[0]).toMatchObject({
      title: 'ציוד',
      items: [open('מטען נייד'), open('דרכון')],
    });
  });

  it('drops control characters and turns tabs into spaces', () => {
    const text = `# a${String.fromCharCode(1)}b
-${String.fromCharCode(9)}x${String.fromCharCode(9)}y${String.fromCharCode(0x7f)}`;
    expect(parseListImport(text, 'todo').lists[0]).toMatchObject({
      title: 'ab',
      items: [open('x y')],
    });
  });

  it('splits on every kind of line break', () => {
    const text = `# a\r- x\n- y${LS}- z`;
    expect(parseListImport(text, 'todo').lists[0]?.items.map((i) => i.text)).toEqual([
      'x',
      'y',
      'z',
    ]);
  });

  it('drops a header without items, with a warning', () => {
    const text = ['# ריק', '', '# מלא', '- a', '# גם ריק'].join('\n');
    const result = parseListImport(text, 'todo');
    expect(result.lists.map((l) => l.title)).toEqual(['מלא']);
    expect(result.errors).toEqual([
      { line: 1, reason: 'empty_list' },
      { line: 5, reason: 'empty_list' },
    ]);
  });

  it('returns nothing for empty text', () => {
    expect(parseListImport('', 'todo')).toEqual({ lists: [], errors: [] });
    expect(parseListImport(' \n\n ', 'multi')).toEqual({ lists: [], errors: [] });
  });

  describe('limits', () => {
    it('skips an item that is too long', () => {
      const text = ['# a', '- ok', `- ${'x'.repeat(LIST_ITEM_TEXT_MAX + 1)}`, '- ok2'].join('\n');
      const result = parseListImport(text, 'todo');
      expect(result.lists[0]?.items).toEqual([open('ok'), open('ok2')]);
      expect(result.errors).toEqual([{ line: 3, reason: 'item_too_long' }]);
    });

    it('accepts an item at the limit', () => {
      const text = `- ${'x'.repeat(LIST_ITEM_TEXT_MAX)}`;
      expect(parseListImport(text, 'todo').errors).toEqual([]);
    });

    it('cuts a title that is too long and reports it', () => {
      const long = 'א'.repeat(LIST_TITLE_MAX + 5);
      const result = parseListImport(`# ${long}\n- a`, 'todo');
      expect(result.lists[0]?.title).toBe('א'.repeat(LIST_TITLE_MAX));
      expect(result.errors).toEqual([{ line: 1, reason: 'title_too_long' }]);
    });

    it('stops a list at MAX_ITEMS_PER_LIST and reports the first extra line once', () => {
      const items = Array.from({ length: MAX_ITEMS_PER_LIST + 3 }, (_, i) => `- ${i + 1}`);
      const result = parseListImport(['# a', ...items, '# b', '- z'].join('\n'), 'todo');
      expect(result.lists[0]?.items).toHaveLength(MAX_ITEMS_PER_LIST);
      expect(result.lists[0]?.items.at(-1)?.text).toBe(String(MAX_ITEMS_PER_LIST));
      expect(result.lists[1]?.items).toEqual([open('z')]);
      expect(result.errors).toEqual([{ line: MAX_ITEMS_PER_LIST + 2, reason: 'too_many_items' }]);
    });

    it('stops at MAX_LISTS_PER_TRIP lists and reports the first list that does not fit', () => {
      const lines = Array.from({ length: MAX_LISTS_PER_TRIP + 2 }, (_, i) => [
        `# ${i + 1}`,
        '- x',
      ]).flat();
      const result = parseListImport(lines.join('\n'), 'todo');
      expect(result.lists).toHaveLength(MAX_LISTS_PER_TRIP);
      expect(result.errors).toEqual([
        { line: 2 * MAX_LISTS_PER_TRIP + 1, reason: 'too_many_lists' },
      ]);
    });

    it('counts the trip existing lists, but not empty headers', () => {
      const text = ['# ריק', '# 1', '- x', '# 2', '- y', '# 3', '- z'].join('\n');
      const result = parseListImport(text, 'todo', { existingListCount: MAX_LISTS_PER_TRIP - 2 });
      expect(result.lists.map((l) => l.title)).toEqual(['1', '2']);
      expect(result.errors).toEqual([
        { line: 1, reason: 'empty_list' },
        { line: 6, reason: 'too_many_lists' },
      ]);
    });

    it('reports the implicit list on line 1 when the trip is full', () => {
      const result = parseListImport('- x', 'todo', { existingListCount: MAX_LISTS_PER_TRIP });
      expect(result.lists).toEqual([]);
      expect(result.errors).toEqual([{ line: 1, reason: 'too_many_lists' }]);
    });

    it('treats a negative or fractional existing count sensibly', () => {
      expect(parseListImport('- x', 'todo', { existingListCount: -3 }).lists).toHaveLength(1);
      expect(
        parseListImport('- x', 'todo', { existingListCount: MAX_LISTS_PER_TRIP - 0.5 }).lists,
      ).toHaveLength(1);
    });
  });

  it('stays fast on a long paste', () => {
    const text = Array.from({ length: 20_000 }, (_, i) => (i % 100 === 0 ? `# ${i}` : `- ${i}`));
    const started = performance.now();
    parseListImport(text.join('\n'), 'multi');
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('parseListImport — real chat answers (prose and fences ignored)', () => {
  it('a ChatGPT answer with an intro, code fences and an outro', () => {
    const answer = [
      'בשמחה! הנה הרשימות:', // 1
      '', // 2
      '```markdown', // 3
      '# משימות', // 4
      '- להזמין ביטוח נסיעות', // 5
      '- לבדוק תוקף דרכון', // 6
      '', // 7
      '# ציוד לטיול', // 8
      '- מטען לטלפון', // 9
      '- נעלי הליכה', // 10
      '```', // 11
      '', // 12
      'בהצלחה! אם תרצו, אפשר להוסיף עוד פריטים.', // 13
    ].join('\n');
    const result = parseListImport(answer, 'multi');
    expect(result.lists).toEqual([
      {
        title: 'משימות',
        kind: 'todo',
        items: [open('להזמין ביטוח נסיעות'), open('לבדוק תוקף דרכון')],
        line: 4,
      },
      {
        title: 'ציוד לטיול',
        kind: 'packing',
        items: [open('מטען לטלפון'), open('נעלי הליכה')],
        line: 8,
      },
    ]);
    expect(result.errors).toEqual([
      { line: 1, reason: 'ignored_line' },
      { line: 13, reason: 'ignored_line' },
    ]);
  });

  it('a Claude answer with ## headers, bold, numbering and a closing remark', () => {
    const answer = [
      'הנה רשימת ציוד מותאמת לטיול לרומא במרץ:', // 1
      '', // 2
      '## **בגדים**', // 3
      '1. מעיל קל', // 4
      '2. נעלי הליכה נוחות', // 5
      '', // 6
      '## **מסמכים**', // 7
      '- דרכון', // 8
      '- ביטוח נסיעות', // 9
      '', // 10
      'כדאי לבדוק את תחזית מזג האוויר כמה ימים לפני הנסיעה.', // 11
    ].join('\n');
    const result = parseListImport(answer, 'packing');
    expect(result.lists.map((l) => [l.title, l.items.map((i) => i.text)])).toEqual([
      ['בגדים', ['מעיל קל', 'נעלי הליכה נוחות']],
      ['מסמכים', ['דרכון', 'ביטוח נסיעות']],
    ]);
    expect(result.errors).toEqual([
      { line: 1, reason: 'ignored_line' },
      { line: 11, reason: 'ignored_line' },
    ]);
  });

  it('without headers: prose before the first and after the last marked line is ignored', () => {
    const answer = ['הנה הרשימה:', '- דרכון', 'מטען', '- מטריה', 'נסיעה טובה!'].join('\n');
    const result = parseListImport(answer, 'packing');
    // A plain line between marked ones is kept as an item.
    expect(result.lists[0]?.items).toEqual([open('דרכון'), open('מטען'), open('מטריה')]);
    expect(result.errors).toEqual([
      { line: 1, reason: 'ignored_line' },
      { line: 5, reason: 'ignored_line' },
    ]);
  });

  it('ignores ~~~ fences too', () => {
    const result = parseListImport(['~~~', '- a', '~~~'].join('\n'), 'todo');
    expect(result.lists[0]?.items).toEqual([open('a')]);
    expect(result.errors).toEqual([]);
  });

  it('a too-long first item opens no implicit list (no empty_list for it)', () => {
    const long = `- ${'x'.repeat(LIST_ITEM_TEXT_MAX + 1)}`;
    expect(parseListImport([long, '# a', '- b'].join('\n'), 'todo')).toEqual({
      lists: [{ title: 'a', kind: 'todo', items: [open('b')], line: 2 }],
      errors: [{ line: 1, reason: 'item_too_long' }],
    });
  });
});

describe('countParsedItems', () => {
  it('sums the items of every list', () => {
    expect(countParsedItems([{ items: [open('a'), open('b')] }, { items: [done('c')] }])).toBe(3);
    expect(countParsedItems([])).toBe(0);
  });
});
