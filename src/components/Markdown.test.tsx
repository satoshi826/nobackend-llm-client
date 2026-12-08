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
  act(() => render(<Markdown text={text} streaming />, box));
  return box.innerHTML;
}

const ANSWERS = [
  'Here is the file:\n\n```ts\nconst a = 1 < 2 && "x";\n\n\tindented();\n  // <b>not bold</b> &amp;\n```\n\nThat is all.',
  'Text right before:\n```js\nlet x = 1;\n```` \nafter the fence, closed by a longer one',
  '~~~\na\n```\nstill code\n~~~\n\n- a list\n\n```\nlast, never closed\n',
  '  ```py\nindented fence\n    more\n',
  '```js\nwindows\r\nline ends\r\n```'
];

describe('Markdown while streaming', () => {
  it('shows at every step what the text drawn whole shows', async () => {
    await settled();
    for (const answer of ANSWERS) {
      const box = document.createElement('div');
      for (let n = 1; n <= answer.length; n += 1 + (n % 4)) {
        const text = answer.slice(0, n);
        act(() => render(<Markdown text={text} streaming />, box));
        expect(box.innerHTML, JSON.stringify(text)).toBe(whole(text));
      }
    }
  });
  it('adds to the code of a block being written, without drawing the block again', async () => {
    await settled();
    const box = document.createElement('div');
    const show = (text: string) => act(() => render(<Markdown text={text} streaming />, box));
    show('Intro.\n\n```ts\nconst a = 1;\n');
    const code = box.querySelector('code')!;
    show('Intro.\n\n```ts\nconst a = 1;\nconst b = 2;');
    expect(box.querySelector('code')).toBe(code);
    expect(code.textContent).toBe('const a = 1;\nconst b = 2;');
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
