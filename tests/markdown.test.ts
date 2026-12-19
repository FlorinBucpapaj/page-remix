import { describe, expect, it } from 'vitest';
import { highlight, parseInline, parseMarkdown, type Block, type Inline } from '../src/entrypoints/sidepanel/Markdown';

const text = (v: string): Inline => ({ t: 'text', v });
const para = (...c: Inline[]): Block => ({ t: 'p', c });

describe('blocks', () => {
  it('paragraphs with soft line breaks', () => {
    expect(parseMarkdown('one\ntwo\n\nthree')).toEqual([para(text('one'), { t: 'br' }, text('two')), para(text('three'))]);
  });

  it('headings, rules and quotes', () => {
    expect(parseMarkdown('# Title #\n###### small\n---\n> quoted\n> **bold**')).toEqual([
      { t: 'h', level: 1, c: [text('Title')] },
      { t: 'h', level: 6, c: [text('small')] },
      { t: 'hr' },
      { t: 'quote', c: [para(text('quoted'), { t: 'br' }, { t: 'strong', c: [text('bold')] })] },
    ]);
    expect(parseMarkdown('#hashtag')).toEqual([para(text('#hashtag'))]);
  });

  it('bullet lists, nested by indentation', () => {
    const [list] = parseMarkdown('- a\n  - b\n    - c\n* not a sibling? still a list\n- d');
    expect(list).toMatchObject({ t: 'list', ordered: false });
    const items = (list as Extract<Block, { t: 'list' }>).items;
    expect(items.map((it) => it.c[0])).toEqual([para(text('a')), para(text('not a sibling? still a list')), para(text('d'))]);
    expect(items[0].c[1]).toEqual({
      t: 'list',
      ordered: false,
      start: 1,
      items: [{ checked: null, c: [para(text('b')), { t: 'list', ordered: false, start: 1, items: [{ checked: null, c: [para(text('c'))] }] }] }],
    });
  });

  it('numbered lists with a start number, sub-bullets and loose items', () => {
    const [list, after] = parseMarkdown('3. three\n   - sub\n\n4) four\n\nafter');
    expect(list).toEqual({
      t: 'list',
      ordered: true,
      start: 3,
      items: [
        { checked: null, c: [para(text('three')), { t: 'list', ordered: false, start: 1, items: [{ checked: null, c: [para(text('sub'))] }] }] },
        { checked: null, c: [para(text('four'))] },
      ],
    });
    expect(after).toEqual(para(text('after')));
  });

  it('a list can interrupt a paragraph, but "2024." cannot', () => {
    expect(parseMarkdown('Steps:\n- one').map((b) => b.t)).toEqual(['p', 'list']);
    expect(parseMarkdown('In\n2024. was a year').map((b) => b.t)).toEqual(['p']);
  });

  it('task lists', () => {
    const [list] = parseMarkdown('- [ ] todo\n- [x] done\n- [X] Done\n- plain');
    expect((list as Extract<Block, { t: 'list' }>).items).toEqual([
      { checked: false, c: [para(text('todo'))] },
      { checked: true, c: [para(text('done'))] },
      { checked: true, c: [para(text('Done'))] },
      { checked: null, c: [para(text('plain'))] },
    ]);
  });

  it('tables with alignment, escaped pipes and ragged rows', () => {
    const [table] = parseMarkdown('| L | C | R | N |\n|:--|:-:|--:|---|\n| 1 | **2** | a \\| b |\n| x |');
    expect(table).toEqual({
      t: 'table',
      align: ['left', 'center', 'right', null],
      head: [[text('L')], [text('C')], [text('R')], [text('N')]],
      rows: [
        [[text('1')], [{ t: 'strong', c: [text('2')] }], [text('a | b')], []],
        [[text('x')], [], [], []],
      ],
    });
  });

  it('a pipe without a delimiter row is just text', () => {
    expect(parseMarkdown('a | b\nc | d')).toEqual([para(text('a | b'), { t: 'br' }, text('c | d'))]);
  });

  it('fenced code: closed, tilde, nested in a list, and unclosed', () => {
    expect(parseMarkdown('```JS\nconst a = 1;\n\n**not bold**\n```\nafter')).toEqual([
      { t: 'code', lang: 'js', code: 'const a = 1;\n\n**not bold**', open: false },
      para(text('after')),
    ]);
    expect(parseMarkdown('~~~\n```\n~~~')).toEqual([{ t: 'code', lang: '', code: '```', open: false }]);
    const [list] = parseMarkdown('- run:\n  ```sh\n  npm i\n  ```');
    expect((list as Extract<Block, { t: 'list' }>).items[0].c[1]).toEqual({ t: 'code', lang: 'sh', code: 'npm i', open: false });
    expect(parseMarkdown('Text\n```json\n{"a": 1', { streaming: true })).toEqual([para(text('Text')), { t: 'code', lang: 'json', code: '{"a": 1', open: true }]);
    expect(parseMarkdown('```', { streaming: true })).toEqual([{ t: 'code', lang: '', code: '', open: true }]);
  });

  it('raw HTML stays text', () => {
    expect(parseMarkdown('<script>alert(1)</script>\n<b onclick="x()">hi</b>')).toEqual([
      para(text('<script>alert(1)</script>'), { t: 'br' }, text('<b onclick="x()">hi</b>')),
    ]);
  });
});

