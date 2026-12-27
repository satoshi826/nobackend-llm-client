import { beforeEach, expect, it, vi } from 'vitest';
import { fakeStorage, matching } from '../test-fakes';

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

it('says in one dialog all that may be left of data that was to be deleted', async () => {
  const { told, tellLeft } = await start();
  tellLeft({ data: false, keys: false, copy: null });
  expect(told.value).toBeNull();
  tellLeft({ data: false, keys: true, copy: null });
  expect(told.value?.title).toBe('API キーを削除できませんでした');
  tellLeft({ data: false, keys: false, copy: { folder: 'notes', name: '.nobackend-llm-client' } });
  expect(told.value).toEqual({ title: '一部のデータを削除できませんでした', message: matching(/^フォルダ「notes」[^]*「\.nobackend-llm-client」/) });
  tellLeft({ data: false, keys: true, copy: { folder: 'notes', name: '.nobackend-llm-client' } });
  expect(told.value?.message).toMatch(/^会話やファイル.*\n\nフォルダ「notes」/);
});
