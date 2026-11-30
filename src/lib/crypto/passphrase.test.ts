import { describe, expect, it } from 'vitest';
import { fromBase64 } from '../base64';
import { decryptFile, decryptSecret, encryptFile, encryptSecret, MAX_ITERATIONS, MIN_ITERATIONS, readFileHeader, UnsupportedBlobError, WrongPassphraseError } from './passphrase';

describe('passphrase encryption', () => {
  it('encrypts and decrypts with the same passphrase', async () => {
    const blob = await encryptSecret('sk-test-123', 'correct horse', MIN_ITERATIONS);
    expect(blob.ct).not.toContain('sk-test');
    expect(await decryptSecret(blob, 'correct horse')).toBe('sk-test-123');
  });
  it('throws WrongPassphraseError for a different passphrase', async () => {
    const blob = await encryptSecret('sk-test-123', 'correct horse', MIN_ITERATIONS);
    await expect(decryptSecret(blob, 'wrong pass')).rejects.toBeInstanceOf(WrongPassphraseError);
  });
  it('rejects a passphrase that is too short', async () => {
    await expect(encryptSecret('x', 'short', MIN_ITERATIONS)).rejects.toThrow();
  });
  it('uses a new salt and IV every time', async () => {
    const a = await encryptSecret('k', 'passphrase1', MIN_ITERATIONS);
    const b = await encryptSecret('k', 'passphrase1', MIN_ITERATIONS);
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
  });
  it('refuses an iteration count out of range before deriving anything', async () => {
    const blob = await encryptSecret('k', 'passphrase1', MIN_ITERATIONS);
    for (const iter of [MIN_ITERATIONS - 1, MAX_ITERATIONS + 1, 1e15, 1.5e5 + 0.5, Number.NaN]) {
      await expect(decryptSecret({ ...blob, iter }, 'passphrase1')).rejects.toBeInstanceOf(UnsupportedBlobError);
    }
    expect(await decryptSecret(blob, 'passphrase1')).toBe('k');
  });
});

describe('files encrypted a chunk at a time', () => {
  const MiB = 1 << 20;
  // Over two chunks of 4 MiB, with every byte value
  const plain = new Uint8Array(9 * MiB).map((_, i) => (i * 7) & 0xff);
  const open = async (file: Blob, pass = 'correct horse') => decryptFile(file, (await readFileHeader(file))!, pass);
  /** Whether bytes are plain's: compared as one buffer, since toEqual walks 9 million elements one by one (seconds on a busy CI machine) */
  const isPlain = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).equals(Buffer.from(plain.buffer));

  it('decrypts to the same bytes, with the format named on its first line', async () => {
    const file = await encryptFile(new Blob([plain]), 'correct horse', 'test/format', MIN_ITERATIONS);
    expect((await readFileHeader(file))?.header).toMatchObject({ format: 'test/format', version: 2, iter: MIN_ITERATIONS, chunk: 4 * MiB });
    expect(isPlain(new Uint8Array(await (await open(file)).arrayBuffer()))).toBe(true);
    expect(await (await open(await encryptFile(new Blob([]), 'correct horse', 'f', MIN_ITERATIONS))).text()).toBe('');
    expect(await readFileHeader(new Blob(['{"format":"x"}']))).toBeNull();
  });

  it('keeps its format: each chunk is sealed with the nonce and its number as IV, its number and last flag as data', async () => {
    const file = await encryptFile(new Blob([plain]), 'correct horse', 'f', MIN_ITERATIONS);
    const { start, header } = (await readFileHeader(file))!;
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode('correct horse'), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(header.salt), iterations: header.iter }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const sealed = header.chunk + 16;
    const n = Math.ceil((file.size - start) / sealed);
    const out: ArrayBuffer[] = [];
    for (let i = 0; i < n; i++) {
      const iv = new Uint8Array(12);
      iv.set(fromBase64(header.nonce));
      new DataView(iv.buffer).setUint32(8, i);
      const aad = new Uint8Array(5);
      new DataView(aad.buffer).setUint32(0, i);
      aad[4] = i === n - 1 ? 1 : 0;
      out.push(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, await file.slice(start + i * sealed, start + (i + 1) * sealed).arrayBuffer()));
    }
    expect(isPlain(new Uint8Array(await new Blob(out).arrayBuffer()))).toBe(true);
  });

  it('refuses a wrong passphrase, and a file cut off, reordered or out of range', async () => {
    const file = await encryptFile(new Blob([plain]), 'correct horse', 'f', MIN_ITERATIONS);
    await expect(open(file, 'wrong horse')).rejects.toBeInstanceOf(WrongPassphraseError);
    const { start, header } = (await readFileHeader(file))!;
    const sealed = header.chunk + 16;
    // Cut after the second chunk: what is left ends on a chunk that was not the last
    await expect(open(file.slice(0, start + 2 * sealed))).rejects.toBeInstanceOf(WrongPassphraseError);
    const swapped = new Blob([file.slice(0, start), file.slice(start + sealed, start + 2 * sealed), file.slice(start, start + sealed), file.slice(start + 2 * sealed)]);
    await expect(open(swapped)).rejects.toBeInstanceOf(WrongPassphraseError);
    await expect(decryptFile(file, { start, header: { ...header, iter: 1e12 } }, 'correct horse')).rejects.toBeInstanceOf(UnsupportedBlobError);
  });
});
