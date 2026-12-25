// The file store of the web: the browser's database (file-store.db.ts), or a folder the user picked (folder-store.ts
// over picked-folder.ts), as chosen in Settings → Files. The choice is the folder's handle, kept in the settings table
// and read when the files are first listed; moving the files from one to the other is done here, then takes effect
// with a reload.
import { db } from './schema';
import { contentRows } from './contents';
import { dbStore, storedFiles } from './file-store.db';
import { folderStore } from './folder-store';
import { canPickFolder, isFolderHandle, pickedDisk, pickFolder } from './picked-folder';
import { FOLDER_SETTING, tooLargeToOpen, type FolderAccess, type FolderChoice } from './file-store';
import { formatNumber, TranslatedError } from '../i18n';
import { t } from './messages';
import type { Store } from '../vfs/store';
import { Tree } from '../vfs/tree';
import type { FileNode } from '../vfs/types';

let active: Store = dbStore;
let disk: ReturnType<typeof pickedDisk> | null = null;
let root: FileSystemDirectoryHandle | null = null;
let access: FolderAccess = 'none';
const accessListeners = new Set<(a: FolderAccess) => void>();
let chosen: Promise<void> | null = null;

const readHandle = async () => {
  const v = (await db().settings.get(FOLDER_SETTING))?.value;
  return isFolderHandle(v) ? v : null;
};

function setAccess(a: FolderAccess) {
  access = a;
  for (const fn of accessListeners) fn(a);
}

async function choose() {
  const handle = await readHandle();
  if (!handle) return;
  root = handle;
  disk = pickedDisk(handle, (allowed) => setAccess(allowed ? 'allowed' : 'needed'));
  active = folderStore(disk);
}

export const fileStore: Store = {
  async list() {
    await (chosen ??= choose());
    return active.list();
  },
  read: (id, slot, mime) => active.read(id, slot, mime),
  readTexts: (ids) => active.readTexts(ids),
  commit: (ops) => active.commit(ops),
  // Asked for after the listing (lib/vfs/vfs.ts load): the store is chosen by then
  watch: (changed) => active.watch(changed),
  caps: { atomic: false, emptyDirs: true },
  get folder() {
    return active.folder;
  }
};

/** Stops when the files cannot be moved as they are: what is missing, as an error the user reads */
const moveRefused = (paths: string[]) => new TranslatedError(() => t('files.folderTaken', { paths: paths.slice(0, 3).join(', '), count: formatNumber(paths.length) }));

/**
 * Keeps the files in a folder the user picked, from the next start: each file's current content is written there
 * (no file may be at its path in the folder: none is written over), then, in one transaction, the nodes take the
 * version on disk they describe, the contents in the database are dropped but the one before each file's last change
 * and the thumbnails, and the folder is the choice. The files the folder already has come in on the next start, as
 * from outside
 */
async function useFolder(handle: FileSystemDirectoryHandle, onProgress?: (done: number, total: number) => void) {
  if (disk) throw new Error('The files are already in a folder');
  const target = pickedDisk(handle);
  const files = await storedFiles();
  const taken: string[] = [];
  for (const f of files) if (await target.read(f.path, 0)) taken.push(f.path);
  if (taken.length) throw moveRefused(taken);
  // Each with the version on disk it describes, as the folder's store keeps it (folder-store.ts)
  const nodes: (FileNode & { disk: string })[] = [];
  let done = 0;
  for (const f of files) {
    const content = await dbStore.read(f.node.id, 'current', f.node.mime);
    const version = await target.write(f.path, content ?? '', undefined);
    nodes.push({ ...f.node, disk: version });
    onProgress?.(++done, files.length);
  }
  await db().transaction('rw', db().nodes, db().fileData, db().settings, async () => {
    await db().nodes.bulkPut(nodes);
    await db().fileData.bulkDelete(files.map((f) => `${f.node.id}:current`));
    await db().settings.put({ key: FOLDER_SETTING, value: handle });
  });
}

/**
 * Keeps the files in the browser's database again, from the next start: each file's current content is read from
 * the folder into the database with its node; then the folder is no longer the choice. The files stay in the folder.
 * One too large to open (another program put it there) stays there alone: returns their paths
 */
async function useBrowser(onProgress?: (done: number, total: number) => void): Promise<string[]> {
  if (!disk) return [];
  const folder = await disk.location();
  if (!(await disk.list())) throw new TranslatedError(() => t('files.folderNotAllowed', { folder }));
  const nodes = await active.list();
  const all = nodes.filter((n): n is FileNode => n.kind === 'file');
  const left = all.filter(tooLargeToOpen);
  const files = all.filter((n) => !tooLargeToOpen(n));
  let done = 0;
  for (const node of files) {
    const content = await active.read(node.id, 'current', node.mime);
    const rows = await contentRows(node.id, { current: content ?? '' });
    await db().transaction('rw', db().nodes, db().fileData, async () => {
      await db().fileData.bulkPut(rows);
      await db().nodes.put(node);
    });
    onProgress?.(++done, files.length);
  }
  if (left.length) {
    const ids = left.map((n) => n.id);
    await dbStore.commit([{ op: 'remove', ids }]);
    await (await import('./versions')).dropVersions(ids);
  }
  await db().settings.delete(FOLDER_SETTING);
  const tree = new Tree();
  tree.put(nodes);
  return left.map((n) => tree.pathOf(n.id));
}

/** Where the browser lets the user pick a folder */
export const folderChoice: FolderChoice | null = canPickFolder() ? {
  pick: pickFolder,
  useFolder,
  useBrowser,
  access: () => access,
  onAccess(fn) {
    accessListeners.add(fn);
    return () => accessListeners.delete(fn);
  },
  allow: async () => !!disk && (await disk.allow()),
  picked: () => root
} : null;
