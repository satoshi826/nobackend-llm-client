import { beforeEach, describe, expect, it, vi } from 'vitest';
import { closePreview, openPreview, preview } from '../../state/screen/preview';
import { pane } from '../../state/screen/ui';
import { askBeforeUnload, hasUnsaved, holdUnsaved, leavePreview, mayLeave, openBeside, stepFromPreview } from './unsaved';

const page = vi.hoisted(() => {
  const target = new EventTarget();
  vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
  return target;
});

const answer = vi.hoisted(() => ({ ok: false, asked: 0 }));
vi.mock('../ConfirmDialog', () => ({
  askConfirm: () => {
    answer.asked++;
    return Promise.resolve(answer.ok);
  }
}));

const files = (...ids: string[]) => ids.map((fileId) => ({ fileId }));
const shown = () => {
  const p = preview.value;
  const item = p?.items[p.index];
  return item && 'fileId' in item ? item.fileId : null;
};

describe('changes not saved in the preview', () => {
  beforeEach(() => {
    closePreview();
    answer.asked = 0;
  });

  it('closes and steps without asking when nothing is held', async () => {
    openPreview(files('a', 'b'));
    await stepFromPreview(1);
    expect(shown()).toBe('b');
    expect(await leavePreview()).toBe(true);
    expect(preview.value).toBeNull();
    expect(answer.asked).toBe(0);
  });

  it('asks before closing or stepping while changes are held, and stays when the user keeps them', async () => {
    openPreview(files('a', 'b'));
    let changed = true;
    const release = holdUnsaved('preview', { has: () => changed });
    expect(hasUnsaved('preview')).toBe(true);
    answer.ok = false;
    await stepFromPreview(1);
    expect(shown()).toBe('a');
    expect(await leavePreview()).toBe(false);
    expect(preview.value).not.toBeNull();
    expect(answer.asked).toBe(2);
    // Dropped: it goes
    answer.ok = true;
    await stepFromPreview(-1);
    expect(shown()).toBe('b');
    // Once saved, nothing is asked
    changed = false;
    expect(await leavePreview()).toBe(true);
    expect(answer.asked).toBe(3);
    release();
  });

  it('lets go only of what the same item held', () => {
    const first = holdUnsaved('preview', { has: () => true });
    const second = holdUnsaved('preview', { has: () => true });
    // The item stepped from may let go after the next one holds: the next one's stays
    first();
    expect(hasUnsaved('preview')).toBe(true);
    second();
    expect(hasUnsaved('preview')).toBe(false);
  });

  it("asks about the pane's changes when it closes or shows another file, not as the preview over it closes", async () => {
    pane.value = { fileId: 'scene' };
    let changed = true;
    const drop = vi.fn(() => (changed = false));
    const release = holdUnsaved('pane', { has: () => changed, drop });
    openPreview(files('a'));
    expect(await leavePreview()).toBe(true);
    expect(answer.asked).toBe(0);
    await openBeside('scene');
    expect(answer.asked).toBe(0);
    answer.ok = false;
    await openBeside('other');
    expect(pane.value).toEqual({ fileId: 'scene' });
    expect(drop).not.toHaveBeenCalled();
    answer.ok = true;
    await openBeside('other');
    expect(pane.value).toMatchObject({ fileId: 'other' });
    expect(drop).toHaveBeenCalledOnce();
    expect(await mayLeave('pane')).toBe(true);
    expect(answer.asked).toBe(2);
    release();
  });

  it('has the browser ask before the page goes, also for changes nothing shows', () => {
    const leaves = () => page.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    let changed = false;
    askBeforeUnload(() => changed);
    expect(leaves()).toBe(true);
    changed = true;
    expect(leaves()).toBe(false);
    changed = false;
    const release = holdUnsaved('pane', { has: () => true });
    expect(leaves()).toBe(false);
    release();
    expect(leaves()).toBe(true);
  });
});
