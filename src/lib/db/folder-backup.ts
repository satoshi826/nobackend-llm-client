// Backing up the Files tab's files to a folder the user picked, beside the copy of the rest of the data
// (folder-copy.ts), where the browser forgets a folder's leave at every start (picked-folder.ts
// folderLeaveForgotten): the files are kept in the database there, and the folder holds a backup, written when the
// user presses for it. Each file is written as it is, at its path, through the folder's disk (picked-folder.ts:
// names folded, the system's files left out, folders left empty removed).
// A backup writes only what changed since the last one: the copy's folder lists what it wrote (BACKUP_LIST: each
// file's path, the stamp of its content in the app and the version it left on disk, by id), so a file the same on
// both sides is not written again, and one it wrote that the app no longer has at that path (deleted, moved) leaves
// the folder, unless another app changed it there. Files at other paths stay; a folder that has a file at one of the
// app's paths is refused when picked, so a backup writes over no other app's file.
import { db } from './schema';
import { formatNumber, TranslatedError } from '../i18n';
import { BACKUP_SETTING } from './file-store';
import { BACKUP_LIST, COPY_DIR, readText, writeText } from './folder-copy';
import { dbStore, storedFiles } from './file-store.db';
import { isFolderHandle } from './picked-folder';
import { t } from './messages';
import { pathKey } from '../paths';
import { isRecord } from '../parse';
import type { Disk } from './folder-store';
import type { FileNode, NodeId } from '../vfs/types';

/** The backup folder, and when the last backup was made (null: none yet) */
export interface BackupFolder {
  folder: FileSystemDirectoryHandle;
  at: number | null;
}

export async function readBackupFolder(): Promise<BackupFolder | null> {
  const v = (await db().settings.get(BACKUP_SETTING))?.value;
  if (!isRecord(v) || !isFolderHandle(v.folder)) return null;
  return { folder: v.folder, at: typeof v.at === 'number' ? v.at : null };
}

export async function saveBackupFolder(b: BackupFolder) {
  await db().settings.put({ key: BACKUP_SETTING, value: b });
}

/** What a backup wrote of a file */
interface Written {
  path: string;
  stamp: string;
  version: string;
}

/** The content a file has in the app: changes with each change of it, an undo included */
const stampOf = (n: FileNode) => `${n.current.at}-${n.bytes}`;

async function readList(root: FileSystemDirectoryHandle): Promise<Map<NodeId, Written>> {
  const out = new Map<NodeId, Written>();
  try {
    const o: unknown = JSON.parse((await readText(root, `${COPY_DIR}/${BACKUP_LIST}`)) ?? '{}');
    for (const [id, w] of Object.entries(isRecord(o) ? o : {})) {
      if (isRecord(w) && typeof w.path === 'string' && typeof w.stamp === 'string' && typeof w.version === 'string') out.set(id, { path: w.path, stamp: w.stamp, version: w.version });
    }
  } catch {
    /* none, or unreadable: every file is written again */
  }
  return out;
}

async function listed(root: FileSystemDirectoryHandle, disk: Disk) {
  const l = await disk.list();
  if (!l) throw new TranslatedError(() => t('files.folderNotAllowed', { folder: root.name }));
  return new Map(l.files.map((f) => [pathKey(f.path), f.version]));
}

/** Refuses a folder that already has a file at one of the paths of the app's files */
export async function checkBackupFolder(root: FileSystemDirectoryHandle, disk: Disk) {
  const there = await listed(root, disk);
  const taken = (await storedFiles()).map((f) => f.path).filter((p) => there.has(pathKey(p)));
  if (taken.length) throw new TranslatedError(() => t('files.backupTaken', { paths: taken.slice(0, 3).join(', '), count: formatNumber(taken.length) }));
}

/** Writes the files changed since the last backup, and removes those it wrote that the app no longer has at their path */
export async function backUpFiles(root: FileSystemDirectoryHandle, disk: Disk, onProgress?: (done: number, total: number) => void): Promise<{ written: number; removed: number }> {
  const onDisk = await listed(root, disk);
  const before = await readList(root);
  const files = await storedFiles();
  const paths = new Set(files.map((f) => pathKey(f.path)));
  // Removed first: a file may take the place of a folder that goes
  const gone = [...before.values()].filter((w) => !paths.has(pathKey(w.path)) && onDisk.get(pathKey(w.path)) === w.version).map((w) => w.path);
  await disk.remove(gone);
  const after: Record<NodeId, Written> = {};
  let written = 0;
  let done = 0;
  for (const { node, path } of files) {
    const had = before.get(node.id);
    const version = onDisk.get(pathKey(path));
    if (had && had.path === path && had.stamp === stampOf(node) && had.version === version) after[node.id] = had;
    else {
      const content = await dbStore.read(node.id, 'current', node.mime);
      after[node.id] = { path, stamp: stampOf(node), version: await disk.write(path, content ?? '', version) };
      written++;
    }
    onProgress?.(++done, files.length);
  }
  await writeText(root, `${COPY_DIR}/${BACKUP_LIST}`, JSON.stringify(after));
  return { written, removed: gone.length };
}
