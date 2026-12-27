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
