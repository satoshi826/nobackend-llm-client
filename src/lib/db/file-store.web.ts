// The file store of the web: the browser's database (file-store.db.ts), or a folder the user picked (folder-store.ts
// over picked-folder.ts), as chosen in Settings → Files. The choice is the folder's handle, kept in the settings table
// and read when the files are first listed; moving the files from one to the other is done here, then takes effect
// with a reload. With a passphrase, the folder's files are not encrypted: only the nodes and the contents kept in the
// database are.
import { db, type FileData, type NodeRecord } from './schema';
import { currentDataKey, seal } from './sealed';
import { contentRows } from './contents';
import { dbStore } from './file-store.db';
import { folderStore } from './folder-store';
import { canPickFolder, pickedDisk, pickFolder } from './picked-folder';
import type { FolderAccess, FolderChoice } from './file-store';
import { formatNumber, TranslatedError } from '../i18n';
import { t } from './messages';
import { Tree } from '../vfs/tree';
import type { Store } from '../vfs/store';
import type { FileNode, Node } from '../vfs/types';

/** The setting that holds the picked folder's handle (none: the browser's database); of this browser only, so not in backups */
const FOLDER_SETTING = 'here:filesFolder';

let active: Store = dbStore;
let disk: ReturnType<typeof pickedDisk> | null = null;
let access: FolderAccess = 'none';
const accessListeners = new Set<(a: FolderAccess) => void>();
let chosen: Promise<void> | null = null;

const readHandle = async () => ((await db().settings.get(FOLDER_SETTING))?.value as FileSystemDirectoryHandle | undefined) ?? null;

function setAccess(a: FolderAccess) {
  access = a;
  for (const fn of accessListeners) fn(a);
}

async function choose() {
  const handle = await readHandle();
  if (!handle) return;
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
  },
  reseal: (from, to, onProgress) => active.reseal!(from, to, onProgress)
};

/** The files with their paths, as the database keeps them */
async function storedFiles(): Promise<{ node: FileNode; path: string }[]> {
  const nodes = await dbStore.list();
  const tree = new Tree();
  tree.put(nodes);
  return nodes.filter((n): n is FileNode => n.kind === 'file').map((node) => ({ node, path: tree.pathOf(node.id) }));
}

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
  const key = currentDataKey();
  const nodes: NodeRecord[] = [];
  let done = 0;
  for (const f of files) {
    const content = await dbStore.read(f.node.id, 'current', f.node.mime);
    const version = await target.write(f.path, content ?? '', undefined);
    nodes.push(await seal('nodes', { ...f.node, disk: version } as Node, key));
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
 * the folder into the database with its node; then the folder is no longer the choice. The files stay in the folder
 */
async function useBrowser(onProgress?: (done: number, total: number) => void) {
  if (!disk) return;
  const folder = await disk.location();
  if (!(await disk.list())) throw new TranslatedError(() => t('files.folderNotAllowed', { folder }));
  const key = currentDataKey();
  const files = (await active.list()).filter((n): n is FileNode => n.kind === 'file');
  let done = 0;
  for (const node of files) {
    const content = await active.read(node.id, 'current', node.mime);
    const rows: FileData[] = await contentRows(node.id, { current: content ?? '' }, key);
    const rec = await seal('nodes', node, key);
    await db().transaction('rw', db().nodes, db().fileData, async () => {
      await db().fileData.bulkPut(rows);
      await db().nodes.put(rec);
    });
    onProgress?.(++done, files.length);
  }
  await db().settings.delete(FOLDER_SETTING);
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
  allow: async () => !!disk && (await disk.allow())
} : null;
