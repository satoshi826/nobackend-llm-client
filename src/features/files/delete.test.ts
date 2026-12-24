// @vitest-environment jsdom
// Deleting from the Files tab: what goes leaves the lists at once, and comes back when it cannot be deleted
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFile, deleteFiles as deleteStored, getFile, newFile } from '../../lib/db/files';
import * as media from '../../state/media';
import { filesVersion } from '../../state/stored';
import { toast } from '../../state/toast';
import { deleteFiles, fileList, folderList, refreshFiles, removeEntries } from './state';

const ids = () => (fileList.value ?? []).map((f) => f.id).sort();
const folders = () => folderList.value.map((f) => f.path).sort();

afterEach(() => vi.restoreAllMocks());

describe('deleting files', () => {
  it('takes them out of the lists at once; when the deletion fails they come back and a toast says why', async () => {
    await createFile(newFile({ id: 'kept', path: 'kept.md', origin: { kind: 'made' }, text: 'a', by: 'user' }), 'a');
    await createFile(newFile({ id: 'one', path: 'one.md', origin: { kind: 'made' }, text: 'b', by: 'user' }), 'b');
    await createFile(newFile({ id: 'inside', path: 'trip/plan.md', origin: { kind: 'made' }, text: 'c', by: 'user' }), 'c');
    await refreshFiles();
    expect(ids()).toEqual(['inside', 'kept', 'one']);
    expect(folders()).toEqual(['trip/']);

    vi.spyOn(media, 'removeFiles').mockRejectedValue(new Error('The disk is full'));
    const file = deleteFiles(['one']);
    expect(ids()).toEqual(['inside', 'kept']);
    await file;
    expect(ids()).toEqual(['inside', 'kept', 'one']);
    expect(toast.value).toEqual({ text: 'The disk is full', kind: 'error' });

    toast.value = null;
    const folder = removeEntries({ folders: ['trip/'], ids: ['inside'] });
    expect(ids()).toEqual(['kept', 'one']);
    expect(folders()).toEqual([]);
    await folder;
    expect(ids()).toEqual(['inside', 'kept', 'one']);
    expect(folders()).toEqual(['trip/']);
    expect(toast.value).toEqual({ text: 'The disk is full', kind: 'error' });
    expect(await getFile('one')).toMatchObject({ id: 'one' });
  });

  it('takes one out of a list that is being read for the first time', async () => {
    await createFile(newFile({ id: 'gone', path: 'gone.md', origin: { kind: 'made' }, text: 'd', by: 'user' }), 'd');
    fileList.value = null;
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const read = refreshFiles();
      // The list is worked out, and waits to be shown
      while (!vi.getTimerCount()) await new Promise((r) => setImmediate(r));
      const told = filesVersion.value;
      await deleteStored(['gone']);
      while (filesVersion.value === told) await new Promise((r) => setImmediate(r));
      await vi.runAllTimersAsync();
      await read;
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(ids()).not.toContain('gone'));
  });
});
