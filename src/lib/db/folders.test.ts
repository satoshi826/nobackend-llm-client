// The Files tab's folders are nodes of their own: an empty one stays after the data is opened again, renaming or
// moving one writes its one node and a conversation working in it keeps it (it names the folder by id), and their
// names and kinds are encrypted with a passphrase.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, type Conversation } from './schema';
import { setDataKey } from './sealed';
import { generateDataKey } from '../crypto/data';
import { folderAt, folderPath, resetCatalog, withTakenPaths } from './catalog';
import { createFile, getFile, listFiles, listFolders, makeFolder, newFile, removeFolders } from './files';
import { moveFolder } from './paths';

const conv = (id: string, extra: Partial<Conversation> = {}): Conversation => ({ id, title: id, createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [], ...extra });
const text = (id: string, path: string, body: string) => createFile(newFile({ id, path, origin: { kind: 'made' }, text: body, by: 'model' }), body);

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
});
afterEach(() => setDataKey(null));

describe('folders', () => {
  it('stay when empty, and go with removeFolders only while no file is in them', async () => {
    await makeFolder('plans/2027/');
    await text('n', 'notes/a.md', 'a');
    resetCatalog();
    expect((await listFolders()).map((f) => f.path).sort()).toEqual(['notes/', 'plans/', 'plans/2027/']);
    await removeFolders(['plans/', 'notes/']);
    expect((await listFolders()).map((f) => f.path)).toEqual(['notes/']);
  });

  it('are renamed and moved as one node: the files inside follow, and a conversation working there keeps it', async () => {
    const key = await generateDataKey();
    setDataKey(key);
    await text('a', 'trip/days/one.md', 'day one');
    await text('b', 'trip/plan.md', 'plan');
    const trip = folderAt('trip/')!.id;
    const c = conv('c', { workDirId: trip });
    const written: string[] = [];
    const hook = (_changes: unknown, id: string) => void written.push(id);
    db().nodes.hook('updating', hook);
    try {
      expect(await withTakenPaths(() => moveFolder('trip/', 'archive/Trip 2026/'))).toBe(true);
    } finally {
      db().nodes.hook('updating').unsubscribe(hook);
    }
    expect(written).toEqual([trip]);
    expect((await getFile('a'))!.path).toBe('archive/Trip 2026/days/one.md');
    expect(folderPath(c.workDirId)).toBe('archive/Trip 2026/');
    // Taken: refused; a change of case alone is a rename
    await text('x', 'other/x.md', 'x');
    expect(await withTakenPaths(() => moveFolder('other/', 'archive/trip 2026/'))).toBe(false);
    expect(await withTakenPaths(() => moveFolder('archive/', 'ARCHIVE/'))).toBe(true);
    // Read again from the store, encrypted: the same tree, and nothing of it in the clear
    resetCatalog();
    expect((await listFiles()).map((f) => f.path).sort()).toEqual(['ARCHIVE/Trip 2026/days/one.md', 'ARCHIVE/Trip 2026/plan.md', 'other/x.md']);
    const raw = JSON.stringify(await db().nodes.toArray());
    for (const plain of ['Trip', 'days', 'dir', 'parent', 'one.md']) expect(raw).not.toContain(plain);
  });
});
