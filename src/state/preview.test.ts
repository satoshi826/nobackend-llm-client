// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { closePreview, dropFromPreview, openPreview, preview, stepPreview } from './preview';
import { registerRoute, setHash } from './router';

/** The next popstate (history.back() is asynchronous; the router's handler, added first, has run by then) */
const popped = () => new Promise<void>((r) => addEventListener('popstate', () => r(), { once: true }));

const files = (...ids: string[]) => ids.map((fileId) => ({ fileId }));
const shown = () => {
  const p = preview.value;
  return p && 'fileId' in p.items[p.index]! ? (p.items[p.index] as { fileId: string }).fileId : null;
};

let opened: string[] = [];
registerRoute({ pattern: /^#\/files\/(.*)$/, open: (m) => void opened.push(m[1]!) });

describe('the preview', () => {
  beforeEach(async () => {
    if (preview.value) await closePreview();
    setHash('#/files/notes/');
    opened = [];
  });

  it('gives what it shows an address over the screen, replaced as it steps, and closing goes back to the screen', async () => {
    const before = history.length;
    openPreview(files('a', 'b', 'c'), 1);
    expect(location.hash).toBe('#/f/b');
    expect(history.length).toBe(before + 1);
    stepPreview(1);
    stepPreview(1);
    expect(shown()).toBe('a');
    expect(location.hash).toBe('#/f/a');
    expect(history.length).toBe(before + 1);
    await closePreview();
    expect(preview.value).toBeNull();
    expect(location.hash).toBe('#/files/notes/');
    // The screen under it never changed: it is not opened again
    expect(opened).toEqual([]);
  });

  it('closes on Back, leaving the screen as it was', async () => {
    openPreview(files('a'));
    history.back();
    await popped();
    expect(preview.value).toBeNull();
    expect(location.hash).toBe('#/files/notes/');
    expect(opened).toEqual([]);
  });

  it('gives an image a message holds no address', async () => {
    const before = history.length;
    openPreview([{ src: 'data:image/png;base64,AA', name: 'shot' }]);
    expect(location.hash).toBe('#/files/notes/');
    expect(history.length).toBe(before);
    await closePreview();
    expect(location.hash).toBe('#/files/notes/');
  });

  it('shows the next item when the one shown is deleted, the one before at the end, and closes when none is left', async () => {
    openPreview(files('a', 'b', 'c'), 1);
    dropFromPreview(['b']);
    expect(shown()).toBe('c');
    expect(location.hash).toBe('#/f/c');
    dropFromPreview(['c']);
    expect(shown()).toBe('a');
    dropFromPreview(['x']);
    expect(shown()).toBe('a');
    dropFromPreview(['a']);
    await popped();
    expect(preview.value).toBeNull();
    expect(location.hash).toBe('#/files/notes/');
  });
});
