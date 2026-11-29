// AES-GCM over bytes a chunk at a time (backup files, stored files' contents), so neither encrypting nor decrypting
// holds more than a chunk of them in memory. Chunk i is encrypted with the first IV with i XORed into its last 4 bytes,
// and with its number and whether it is the last as additional data: chunks cannot be reordered, dropped or cut off
// unnoticed.

/** Plain bytes per chunk */
export const CHUNK_BYTES = 4 << 20;
/** What encryption adds to a chunk */
export const TAG_BYTES = 16;

/** Chunks that do not open: a wrong key, or chunks changed, reordered, dropped or cut off */
export class ChunksError extends Error {}

const chunkIv = (iv: Uint8Array, i: number) => {
  const out = new Uint8Array(new ArrayBuffer(12));
  out.set(iv);
  const v = new DataView(out.buffer);
  v.setUint32(8, v.getUint32(8) ^ i);
  return out;
};
const chunkAad = (i: number, last: boolean) => {
  const aad = new Uint8Array(new ArrayBuffer(5));
  new DataView(aad.buffer).setUint32(0, i);
  aad[4] = last ? 1 : 0;
  return aad;
};

/** Bytes encrypted `chunk` plain bytes at a time: each chunk's ciphertext and tag, a Blob each (at least one) */
export async function encryptChunks(key: CryptoKey, iv: Uint8Array, plain: Blob, chunk = CHUNK_BYTES): Promise<Blob[]> {
  const n = Math.max(1, Math.ceil(plain.size / chunk));
  const out: Blob[] = [];
  for (let i = 0; i < n; i++) {
    const pt = await plain.slice(i * chunk, (i + 1) * chunk).arrayBuffer();
    out.push(new Blob([await crypto.subtle.encrypt({ name: 'AES-GCM', iv: chunkIv(iv, i), additionalData: chunkAad(i, i === n - 1) }, key, pt)]));
  }
  return out;
}

/** Chunks encrypted by encryptChunks, decrypted one at a time into a Blob of type `type`; throws ChunksError */
export async function decryptChunks(key: CryptoKey, iv: Uint8Array, chunks: readonly Blob[], type = ''): Promise<Blob> {
  if (!chunks.length) throw new ChunksError('No chunks');
  const out: Blob[] = [];
  for (const [i, c] of chunks.entries()) {
    const ct = await c.arrayBuffer();
    try {
      out.push(new Blob([await crypto.subtle.decrypt({ name: 'AES-GCM', iv: chunkIv(iv, i), additionalData: chunkAad(i, i === chunks.length - 1) }, key, ct)]));
    } catch {
      throw new ChunksError(`Chunk ${i} does not open`);
    }
  }
  return new Blob(out, { type });
}
