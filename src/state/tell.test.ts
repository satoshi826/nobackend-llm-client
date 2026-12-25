import { beforeEach, expect, it, vi } from 'vitest';
import { fakeStorage } from '../test-fakes';

vi.stubGlobal('sessionStorage', fakeStorage());
/** The module as after a reload */
async function start() {
  vi.resetModules();
  return import('./tell');
}
beforeEach(() => sessionStorage.clear());

it('says after a reload what was said before it, until it is closed', async () => {
  const before = await start();
  before.tellLeftInFolder('notes', ['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4', 'e.mp4', 'f.mp4', 'g.mp4']);
  const after = await start();
  expect(after.told.value?.message).toMatch(/「notes」[^]*\n\na\.mp4\nb\.mp4\nc\.mp4\nd\.mp4\ne\.mp4\nほか 2 件$/);
  after.closeTold();
  expect((await start()).told.value).toBeNull();
});

it('says nothing where every file came along', async () => {
  const { told, tellLeftInFolder, tellLeftOut } = await start();
  tellLeftInFolder('notes', []);
  tellLeftOut([]);
  expect(told.value).toBeNull();
});
