// The trash of the Files tab's files: a file deleted from /user leaves the tree for the trash table, with its node as it
// was and its path then, its contents staying in fileData under its id (and its versions where they are kept) whatever store keeps the files (a folder's
// store moves the current content into the database: folder-store.ts). It stays TRASH_DAYS, then is purged for good;
// restoring puts it back with its id (files.ts restoreFile). A temporary chat's files never come here, and backups
// leave the trash out.
import { db, type TrashRecord } from './schema';
import { seal, unseal } from './sealed';
import { readContent, resealContents } from './contents';
import { kindOfMime, type FileKind } from './catalog';
import type { DataKey } from '../crypto/data';
import type { Content } from '../vfs/store';

/** How long a deleted file stays in the trash */
export const TRASH_DAYS = 30;
const DAY_MS = 86_400_000;

/** A file in the trash as it is listed */
export interface TrashEntry {
  id: string;
  /** Its path when it was deleted */
  path: string;
  /** When it was deleted */
  at: number;
  kind: FileKind;
  bytes: number;
  /** The conversation it was made in and the answer that shows it, whose slot is emptied when it is purged */
  conversationId?: string;
  messageId?: string;
}

const entryOf = ({ id, path, at, node }: TrashRecord): TrashEntry => {
  const { conversationId, messageId } = node.attrs;
  return { id, path, at, kind: kindOfMime(node.mime), bytes: node.bytes, ...(conversationId ? { conversationId } : {}), ...(messageId ? { messageId } : {}) };
};

/** The rows of these files (all when none are named), opened, but those of files that are in the files again (a backup brought one back) */
async function rows(ids?: string[]): Promise<TrashRecord[]> {
  const stored = ids ? (await db().trash.bulkGet(ids)).filter((r) => !!r) : await db().trash.toArray();
  const live = await db().nodes.bulkGet(stored.map((r) => r.id));
  return Promise.all(stored.filter((_, i) => !live[i]).map((r) => unseal(r)));
}

/** Every file in the trash, the most recently deleted first */
export async function listTrash(): Promise<TrashEntry[]> {
  return (await rows()).map(entryOf).sort((a, b) => b.at - a.at);
}

/** A file in the trash as it was put there, with its current content; undefined when it is not there */
export async function trashed(id: string): Promise<{ record: TrashRecord; current: Content | undefined } | undefined> {
  const [record] = await rows([id]);
  return record && { record, current: await readContent(id, 'current', record.node.mime) };
}

/** Take a file back out of the trash once it is in the files again: its contents stay, now the file's */
export async function leaveTrash(id: string): Promise<void> {
  await db().trash.delete(id);
}

/** The files in the trash longer than TRASH_DAYS at `now` */
export async function expiredTrash(now = Date.now()): Promise<string[]> {
  return (await db().trash.where('at').below(now - TRASH_DAYS * DAY_MS).primaryKeys()).filter((k) => typeof k === 'string');
}

/**
 * Delete files in the trash for good, with their contents (but those of a file that is in the files again); returns
 * the files that went
 */
export async function purgeTrash(ids: string[]): Promise<TrashEntry[]> {
  const gone = (await rows(ids)).map(entryOf);
  const dead = await db().transaction('rw', db().trash, db().nodes, db().fileData, async () => {
    await db().trash.bulkDelete(ids);
    const live = await db().nodes.bulkGet(ids);
    const dead = ids.filter((_, i) => !live[i]);
    if (dead.length) await db().fileData.where('fileId').anyOf(dead).delete();
    return dead;
  });
  // Their versions go after them: a stop between leaves versions of no file, never a file without its contents
  if (dead.length) await (await import('./versions')).dropVersions(dead);
  return gone;
}

/** Encrypt (to: a key) or decrypt (to: null) the trash, each file with its contents; a file in the files again leaves it (its contents are the file's) */
export async function resealTrash(from: DataKey | null, to: DataKey | null): Promise<void> {
  const stored = await db().trash.toArray();
  const live = await db().nodes.bulkGet(stored.map((r) => r.id));
  for (const [i, raw] of stored.entries()) {
    if (live[i]) {
      await leaveTrash(raw.id);
      continue;
    }
    const rec = await seal('trash', await unseal(raw, from), to);
    await resealContents(raw.id, from, to, () => db().trash.put(rec));
  }
}
