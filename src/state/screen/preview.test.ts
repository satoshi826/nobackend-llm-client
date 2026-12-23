import { beforeEach, describe, expect, it } from 'vitest';
import { filesDeleted } from '../media';
import { closePreview, openPreview, preview, previewAddress, stepPreview } from './preview';

const files = (...ids: string[]) => ids.map((fileId) => ({ fileId }));
const shown = () => {
  const p = preview.value;
  const item = p?.items[p.index];
  return item && 'fileId' in item ? item.fileId : null;
};

describe('the preview', () => {
  beforeEach(() => closePreview());

  it('gives what it shows an address, which follows it as it steps', () => {
    openPreview(files('a', 'b', 'c'), 1);
    expect(previewAddress.value).toBe('#/f/b');
    stepPreview(1);
    stepPreview(1);
    expect(shown()).toBe('a');
    expect(previewAddress.value).toBe('#/f/a');
    closePreview();
    expect(preview.value).toBeNull();
    expect(previewAddress.value).toBeNull();
  });

  it('gives an image a message holds no address', () => {
    openPreview([{ src: 'data:image/png;base64,AA', name: 'shot' }]);
    expect(previewAddress.value).toBeNull();
  });

  it('shows the next item when the one shown is deleted, the one before at the end, and closes when none is left', () => {
    openPreview(files('a', 'b', 'c'), 1);
    filesDeleted(['b']);
    expect(shown()).toBe('c');
    expect(previewAddress.value).toBe('#/f/c');
    filesDeleted(['c']);
    expect(shown()).toBe('a');
    filesDeleted(['x']);
    expect(shown()).toBe('a');
    filesDeleted(['a']);
    expect(preview.value).toBeNull();
  });
});
