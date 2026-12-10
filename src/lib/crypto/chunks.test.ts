import { describe, expect, it } from 'vitest';
import { CHUNK_BYTES, ChunksError, decryptChunks, encryptChunks, TAG_BYTES } from './chunks';

const newKey = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const newIv = () => crypto.getRandomValues(new Uint8Array(12));
/** n bytes, every byte value among them */
const bytes = (n: number) => new Uint8Array(n).map((_, i) => (i * 7) & 0xff);

describe('bytes encrypted a chunk at a time', () => {
  it.each([
    ['nothing', 0, [0]],
    ['one byte', 1, [1]],
    ['exactly one chunk', CHUNK_BYTES, [CHUNK_BYTES]],
    ['one chunk and a byte', CHUNK_BYTES + 1, [CHUNK_BYTES, 1]],
    ['several chunks', 2 * CHUNK_BYTES + 5, [CHUNK_BYTES, CHUNK_BYTES, 5]]
  ])('decrypts %s to the same bytes', async (_, n, plainSizes) => {
    const [key, iv, plain] = [await newKey(), newIv(), bytes(n)];
    const chunks = await encryptChunks(key, iv, new Blob([plain]));
    expect(chunks.map((c) => c.size)).toEqual(plainSizes.map((s) => s + TAG_BYTES));
    const back = await decryptChunks(key, iv, chunks, 'video/webm');
    expect(back.type).toBe('video/webm');
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(plain);
  });

  it('refuses chunks reordered, dropped, cut off or from elsewhere, and a wrong key', async () => {
    const [key, iv] = [await newKey(), newIv()];
    const chunks = await encryptChunks(key, iv, new Blob([bytes(2 * CHUNK_BYTES + 5)]));
    const [a, b, c] = [chunks[0]!, chunks[1]!, chunks[2]!];
    const refused = (chunks: Blob[], k = key, i = iv) => expect(decryptChunks(k, i, chunks)).rejects.toBeInstanceOf(ChunksError);
    await refused([b, a, c]);
    // Without its last chunk, it ends on one that was not the last
    await refused([a, b]);
    await refused([a, c]);
    await refused([a, b, c.slice(0, c.size - 1)]);
    await refused([]);
    await refused([a, b, c], key, newIv());
    await refused([a, b, c], await newKey());
    // A chunk of another content encrypted with the same key
    const [other] = await encryptChunks(key, newIv(), new Blob([bytes(5)]));
    await refused([a, b, other!]);
  });
});
