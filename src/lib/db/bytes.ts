// Bytes in storage (files' contents and thumbnails, skills' files): kept as a Blob, or with a passphrase encrypted
// apart from their record, a chunk at a time (crypto/chunks.ts), so neither storing nor reading them holds them whole
// in memory. The encrypted chunks carry no type: a file's type is in its encrypted record.
import { openBytes, openChunks, sealChunks, type DataKey, type SealedChunks } from '../crypto/data';
import type { StoredBytes } from './schema';
import { DataLockedError } from './sealed';

/** Bytes in their stored form: encrypted when a key is given */
export async function storedBytes(data: Blob, key: DataKey | null): Promise<Blob | SealedChunks> {
  return key ? sealChunks(key, data) : data;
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
