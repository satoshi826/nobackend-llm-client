// @vitest-environment jsdom
// Deleting from the Files tab: what goes leaves the lists at once, and comes back when it cannot be deleted
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFile, getFile, newFile } from '../../lib/db/files';
import * as media from '../../state/media';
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
});
