// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { closePreview, openPreview, preview } from '../../state/preview';
import { setHash } from '../../state/router';
import { hasUnsaved, holdUnsaved, leavePreview, stepFromPreview } from './unsaved';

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
  return p ? (p.items[p.index] as { fileId: string }).fileId : null;
};

describe('changes not saved in the preview', () => {
  beforeEach(async () => {
    if (preview.value) await closePreview();
    setHash('#/files/');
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
    const release = holdUnsaved(() => changed);
    expect(hasUnsaved()).toBe(true);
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
    const first = holdUnsaved(() => true);
    const second = holdUnsaved(() => true);
    // The item stepped from may let go after the next one holds: the next one's stays
    first();
    expect(hasUnsaved()).toBe(true);
    second();
    expect(hasUnsaved()).toBe(false);
  });
});
