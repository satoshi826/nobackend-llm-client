// Files' contents, by file id and slot: the current content, the one before its last change, an image's or a video's
// thumbnail. The only module that knows where they are kept (the fileData table; memory for temporary files) and in
// what form (with a passphrase, a text sealed in its row, bytes encrypted apart in chunks of 4 MiB: bytes.ts); callers
// give and get texts and Blobs.
//
// A content is one row, its encrypted chunks an array of Blobs in it, not a row per chunk: a write is one put in its
// record's transaction, and never leaves chunks of an older content behind. Until the transaction ends the browser
// holds every chunk; rows per chunk would avoid that only in transactions of their own, which leave pieces of a write
// that stopped to clear up.
//
// A file is written as its contents and its record (files.ts): contents first, then the record (alongside); it is
// removed record first, then contents. Here each pair is one transaction. A store that cannot share a transaction with
// the records keeps that order, so a stop between leaves contents no record names, never a record without its
// contents; it removes those (storedFileIds that no record holds) as it loads.
//
// Later, perhaps bytes in OPFS (measured: it pays only for writing hundreds of MB with a passphrase; texts stay here,
// as many small opens are much slower): IndexedDB stays the index (the records); OPFS holds one file per id and slot.
// Writes go through one Worker (sync access handles exist only there), each handle closed right after (an open one
// blocks getFile()), under a temporary name renamed when done. Plain contents are read on the main thread with
// getFile() (a lazy File; shown through object URLs); encrypted ones are decrypted in the Worker a chunk at a time,
// transferred back and joined into a Blob. Where OPFS is missing (some private modes), this module keeps using
// IndexedDB.
import { approxBytes, db, type FileData, type SealedBytes } from './schema';
import { currentDataKey, seal, unseal } from './sealed';
import { isStoredAs, openStored, storedBytes } from './bytes';
import type { DataKey } from '../crypto/data';

export type Slot = 'current' | 'previous' | 'thumb';
export type Contents = Partial<Record<Slot, string | Blob>>;

const SLOTS: readonly Slot[] = ['current', 'previous', 'thumb'];
const rowId = (fileId: string, slot: Slot) => `${fileId}:${slot}`;
/** Contents of temporary files, by row id */
const mem = new Map<string, string | Blob>();

/** A content's stored row: a text sealed with the record's key, bytes encrypted apart in chunks */
async function rowOf(fileId: string, slot: Slot, content: string | Blob, key: DataKey | null): Promise<FileData> {
  const id = rowId(fileId, slot);
  return typeof content === 'string' ? seal('fileData', { id, fileId, text: content }, key) : { id, fileId, data: await storedBytes(content, key) };
}

/** A content: its text, or its bytes typed `mime` (encrypted bytes are stored without a type); undefined when there is none */
export async function readContent(fileId: string, slot: Slot, mime: string): Promise<string | Blob | undefined> {
  const m = mem.get(rowId(fileId, slot));
  if (m !== undefined) return m;
  const row = await db().fileData.get(rowId(fileId, slot));
  if (!row) return undefined;
  if ('data' in row) return openStored(row.data, mime, currentDataKey());
  const r = await unseal(row);
  return 'text' in r ? r.text : '';
}

/** The current texts of several text files, by id, read together ('' for one with none; one holding bytes is left out) */
export async function readCurrentTexts(fileIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const stored = fileIds.filter((id) => {
    const m = mem.get(rowId(id, 'current'));
    if (typeof m === 'string') out.set(id, m);
    return m === undefined;
  });
  const rows = await db().fileData.bulkGet(stored.map((id) => rowId(id, 'current')));
  const opened = await Promise.all(rows.map((r) => (r && !('data' in r) ? unseal(r) : null)));
  stored.forEach((id, i) => {
    const r = opened[i];
    out.set(id, r && 'text' in r ? r.text : '');
  });
  return out;
}

/** Keep a temporary file's contents (in memory: they are never stored) */
export function holdContents(fileId: string, contents: Contents) {
  for (const [slot, c] of Object.entries(contents)) mem.set(rowId(fileId, slot as Slot), c);
}

/**
 * Store a file's contents (the slots given; the others stay as they are), encrypted with `key`, then run alongside
 * (its record's write) with them. alongside only writes to the files table: it cannot wait on anything else
 */
export async function writeContents(fileId: string, contents: Contents, key: DataKey | null, alongside?: () => Promise<unknown>): Promise<void> {
  // Encrypted first: a transaction ends as soon as it waits on anything but the database
  const rows = await Promise.all(Object.entries(contents).map(([slot, c]) => rowOf(fileId, slot as Slot, c, key)));
  await db().transaction('rw', db().files, db().fileData, async () => {
    if (rows.length) await db().fileData.bulkPut(rows);
    await alongside?.();
  });
}

/**
 * Development only, goes with convert.ts: store bytes in the form the table before files kept them (encrypted or
 * not), as they are
 */
export async function moveStoredBytes(fileId: string, contents: Partial<Record<'current' | 'thumb', Blob | SealedBytes>>): Promise<void> {
  await db().fileData.bulkPut(Object.entries(contents).map(([slot, data]) => ({ id: rowId(fileId, slot as Slot), fileId, data })));
}

/** Forget a temporary file's contents */
export function forgetContents(fileId: string) {
  for (const slot of SLOTS) mem.delete(rowId(fileId, slot));
}

/** Run alongside (files' records' removal; it only writes to the files table), then remove their contents with it */
export async function removeContents(fileIds: string[], alongside?: () => Promise<unknown>): Promise<void> {
  for (const id of fileIds) forgetContents(id);
  await db().transaction('rw', db().files, db().fileData, async () => {
    await alongside?.();
    await db().fileData.where('fileId').anyOf(fileIds).delete();
  });
}

/**
 * Encrypt (to: a key) or decrypt (to: null) a file's contents, then run alongside (its record's write, already in the
 * new form) with them. Bytes are decrypted and encrypted a chunk at a time; those already in the form asked for stay as
 * they are (a run stopped halfway); a sealed text does not show which key sealed it, so it must change with its
 * record, in one transaction
 */
export async function resealContents(fileId: string, from: DataKey | null, to: DataKey | null, alongside: () => Promise<unknown>): Promise<void> {
  const rows = await db().fileData.where('fileId').equals(fileId).toArray();
  const resealed = await Promise.all(
    rows.map(async (r): Promise<FileData> => {
      if (!('data' in r)) return seal('fileData', await unseal(r, from), to);
      if (isStoredAs(r.data, from, to)) return r;
      return { ...r, data: await storedBytes(await openStored(r.data, '', from), to) };
    })
  );
  await db().transaction('rw', db().files, db().fileData, async () => {
    if (resealed.length) await db().fileData.bulkPut(resealed);
    await alongside();
  });
}

/** The rough stored size of every stored content, with its file's id, one at a time */
export async function eachContentSize(fn: (fileId: string, bytes: number) => void): Promise<void> {
  await db().fileData.each((r) => fn(r.fileId, approxBytes(r)));
}

/** The ids of the files that have stored contents (keys only; to find contents no record names) */
export const storedFileIds = async (): Promise<string[]> => (await db().fileData.orderBy('fileId').uniqueKeys()) as string[];

/** How many contents are stored */
export const contentCount = (): Promise<number> => db().fileData.count();
