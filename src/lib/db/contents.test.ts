import 'fake-indexeddb/auto';
import { afterEach, assert, describe, expect, it } from 'vitest';
import { generateDataKey } from '../crypto/data';
import { CHUNK_BYTES, TAG_BYTES } from '../crypto/chunks';
import { setDataKey } from './sealed';
import { db } from './schema';
import { readContent, resealContents, writeContents } from './contents';

/** n bytes, every byte value among them */
const bytes = (n: number) => new Uint8Array(n).map((_, i) => (i * 7) & 0xff);
const stored = async (id: string) => {
  const row = await db().fileData.get(`${id}:current`);
  return row && 'data' in row ? row.data : undefined;
};
/** The sizes of a content's stored chunks; null when it is not stored in chunks */
const chunkSizes = async (id: string) => {
  const data = await stored(id);
  return data && !(data instanceof Blob) ? data.chunks.map((c) => c.size) : null;
};
const blobOf = async (id: string, mime = '') => {
  const content = await readContent(id, 'current', mime);
  assert(content instanceof Blob);
  return content;
};
const read = async (id: string, mime = '') => new Uint8Array(await (await blobOf(id, mime)).arrayBuffer());
const nothing = async () => {};

afterEach(async () => {
  setDataKey(null);
  await db().fileData.clear();
});

describe('file contents in storage', () => {
  it('keeps encrypted bytes in chunks of 4 MiB, in the one row of the content, and reads them back typed', async () => {
    const key = await generateDataKey();
    setDataKey(key);
    const plain = bytes(2 * CHUNK_BYTES + 5);
    await writeContents('f', { current: new Blob([plain]) }, key);
    expect(await db().fileData.count()).toBe(1);
    expect(await chunkSizes('f')).toEqual([CHUNK_BYTES, CHUNK_BYTES, 5].map((n) => n + TAG_BYTES));
    expect(await read('f')).toEqual(plain);
    expect((await blobOf('f', 'video/webm')).type).toBe('video/webm');
    // Written again smaller: no chunk of the content before is left
    await writeContents('f', { current: new Blob(['x']) }, key);
    expect(await chunkSizes('f')).toEqual([1 + TAG_BYTES]);
    // Texts and plain bytes stay as they were
    await writeContents('t', { current: 'text' }, key);
    expect(Object.keys((await db().fileData.get('t:current'))!).sort()).toEqual(['enc', 'fileId', 'id']);
    await writeContents('p', { current: new Blob(['plain']) }, null);
    expect(await stored('p')).toBeInstanceOf(Blob);
  });

  it('reseals bytes in chunks: plain ones encrypted, ones in chunks under the same key left as they are, back to plain', async () => {
    const plain = bytes(CHUNK_BYTES + 1);
    await writeContents('f', { current: new Blob([plain]) }, null);
    const key = await generateDataKey();
    // Setting a passphrase (lock.ts) reseals from and to its key
    await resealContents('f', key, key, nothing);
    expect(await chunkSizes('f')).toEqual([CHUNK_BYTES, 1].map((n) => n + TAG_BYTES));
    const sealed = await stored('f');
    await resealContents('f', key, key, nothing);
    expect(await stored('f')).toEqual(sealed);
    setDataKey(key);
    expect(await read('f')).toEqual(plain);
    await resealContents('f', key, null, nothing);
    setDataKey(null);
    expect(await stored('f')).toBeInstanceOf(Blob);
    expect(await read('f')).toEqual(plain);
  });

});
