// Every write keeps a version: a file keeps its latest few (three unless the user chose otherwise) and
// the latest that is the user's own, each content once by its key; lowering the number lets the older ones go, a file purged
// takes its own with it.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from './schema';
import { resetCatalog } from './catalog';
import { changeFiles, createBytes, createFile, deleteFiles, getFile, keepVersions, listVersions, newFile, readVersion, setContent, setText, trimVersions, VERSIONS_KEPT } from './files';
import { purgeTrash } from './trash';
import { contentKey } from '../vfs/version-rules';

const note = (text = 'one') => createFile(newFile({ id: 'n', path: 'notes.md', origin: { kind: 'made' }, text, by: 'model' }), text);
/** The texts of a file's kept versions, oldest first */
const texts = async (id: string) => {
  const rows = (await db().versions.where('fileId').equals(id).toArray()).sort((a, b) => a.at - b.at);
  return Promise.all(rows.map(async (v) => readVersion(id, v.at)));
};
const previousAt = async (id: string) => (await getFile(id))!.previous!.at;

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
  keepVersions(VERSIONS_KEPT);
});

describe('versions of a file', () => {
  it('keeps the latest three, the one before the current among them, and lets older ones go', async () => {
    const one = await note();
    for (const text of ['two', 'three', 'four']) await setText('n', text, 'user');
    expect(await texts('n')).toEqual(['two', 'three', 'four']);
    expect(await readVersion('n', await previousAt('n'))).toBe('three');
    expect(await readVersion('n', one.current.at)).toBeUndefined();
  });

  it('keeps as many as the user chose; fewer lets the older ones go at once, never the one before', async () => {
    keepVersions(5);
    await note();
    for (const text of ['two', 'three', 'four']) await setText('n', text, 'user');
    expect(await texts('n')).toEqual(['one', 'two', 'three', 'four']);
    keepVersions(1);
    await trimVersions();
    expect(await texts('n')).toEqual(['three', 'four']);
    expect(await db().versionData.count()).toBe(1);
  });

  it('keeps the latest version that is the user\'s own, beyond the number kept, however often a model writes after it', async () => {
    await note();
    await setText('n', 'mine', 'user');
    for (const text of ['a', 'b', 'c', 'd']) await setText('n', text, 'model');
    expect(await texts('n')).toEqual(['mine', 'b', 'c', 'd']);
    // Through a command line as through the text's own way
    await changeFiles([{ op: 'write', id: 'n', data: 'e', mime: 'text/markdown' }], { by: 'model', expect: new Map(), temporary: false });
    expect(await texts('n')).toEqual(['mine', 'c', 'd', 'e']);
    // Fewer kept: still one more than the number
    keepVersions(2);
    await trimVersions();
    expect(await texts('n')).toEqual(['mine', 'd', 'e']);
    // Saved anew by the user, that one is kept in its place
    await setText('n', 'mine again', 'user');
    for (const text of ['f', 'g', 'h']) await setText('n', text, 'model');
    expect(await texts('n')).toEqual(['mine again', 'g', 'h']);
  });

  it('keeps a file the user brought in, bytes and in a temporary chat too', async () => {
    const bytes = (n: number) => new Blob([new Uint8Array([n])]);
    for (const [id, temporary] of [['g', false], ['h', true]] as const) {
      const brought = await createBytes({ id, path: `${id}.glb`, mime: 'model/gltf-binary', origin: { kind: 'upload' }, by: 'upload' }, bytes(1), temporary);
      for (const n of [2, 3, 4, 5]) await setContent(id, bytes(n), 'model/gltf-binary', 'model');
      expect(await listVersions(id)).toHaveLength(4);
      const kept = await readVersion(id, brought.current.at);
      expect(kept instanceof Blob && [...new Uint8Array(await kept.arrayBuffer())]).toEqual([1]);
    }
  });

  it('stores a content once, whichever files and versions name it', async () => {
    await note('same');
    await setText('n', 'other', 'model');
    await setText('n', 'same', 'model');
    await createFile(newFile({ id: 'm', path: 'copy.md', origin: { kind: 'made' }, text: 'same', by: 'model' }), 'same');
    await setText('m', 'y', 'model');
    // 'same', named by three versions of two files, once, and 'other'; current contents are where files keep them
    expect(await db().versionData.count()).toBe(2);
    const key = (await db().versions.get(`m:${await previousAt('m')}`))!.key;
    expect(await db().versions.where('key').equals(key).count()).toBe(3);
  });

  it('amends the current version when a change keeps no previous stamp', async () => {
    await note();
    const two = await setText('n', 'two', 'model');
    const amended = await setText('n', 'two, more', 'model', true);
    expect(amended.previous).toEqual(two.previous);
    expect(await readVersion('n', two.current.at)).toBeUndefined();
    expect(await texts('n')).toEqual(['one', 'two, more']);
    // Bytes saved as they are edited amend in the same way
    const model = await createBytes({ id: 'g', path: 'a.glb', mime: 'model/gltf-binary', origin: { kind: 'made' }, by: 'model' }, new Blob([new Uint8Array([1])]));
    const edited = await setContent('g', new Blob([new Uint8Array([2])]), 'model/gltf-binary', 'user');
    const again = await setContent('g', new Blob([new Uint8Array([3])]), 'model/gltf-binary', 'user', true);
    expect(again.previous).toEqual(model.current);
    expect(await readVersion('g', edited.current.at)).toBeUndefined();
    expect(await readVersion('g', model.current.at)).toBeInstanceOf(Blob);
  });

  it('keeps versions across a change of type and through a command line', async () => {
    const pic = await createBytes({ id: 'p', path: 'a.png', mime: 'image/png', origin: { kind: 'made' }, by: 'model' }, new Blob([new Uint8Array([1])], { type: 'image/png' }));
    await setContent('p', 'now a text', 'text/plain', 'model');
    const before = await readVersion('p', pic.current.at);
    expect(before instanceof Blob && before.type).toBe('image/png');
    await changeFiles([{ op: 'write', id: 'p', data: 'again', mime: 'text/plain' }], { by: 'model', expect: new Map(), temporary: false });
    expect(await readVersion('p', pic.current.at)).toBeInstanceOf(Blob);
  });

  it('go with their file when it is purged from the trash, not before', async () => {
    await note();
    await setText('n', 'two', 'model');
    await deleteFiles(['n']);
    expect(await db().versions.count()).toBe(2);
    await purgeTrash(['n']);
    expect(await db().versions.count()).toBe(0);
    expect(await db().versionData.count()).toBe(0);
  });

  it('are keyed by their content, so a content is stored once', async () => {
    keepVersions(10);
    await note('same');
    await setText('n', 'other', 'model');
    await setText('n', 'same', 'model');
    await setText('n', 'third', 'model');
    expect(await db().versionData.count()).toBe(2);
    expect((await db().versionData.toArray()).map((r) => r.id).sort()).toEqual([await contentKey('other'), await contentKey('same')].sort());
    expect(await readVersion('n', await previousAt('n'))).toBe('same');
  });
});
