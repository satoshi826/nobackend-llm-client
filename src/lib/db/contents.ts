// Files' contents, by file id and slot: the current content, an image's or a video's thumbnail (earlier versions are
// kept apart: versions.ts), in the browser's database (the store of the browser's database: file-store.db.ts). The only module that knows where
// they are kept (the fileData table: a text in its row, bytes as a Blob: bytes.ts); callers give and get texts and Blobs.
//
// A file is written as its contents and its node (file-store.db.ts): contents first, then the node; it is removed node
// first, then contents. There each commit is one transaction. A store that cannot share a transaction with the nodes
// keeps that order, so a stop between leaves contents no node names, never a node without its contents.
//
import { approxBytes, db, type FileData } from './schema';
import { storedBytes, typedBytes } from './bytes';
import { SLOTS, type Content, type Contents, type Slot } from '../vfs/store';

const rowId = (fileId: string, slot: Slot) => `${fileId}:${slot}`;

/** A content's stored row */
async function rowOf(fileId: string, slot: Slot, content: Content): Promise<FileData> {
  const id = rowId(fileId, slot);
  return typeof content === 'string' ? { id, fileId, text: content } : { id, fileId, data: await storedBytes(content) };
}

/** A file's contents as their stored rows (the slots given): made before a transaction, which ends as soon as it waits on anything but the database */
export const contentRows = (fileId: string, contents: Contents): Promise<FileData[]> =>
  Promise.all(SLOTS.flatMap((slot) => {
    const c = contents[slot];
    return c === undefined ? [] : [rowOf(fileId, slot, c)];
  }));

/** The tables a content's row is written with: its node's, or its file's in the trash */
const withRecords = () => [db().nodes, db().fileData, db().trash];

/** A content: its text, or its bytes typed `mime`; undefined when there is none */
export async function readContent(fileId: string, slot: Slot, mime: string): Promise<string | Blob | undefined> {
  const row = await db().fileData.get(rowId(fileId, slot));
  if (!row) return undefined;
  return 'data' in row ? typedBytes(row.data, mime) : row.text;
}

/** The current texts of several text files, by id, read together ('' for one with none) */
export async function readCurrentTexts(fileIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const rows = await db().fileData.bulkGet(fileIds.map((id) => rowId(id, 'current')));
  fileIds.forEach((id, i) => {
    const r = rows[i];
    out.set(id, r && 'text' in r ? r.text : '');
  });
  return out;
}

/**
 * Store a file's contents (the slots given; the others stay as they are), then run alongside (its record's write)
 * with them. alongside only writes to the record tables: it cannot wait on anything else
 */
export async function writeContents(fileId: string, contents: Contents, alongside?: () => Promise<unknown>): Promise<void> {
  const rows = await contentRows(fileId, contents);
  await db().transaction('rw', withRecords(), async () => {
    if (rows.length) await db().fileData.bulkPut(rows);
    await alongside?.();
  });
}

/** Run alongside (the records' removal; it only writes to the record tables), then remove their contents with it */
export async function removeContents(fileIds: string[], alongside?: () => Promise<unknown>): Promise<void> {
  await db().transaction('rw', withRecords(), async () => {
    await alongside?.();
    await db().fileData.where('fileId').anyOf(fileIds).delete();
  });
}

/** Remove one content of these files (the others stay) */
export async function dropContents(fileIds: string[], slot: Slot): Promise<void> {
  await db().fileData.bulkDelete(fileIds.map((id) => rowId(id, slot)));
}

/** The rough stored size of every stored content, with its file's id, one at a time */
export async function eachContentSize(fn: (fileId: string, bytes: number) => void): Promise<void> {
  await db().fileData.each((r) => fn(r.fileId, approxBytes(r)));
}

/** How many contents are stored */
export const contentCount = (): Promise<number> => db().fileData.count();

/** The ids of the files that have stored contents (keys only) */
export const storedFileIds = async (): Promise<string[]> => (await db().fileData.orderBy('fileId').uniqueKeys()).filter((k) => typeof k === 'string');
