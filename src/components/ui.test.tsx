// @vitest-environment jsdom
// What opens in place of its button takes the focus, and gives it back to the button as it closes; the tab already
// selected chooses nothing; links to the web are links only for http(s)
import { describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { Segmented, SideTabs, useInPlace, WebLink } from './ui';

function Editable() {
  const edit = useInPlace<HTMLButtonElement>();
  return edit.open ? (
    <div ref={edit.area} tabIndex={-1}>
      <p>Name</p>
      <input aria-label="name" />
      <button type="button" onClick={() => edit.close(true)}>
        Cancel
      </button>
    </div>
  ) : (
    <button ref={edit.control} type="button" onClick={edit.show}>
      Edit
    </button>
  );
}

describe('a form in place of its button', () => {
  it('takes the focus on its first field as it opens, and gives it back to the button as it closes', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    Element.prototype.scrollIntoView = () => {};
    await act(() => render(<Editable />, box));
    await act(() => box.querySelector('button')!.click());
    expect(document.activeElement?.getAttribute('aria-label')).toBe('name');
    await act(() => box.querySelector('button')!.click());
    expect(document.activeElement?.textContent).toBe('Edit');
    render(null, box);
    box.remove();
  });
});

describe('tabs', () => {
  it.each([Segmented, SideTabs])('choose another tab only: the selected one pressed does nothing (%o)', (Tabs) => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const box = document.createElement('div');
    const chosen: string[] = [];
    const items = [{ id: 'chats', label: 'Chats' }, { id: 'files', label: 'Files' }];
    render(<Tabs label="List" items={items} tabs={items} value="files" onChange={(id: string) => chosen.push(id)} />, box);
    const [chats, files] = box.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    files?.click();
    expect(chosen).toEqual([]);
    chats?.click();
    expect(chosen).toEqual(['chats']);
    render(null, box);
    vi.unstubAllGlobals();
  });
});

describe('a link to the web', () => {
  it('links only an http(s) address, in a new tab without a referrer, and shows any other as text', () => {
    const box = document.createElement('div');
    render(
      <>
        <WebLink href="https://news.example/story" tip="Snippet">Story</WebLink>
        <WebLink href="javascript:alert(1)">Script</WebLink>
        <WebLink href={'java\tscript:alert(1)'}>Tabbed</WebLink>
        <WebLink href="data:text/html,<p>x</p>">Data</WebLink>
        <WebLink href="/relative">Relative</WebLink>
      </>,
      box
    );
    const links = [...box.querySelectorAll('a')];
    expect(links.map((a) => [a.textContent, a.getAttribute('href'), a.target, a.rel, a.dataset.tip])).toEqual([['Story', 'https://news.example/story', '_blank', 'noopener noreferrer nofollow', 'Snippet']]);
    expect([...box.querySelectorAll('span')].map((s) => s.textContent)).toEqual(['Script', 'Tabbed', 'Data', 'Relative']);
  });
});
