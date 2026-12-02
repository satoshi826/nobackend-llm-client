// The Files tab's folders are nodes of their own: an empty one stays after the data is opened again, renaming or
// moving one writes its one node and a conversation working in it keeps it (it names the folder by id), and their
// names and kinds are encrypted with a passphrase. Data stored before files were nodes becomes nodes as it loads
// (development only, goes before the first release).
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, type Conversation, type FileRecord } from './schema';
import { seal, setDataKey } from './sealed';
import { generateDataKey } from '../crypto/data';
import { folderAt, folderPath, resetCatalog, withTakenPaths } from './catalog';
import { createFile, getFile, listFiles, listFolders, makeFolder, newFile, readText, removeFolders } from './files';
import { convertWorkDirs, moveFolder } from './paths';
import { writeContents } from './contents';

const conv = (id: string, extra: object = {}) =>
  ({ id, title: id, createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', systemPrompt: '', webSearch: 'off', pinned: 0, tags: [], ...extra }) as Conversation;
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

describe('data stored before files were nodes (development only)', () => {
  it('becomes nodes as it loads: one folder per path, names every disk takes, and a stop halfway goes on', async () => {
    const key = await generateDataKey();
    setDataKey(key);
    const rec = (id: string, path: string): FileRecord => ({ id, path, mime: 'text/markdown', origin: { kind: 'made' }, createdAt: 1, updatedAt: 2, bytes: 1, preview: id, current: { at: 2, by: 'model' } });
    const records = [rec('a', 'Trip/a.md'), rec('b', 'trip/days/b.md'), rec('c', 'notes:old/c?.md')];
    for (const r of records) {
      const sealed = await seal('files', r, key);
      await writeContents(r.id, { current: r.id }, key, () => db().files.put(sealed));
    }
    // A stop after the first folder was written: the next load goes on from there
    await db().nodes.put(await seal('nodes', { id: 'made-before', parent: null, name: 'Trip', kind: 'dir', createdAt: 1, updatedAt: 1, attrs: {} }, key));
    expect((await listFiles()).map((f) => [f.id, f.path]).sort()).toEqual([
      ['a', 'Trip/a.md'],
      ['b', 'Trip/days/b.md'],
      ['c', 'notes_old/c_.md']
    ]);
    expect(folderAt('trip/')!.id).toBe('made-before');
    expect(await db().files.count()).toBe(0);
    expect(await readText('b')).toBe('b');
    // Conversations name their working folder by its id from then on
    const old = { ...conv('w'), workDir: 'trip/days/' } as Conversation;
    await db().conversations.put(await seal('conversations', old, key));
    const [changed] = await convertWorkDirs([old]);
    expect(folderPath(changed.workDirId)).toBe('Trip/days/');
    expect('workDir' in changed).toBe(false);
  });
});
