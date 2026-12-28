import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { fake, fakeStorage } from '../test-fakes';

// A browser that lets the user pick a folder
vi.stubGlobal('showDirectoryPicker', () => undefined);
vi.stubGlobal('addEventListener', () => undefined);
vi.stubGlobal('localStorage', fakeStorage());

it('keeps what a backup is writing for the next one until it is written, also when something else changes meanwhile', async () => {
  const { tableWritten } = await import('../lib/db/changes');
  const { readStored } = await import('../lib/db/mirror');
  const copy = await import('../lib/db/folder-copy');
  const { backUpCopy, watchFolderCopy } = await import('./folder-copy');
  watchFolderCopy();
  const kept = () => readStored('copyPending');
  tableWritten('conversations', [{ id: 'c1' }]);

  let during: unknown;
  const write = vi.spyOn(copy, 'writeCopy').mockImplementation(async () => {
    tableWritten('conversations', [{ id: 'c2' }]);
    during = kept();
    return { at: 1 };
  });
  await backUpCopy(fake<FileSystemDirectoryHandle>({}), false);
  expect(write.mock.calls[0]?.[1]).toEqual(['conversations/c1']);
  expect(during).toEqual(['conversations/c1', 'conversations/c2']);
  expect(kept()).toEqual(['conversations/c2']);

  // One that fails leaves all of it
  write.mockRejectedValueOnce(new Error('The folder is gone'));
  await expect(backUpCopy(fake<FileSystemDirectoryHandle>({}), false)).rejects.toThrow();
  tableWritten('conversations', [{ id: 'c1' }]);
  expect(kept()).toEqual(['conversations/c2', 'conversations/c1']);
});

it('writes the copy whole after a table was emptied, also when the page was closed before', async () => {
  const { tableWritten } = await import('../lib/db/changes');
  const first = await import('./folder-copy');
  first.watchFolderCopy();
  tableWritten('usage', null);
  vi.resetModules();
  const copy = await import('../lib/db/folder-copy');
  const { backUpCopy } = await import('./folder-copy');
  const write = vi.spyOn(copy, 'writeCopy').mockResolvedValue({ at: 1 });
  await backUpCopy(fake<FileSystemDirectoryHandle>({}), false);
  expect(write.mock.calls[0]?.[1]).toBe('all');
  // Once
  await backUpCopy(fake<FileSystemDirectoryHandle>({}), false);
  expect(write.mock.calls[1]?.[1]).toEqual([]);
});

it("deletes the folder's copy with all data, and names the folder where it cannot", async () => {
  const { folderChoice } = await import('../lib/db/files');
  const copy = await import('../lib/db/folder-copy');
  const { forgetFolderCopy } = await import('./folder-copy');
  if (!folderChoice) throw new Error('No folder can be picked');
  expect(await forgetFolderCopy()).toBeNull();
  vi.spyOn(folderChoice, 'picked').mockReturnValue(fake<FileSystemDirectoryHandle>({ name: 'notes' }));
  const access = vi.spyOn(folderChoice, 'access').mockReturnValue('allowed');
  const remove = vi.spyOn(copy, 'removeCopy').mockResolvedValue(undefined);
  expect(await forgetFolderCopy()).toBeNull();
  remove.mockRejectedValueOnce(new Error('The folder is gone'));
  expect(await forgetFolderCopy()).toEqual({ folder: 'notes', name: '.nobackend-llm-client' });
  access.mockReturnValue('needed');
  expect(await forgetFolderCopy()).toEqual({ folder: 'notes', name: '.nobackend-llm-client' });
});

it.each(['writeCopy', 'removeCopy'] as const)('deletes the rest, and names the folder, where its disk does not answer (%s)', async (stuck) => {
  vi.resetModules();
  const { folderChoice } = await import('../lib/db/files');
  const { tableWritten } = await import('../lib/db/changes');
  const { tabState } = await import('./tab');
  const { loadLaterData } = await import('./lifecycle');
  const copy = await import('../lib/db/folder-copy');
  const { forgetFolderCopy, watchFolderCopy } = await import('./folder-copy');
  if (!folderChoice) throw new Error('No folder can be picked');
  vi.spyOn(folderChoice, 'picked').mockReturnValue(fake<FileSystemDirectoryHandle>({ name: 'notes' }));
  vi.spyOn(folderChoice, 'access').mockReturnValue('allowed');
  vi.spyOn(copy, 'readCopyInfo').mockResolvedValue({ writer: 'this', at: 1 });
  vi.spyOn(copy, 'ownsCopy').mockResolvedValue(true);
  vi.spyOn(copy, 'writeCopy').mockResolvedValue({ at: 1 });
  vi.spyOn(copy, 'removeCopy').mockResolvedValue(undefined);
  tabState.value = 'active';
  await loadLaterData();
  // From here on its disk does not answer
  vi.spyOn(copy, stuck).mockReturnValue(new Promise<never>(() => {}));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    watchFolderCopy();
    tableWritten('conversations', [{ id: 'c1' }]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(copy.writeCopy).toHaveBeenLastCalledWith(expect.anything(), ['conversations/c1']);
    const left = vi.fn();
    void forgetFolderCopy().then(left);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(left).toHaveBeenCalledWith({ folder: 'notes', name: '.nobackend-llm-client' });
  } finally {
    vi.useRealTimers();
  }
});