describe('inline', () => {
  it('emphasis, strike and code', () => {
    expect(parseInline('**b** *i* _i_ ***bi*** ~~s~~ `c`')).toEqual([
      { t: 'strong', c: [text('b')] },
      text(' '),
      { t: 'em', c: [text('i')] },
      text(' '),
      { t: 'em', c: [text('i')] },
      text(' '),
      { t: 'em', c: [{ t: 'strong', c: [text('bi')] }] },
      text(' '),
      { t: 'del', c: [text('s')] },
      text(' '),
      { t: 'code', v: 'c' },
    ]);
  });

  it('nested emphasis and literal stars', () => {
    expect(parseInline('*a **b** c*')).toEqual([{ t: 'em', c: [text('a '), { t: 'strong', c: [text('b')] }, text(' c')] }]);
    expect(parseInline('**bold *it***')).toEqual([{ t: 'strong', c: [text('bold '), { t: 'em', c: [text('it')] }] }]);
    expect(parseInline('2 * 3 * 4 and snake_case_name')).toEqual([text('2 * 3 * 4 and snake_case_name')]);
    expect(parseInline('**unclosed')).toEqual([text('**unclosed')]);
  });

  it('code spans keep their content raw', () => {
    expect(parseInline('`` a ` b `` and `*x*`')).toEqual([{ t: 'code', v: 'a ` b' }, text(' and '), { t: 'code', v: '*x*' }]);
  });

  it('links only for http(s) and mailto', () => {
    expect(parseInline('[site](https://example.com "title")')).toEqual([{ t: 'link', href: 'https://example.com', c: [text('site')] }]);
    expect(parseInline('[mail](mailto:a@b.c)')).toEqual([{ t: 'link', href: 'mailto:a@b.c', c: [text('mail')] }]);
    expect(parseInline('[click](javascript:alert(1))')).toEqual([text('click')]);
    expect(parseInline('[x](JavaScript:alert(1)) [y](data:text/html,hi) [z](/relative)')).toEqual([text('x y z')]);
    expect(parseInline('[**b**](http://a.b)')).toEqual([{ t: 'link', href: 'http://a.b', c: [{ t: 'strong', c: [text('b')] }] }]);
  });

  it('autolinks bare URLs without trailing punctuation', () => {
    expect(parseInline('See https://example.com/a_(b). Or (https://x.io/y).')).toEqual([
      text('See '),
      { t: 'link', href: 'https://example.com/a_(b)', c: [text('https://example.com/a_(b)')] },
      text('. Or ('),
      { t: 'link', href: 'https://x.io/y', c: [text('https://x.io/y')] },
      text(').'),
    ]);
    expect(parseInline('xhttps://no and https:// alone')).toEqual([text('xhttps://no and https:// alone')]);
  });

  it('backslash escapes', () => {
    expect(parseInline('\\*not em\\* \\[x\\](y) \\`c\\` a\\b')).toEqual([text('*not em* [x](y) `c` a\\b')]);
  });
});

