// @vitest-environment jsdom
// What a thumbnail's place shows of a file with a picture and of one without
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { MediaImage } from './Thumb';

/** The thumbnails there are, by file */
const thumbs = new Map([['seen', new Blob(['x'])]]);
vi.mock('../../state/media', () => ({ onFilesDeleted: () => {}, loadMedia: async (id: string) => thumbs.get(id) ?? null }));

const box = document.createElement('div');
beforeEach(() => {
  Object.assign(URL, { createObjectURL: () => 'blob:1', revokeObjectURL: () => {} });
  // Everything is near the screen
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      seen;
      constructor(seen: (entries: { isIntersecting: boolean }[]) => void) {
        this.seen = seen;
      }
      observe() {
        this.seen([{ isIntersecting: true }]);
      }
      disconnect() {}
    }
  );
});
afterEach(() => render(null, box));

/** How many pictures and icons are shown, and what is said, once there is any */
async function shown(of: preact.JSX.Element) {
  render(of, box);
  await vi.waitFor(() => expect(box.querySelector('img, svg') ?? box.textContent).toBeTruthy());
  return { pictures: box.querySelectorAll('img').length, icons: box.querySelectorAll('svg').length, says: box.textContent };
}

it('shows a play mark over a video with a picture, and only the kind of one without: that is no error', async () => {
  expect(await shown(<MediaImage fileId="seen" alt="" video />)).toEqual({ pictures: 1, icons: 1, says: '' });
  render(null, box);
  expect(await shown(<MediaImage fileId="none" alt="" video />)).toEqual({ pictures: 0, icons: 1, says: '' });
});

it('says that an image cannot be loaded', async () => {
  expect(await shown(<MediaImage fileId="none" alt="" />)).toEqual({ pictures: 0, icons: 0, says: '画像を読み込めません' });
});
