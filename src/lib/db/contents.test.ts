import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { generateDataKey, sealBytes } from '../crypto/data';
import { CHUNK_BYTES, TAG_BYTES } from '../crypto/chunks';
import { setDataKey } from './sealed';
import { db } from './schema';
import { moveStoredBytes, readContent, resealContents, writeContents } from './contents';

/** n bytes, every byte value among them */
const bytes = (n: number) => new Uint8Array(n).map((_, i) => (i * 7) & 0xff);
const stored = async (id: string) => {
  const row = await db().fileData.get(`${id}:current`);
  return row && 'data' in row ? row.data : undefined;
};
/** The sizes of a content's stored chunks; null when it is not stored in chunks */
const chunkSizes = async (id: string) => {
  const data = await stored(id);
  return data && !(data instanceof Blob) && 'chunks' in data ? data.chunks.map((c) => c.size) : null;
};
const read = async (id: string, mime = '') => new Uint8Array(await ((await readContent(id, 'current', mime)) as Blob).arrayBuffer());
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
    expect(((await readContent('f', 'current', 'video/webm')) as Blob).type).toBe('video/webm');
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

  // Development only, goes before the first release
  it('reads bytes encrypted whole, as stored before chunks, and puts them in chunks when written again or resealed', async () => {
    const key = await generateDataKey();
    setDataKey(key);
    const old = async (id: string, text: string) => {
      const s = await sealBytes(key, new TextEncoder().encode(text).buffer);
      await moveStoredBytes(id, { current: { iv: s.iv, data: new Blob([s.data]) } });
    };
    await old('a', 'old a');
    await old('b', 'old b');
    expect(await chunkSizes('a')).toBeNull();
    expect(await ((await readContent('a', 'current', 'text/plain')) as Blob).text()).toBe('old a');
    await writeContents('a', { current: new Blob(['new a']) }, key);
    expect(await chunkSizes('a')).toEqual([5 + TAG_BYTES]);
    await resealContents('b', key, key, nothing);
    expect(await chunkSizes('b')).toEqual([5 + TAG_BYTES]);
    expect(await ((await readContent('b', 'current', 'text/plain')) as Blob).text()).toBe('old b');
  });
});
