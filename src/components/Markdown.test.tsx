// @vitest-environment jsdom
// An answer being written shows what it would show drawn whole, at every step, also while a code block grows; a file's
// code is highlighted for the language its extension names, and stays as it is for any other
import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { Code, Markdown, markdownSettled } from './Markdown';
import { ensureHighlighter } from '../lib/markdown/render';

const settled = () =>
  new Promise<void>((done) => {
    const stop = markdownSettled.subscribe((v) => v && queueMicrotask(() => (stop(), done())));
  });

/** What a streaming answer shows for `text`, drawn in one go */
function whole(text: string): string {
  const box = document.createElement('div');
  act(() => render(<Markdown text={text} streaming place={{ folder: null }} />, box));
  return box.innerHTML;
}

const ANSWERS = [
  'Here is the file:\n\n```ts\nconst a = 1 < 2 && "x";\n\n\tindented();\n  // <b>not bold</b> &amp;\n```\n\nThat is all.',
  'Text right before:\n```js\nlet x = 1;\n```` \nafter the fence, closed by a longer one',
  '~~~\na\n```\nstill code\n~~~\n\n- a list\n\n```\nlast, never closed\n',
  '  ```py\nindented fence\n    more\n',
  '```js\nwindows\r\nline ends\r\n```',
  'A table:\n\n| a | b |\n| :- | -: |\n| 1 | **2** |\n| `x\\|y` | 3 \\| 4 |\n|5|\n| 6 | 7 | 8 |\n|\n| [link](https://example.com) | <b>no</b> |\nnot a row\n| 9 | 10 |\n\nAfter.',
  'Name | Kind\n--- | ---\n| a | b |\n| c | d |\n\n| x |\n| - |\n| y |\n- a list',
  'Steps:\n\n- **one** `a`\n- two\n  - nested\n  - nested 2\n- [ ] task\n- three\ncontinued lazily\n- four\n\n- loose now\n- five\n\nAfter.',
  '1. first\n2. second\n   more of it\n10. tenth\n    ```\n    code in it\n    ```\n1) other list\n* star\n- - -\n- end',
  'Intro:\n- a\n- b\n# Heading\n- c\n---\n- d\n> quote',
  '- a [x][r]\n- b\n  [r]: https://example.com\n- c'
];

describe('Markdown while streaming', () => {
  it('shows at every step what the text drawn whole shows', async () => {
    await settled();
    for (const answer of ANSWERS) {
      const box = document.createElement('div');
      for (let n = 1; n <= answer.length; n += 1 + (n % 4)) {
        const text = answer.slice(0, n);
        act(() => render(<Markdown text={text} streaming place={{ folder: null }} />, box));
        expect(box.innerHTML, JSON.stringify(text)).toBe(whole(text));
      }
    }
  });
  it('adds to the code of a block being written, without drawing the block again', async () => {
    await settled();
    const box = document.createElement('div');
    const show = (text: string) => act(() => render(<Markdown text={text} streaming place={{ folder: null }} />, box));
    show('Intro.\n\n```ts\nconst a = 1;\n');
    const code = box.querySelector('code')!;
    show('Intro.\n\n```ts\nconst a = 1;\nconst b = 2;');
    expect(box.querySelector('code')).toBe(code);
    expect(code.textContent).toBe('const a = 1;\nconst b = 2;');
  });
  it('adds the rows of a table being written, without drawing the table again', async () => {
    await settled();
    const box = document.createElement('div');
    const show = (text: string) => act(() => render(<Markdown text={text} streaming place={{ folder: null }} />, box));
    let text = 'Intro.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n| 3';
    show(text);
    const table = box.querySelector('table')!;
    const row = table.tBodies[0]!.rows[0];
    for (let i = 0; i < 20; i++) {
      text += ` | ${i} |\n| ${i}`;
      show(text);
      expect(box.innerHTML).toBe(whole(text));
    }
    expect(box.querySelector('table')).toBe(table);
    expect(table.tBodies[0]!.rows[0]).toBe(row);
  });
  it('adds the items of a list being written, without drawing the list again', async () => {
    await settled();
    const box = document.createElement('div');
    const show = (text: string) => act(() => render(<Markdown text={text} streaming place={{ folder: null }} />, box));
    let text = 'Intro:\n\n1. one\n2. tw';
    show(text);
    const list = box.querySelector('ol')!;
    const item = list.children[0];
    for (let i = 0; i < 20; i++) {
      text += `o **${i}**\n    - nested\n${i + 3}. tw`;
      show(text);
      expect(box.innerHTML).toBe(whole(text));
    }
    expect(box.querySelector('ol')).toBe(list);
    expect(list.children[0]).toBe(item);
  });
  it('sets the lines of a long block being written apart as they come, keeping its text', async () => {
    await settled();
    const box = document.createElement('div');
    const show = (text: string) => act(() => render(<Markdown text={text} streaming place={{ folder: null }} />, box));
    const lines = Array.from({ length: 100 }, (_, i) => `${i % 9 ? '' : '\n'}line ${i}`);
    let text = 'Intro.\n\n```ts\n';
    let first: Element | null = null;
    for (const line of lines) {
      text += line + '\n';
      show(text);
      first ??= box.querySelector('code span.block');
      const alone = document.createElement('div');
      alone.innerHTML = whole(text);
      expect(box.querySelector('code')!.textContent).toBe(alone.querySelector('code')!.textContent);
    }
    expect(box.querySelectorAll('code span.block').length).toBeGreaterThan(3);
    expect(box.querySelector('code span.block')).toBe(first);
    show(text + '```\n');
    expect(box.innerHTML).toBe(whole(text + '```\n'));
  });
});

describe('Code', () => {
  const draw = (text: string, lang: string) => {
    const box = document.createElement('div');
    act(() => render(<Code text={text} lang={lang} />, box));
    return box.querySelector('code')!;
  };

  it('highlights the language a file extension names, keeping the text as it is', async () => {
    await settled();
    await ensureHighlighter();
    const text = 'def f(x):\n    return "<b>" + x  # not bold\n';
    const code = draw(text, 'py');
    expect(code.querySelector('.hljs-keyword')?.textContent).toBe('def');
    expect(code.querySelector('b')).toBeNull();
    expect(code.textContent).toBe(text);
  });

  it('shows the text of an extension naming no language as it is', async () => {
    await settled();
    await ensureHighlighter();
    const code = draw('def f(x): <i>plain</i>', 'txt');
    expect(code.children).toHaveLength(0);
    expect(code.textContent).toBe('def f(x): <i>plain</i>');
  });
});
