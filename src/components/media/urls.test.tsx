// @vitest-environment jsdom
// The URLs of stored pictures: kept while shown, and asked for again while there is nothing to show
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { filesVersion } from '../../state/stored';
import { releaseMediaUrls, useBlobUrl, useImageUrl } from './urls';

/** The files there now, by id (loadMedia reads them) */
const files = new Map<string, Blob>();
vi.mock('../../state/media', () => ({ loadMedia: async (id: string) => files.get(id) ?? null }));

const made: string[] = [];
const freed: string[] = [];

beforeEach(() => {
  files.clear();
  made.length = 0;
  freed.length = 0;
  Object.assign(URL, {
    createObjectURL: () => (made.push(`blob:${made.length + 1}`), made.at(-1)),
    revokeObjectURL: (u: string) => void freed.push(u)
  });
});
const boxes: HTMLElement[] = [];
afterEach(() => boxes.splice(0).forEach((b) => render(null, b)));

const Picture = ({ id }: { id: string }) => <p>{String(useImageUrl(id))}</p>;
const Video = ({ id }: { id: string }) => <p>{String(useBlobUrl(id))}</p>;

/** Shows a component; what it says, and its end */
function show(of: preact.JSX.Element) {
  const box = document.createElement('div');
  boxes.push(box);
  render(of, box);
  return { says: (text: string) => vi.waitFor(() => expect(box.textContent).toBe(text)), end: () => render(null, box) };
}

describe('the URLs of stored media', () => {
  for (const [what, of] of [['picture', (id: string) => <Picture id={id} />], ['video', (id: string) => <Video id={id} />]] as const) {
    it(`shows a ${what} back from the trash, where it could not be shown and wherever it is opened next`, async () => {
      const id = `back-${what}`;
      const chat = show(of(id));
      await chat.says('null');
      files.set(id, new Blob(['x']));
      filesVersion.value++;
      await chat.says('blob:1');
      const viewer = show(of(id));
      await viewer.says(what === 'picture' ? 'blob:1' : 'blob:2');
    });
  }

  it('does not remember that a picture was not there', async () => {
    const chat = show(<Picture id="gone" />);
    await chat.says('null');
    chat.end();
    files.set('gone', new Blob(['x']));
    await show(<Picture id="gone" />).says('blob:1');
  });

  it('keeps the URL of a deleted picture until nothing shows it, and makes another for what shows it next', async () => {
    files.set('shown', new Blob(['x']));
    const [first, second] = [show(<Picture id="shown" />), show(<Picture id="shown" />)];
    await first.says('blob:1');
    await second.says('blob:1');
    releaseMediaUrls(['shown']);
    await show(<Picture id="shown" />).says('blob:2');
    first.end();
    await Promise.resolve();
    expect(freed).toEqual([]);
    second.end();
    await vi.waitFor(() => expect(freed).toEqual(['blob:1']));
  });
});