describe('streaming', () => {
  it('completes half-finished markers at the end of the message', () => {
    expect(parseMarkdown('Hello **wor', { streaming: true })).toEqual([para(text('Hello '), { t: 'strong', c: [text('wor')] })]);
    expect(parseMarkdown('use `npm ru', { streaming: true })).toEqual([para(text('use '), { t: 'code', v: 'npm ru' })]);
    expect(parseMarkdown('see [the docs](https://exa', { streaming: true })).toEqual([para(text('see the docs'))]);
  });

  it('hides a marker that was just typed', () => {
    expect(parseMarkdown('Hello **', { streaming: true })).toEqual([para(text('Hello '))]);
    expect(parseMarkdown('Hello `', { streaming: true })).toEqual([para(text('Hello '))]);
    expect(parseMarkdown('- item ~', { streaming: true })).toEqual([{ t: 'list', ordered: false, start: 1, items: [{ checked: null, c: [para(text('item '))] }] }]);
  });

  it('only touches the last block, and nothing when not streaming', () => {
    expect(parseMarkdown('**a\n\nb', { streaming: true })).toEqual([para(text('**a')), para(text('b'))]);
    expect(parseMarkdown('Hello **wor')).toEqual([para(text('Hello **wor'))]);
  });
});

describe('robustness', () => {
  it('stays fast on pathological input', () => {
    const t0 = performance.now();
    parseMarkdown('*a **b [c `d _e ~~f '.repeat(3000) + '\n' + '- '.repeat(2000) + '\n' + '[' .repeat(5000), { streaming: true });
    highlight('js', '"a\\'.repeat(5000) + '/*'.repeat(5000));
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('highlight', () => {
  it('json keys, strings, numbers and keywords', () => {
    expect(highlight('json', '{"a": "b", "n": -1.5e3, "t": true}')).toEqual([
      ['', '{'],
      ['key', '"a"'],
      ['', ': '],
      ['str', '"b"'],
      ['', ', '],
      ['key', '"n"'],
      ['', ': -'],
      ['num', '1.5e3'],
      ['', ', '],
      ['key', '"t"'],
      ['', ': '],
      ['kw', 'true'],
      ['', '}'],
    ]);
  });

  it('js, css, html and bash', () => {
    expect(highlight('ts', 'const x = 1; // hi')).toEqual([['kw', 'const'], ['', ' x = '], ['num', '1'], ['', '; '], ['com', '// hi']]);
    expect(highlight('css', 'a.b { color: #fff; }')).toEqual([['tag', 'a.b'], ['', ' { '], ['key', 'color'], ['', ': '], ['num', '#fff'], ['', '; }']]);
    expect(highlight('html', '<a href="x">t</a>')).toEqual([['tag', '<a'], ['', ' '], ['attr', 'href'], ['', '='], ['str', '"x"'], ['tag', '>'], ['', 't'], ['tag', '</a>']]);
    expect(highlight('bash', 'if [ -f "$F" ]; then echo $HOME # c\nfi')).toEqual([
      ['kw', 'if'],
      ['', ' [ '],
      ['attr', '-f'],
      ['', ' '],
      ['str', '"$F"'],
      ['', ' ]; '],
      ['kw', 'then'],
      ['', ' '],
      ['kw', 'echo'],
      ['', ' '],
      ['key', '$HOME'],
      ['', ' '],
      ['com', '# c'],
      ['', '\n'],
      ['kw', 'fi'],
    ]);
    expect(highlight('cobol', 'MOVE 1 TO X')).toEqual([['', 'MOVE 1 TO X']]);
  });
});
