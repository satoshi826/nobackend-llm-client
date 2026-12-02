// Bytes in storage (files' contents and thumbnails, skills' files): kept as a Blob, or with a passphrase encrypted
// apart from their record, a chunk at a time (crypto/chunks.ts), so that reading them does not hold them whole in
// memory. The encrypted chunks carry no type: a file's type is in its encrypted record.
import { openBytes, openChunks, sealChunks, type DataKey, type SealedChunks } from '../crypto/data';
import type { StoredBytes } from './schema';
import { DataLockedError } from './sealed';

const copy = async (b: Blob) => new Blob([await b.arrayBuffer()], { type: b.type });

/**
 * Bytes in their stored form: encrypted when a key is given, else copied into memory. Never the Blob given: WebKit
 * stores a slice of a file (a zip's entry, as a backup or a skill's zip is read) as the file alone, and once it reads
 * the record back from disk (after the browser restarts), it gives the file's first bytes
 */
export async function storedBytes(data: Blob, key: DataKey | null): Promise<Blob | SealedChunks> {
  return key ? sealChunks(key, data) : copy(data);
}

/**
 * The same stored bytes, copied into memory. A record put back into the database carries this, never the Blobs read
 * from it: WebKit loses the bytes of a Blob read from IndexedDB and put back into it
 */
export async function bytesInMemory(data: StoredBytes): Promise<StoredBytes> {
  if (data instanceof Blob) return copy(data);
  if ('chunks' in data) return { iv: data.iv, chunks: await Promise.all(data.chunks.map(copy)) };
  return { iv: data.iv, data: await copy(data.data) };
}

/** Stored bytes back as a Blob of type `mime` */
export async function openStored(data: StoredBytes, mime: string, key: DataKey | null): Promise<Blob> {
  if (data instanceof Blob) return data.type === mime ? data : data.slice(0, data.size, mime);
  if (!key) throw new DataLockedError();
  if ('chunks' in data) return openChunks(key, data, mime);
  return new Blob([await openBytes(key, { iv: data.iv, data: await data.data.arrayBuffer() })], { type: mime });
}

/**
 * Whether stored bytes are in the form a key asks for: in chunks encrypted with it, or plain without one. Bytes
 * encrypted whole are not (development only, goes before the first release): resealing puts them in chunks
 */
export const isStoredAs = (data: StoredBytes, from: DataKey | null, to: DataKey | null): boolean => (to ? !(data instanceof Blob) && 'chunks' in data && from === to : data instanceof Blob);
