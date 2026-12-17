// Every write keeps a version: a file keeps its latest few (three unless the user chose otherwise), each content once by
// its key; lowering the number lets the older ones go, a file purged takes its own with it. With a passphrase the
// contents and what a version says are encrypted, and its key tells nothing of the content.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from './schema';
import { resetCatalog } from './catalog';
import { setDataKey } from './sealed';
import { generateDataKey } from '../crypto/data';
import { changeFiles, createBytes, createFile, deleteFiles, filesTable, getFile, keepVersions, newFile, readVersion, setContent, setText, trimVersions, VERSIONS_KEPT } from './files';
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
afterEach(() => setDataKey(null));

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

  it('with a passphrase, are encrypted and keyed by a hash no one without the data key can check', async () => {
    setDataKey(await generateDataKey());
    await note('secret text');
    await setText('n', 'more', 'model');
    const [row] = await db().versionData.toArray();
    expect(JSON.stringify(row)).not.toContain('secret');
    expect(row!.id).not.toBe(await contentKey('secret text'));
    const version = await db().versions.where('fileId').equals('n').first();
    expect(Object.keys(version!).sort()).toEqual(['at', 'enc', 'fileId', 'id', 'key']);
    expect(await readVersion('n', await previousAt('n'))).toBe('secret text');
  });

  it('keep their keys when the passphrase is set or removed, so a content is still stored once', async () => {
    keepVersions(10);
    await note('same');
    await setText('n', 'other', 'model');
    const key = await generateDataKey();
    setDataKey(key);
    await filesTable.reseal?.(null, key);
    resetCatalog();
    await setText('n', 'same', 'model');
    await setText('n', 'third', 'model');
    expect(await db().versionData.count()).toBe(2);
    setDataKey(null);
    await filesTable.reseal?.(key, null);
    resetCatalog();
    expect(await readVersion('n', await previousAt('n'))).toBe('same');
    expect(JSON.stringify(await db().versionData.toArray())).toContain('other');
  });
});
