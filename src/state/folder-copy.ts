// The copy of the data kept in the folder the files are kept in (lib/db/folder-copy.ts). Written in the tab that uses
// the data, a few seconds after the data changes and when the page is hidden, while the app may use the folder; the
// groups not yet written are kept in localStorage, so neither a reload nor a folder waiting for the user's leave loses
// one; where the folder is a backup (state/folder-backup.ts), they wait for the next backup. Brought back from the
// screen shown when the browser deleted the data while the app was open, the notice of a database found empty,
// Settings → Privacy and data, and when the user picks a folder holding a copy for the files or for backups.
import { inTime } from '../lib/in-time';
import { messageOf } from '../lib/parse';
import { signal } from '@preact/signals';
import { onTableWrite } from '../lib/db/changes';
import { folderChoice } from '../lib/db/files';
import { COPY_DIR, groupOf, readCopy, readCopyInfo, removeCopy, restoreCopy, writeCopy } from '../lib/db/folder-copy';
import { writeStored } from '../lib/db/mirror';
import { askLeave, folderLeaveForgotten } from '../lib/db/picked-folder';
import { placeDatabase } from '../lib/db/place';
import { databaseName, db } from '../lib/db/schema';
import { noteError } from '../lib/error-log';
import { TranslatedError } from '../lib/i18n';
import { registerDataLoader } from './lifecycle';
import { tabState } from './tab';
import { unwrittenNames } from './unwritten';
import { t } from './messages';

/** How the copy stands, for Settings: when it was last written, or that another browser writes it */
export type CopyState = { at: number } | 'other' | null;
export const copyState = signal<CopyState>(null);

const WAIT_MS = 2000;
/** The groups not written yet */
const pending = unwrittenNames('copyPending');
let all = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let writing: Promise<void> = Promise.resolve();
let loaded = false;
let stopped = false;

function later() {
  timer ??= setTimeout(() => void flush(), WAIT_MS);
}

/** Writes what changed, once the data has been still for a moment */
export function watchFolderCopy() {
  if (!folderChoice) return;
  onTableWrite((table, rows) => {
    if (stopped) return;
    if (rows === null) all = true;
    else pending.add(rows.flatMap((row) => groupOf(table, row) ?? []));
    later();
  });
  folderChoice.onAccess((a) => {
    if (a === 'allowed') void flush();
  });
  addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && timer !== undefined) void flush();
  });
}

function flush(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  writing = writing.then(async () => {
    const root = folderChoice?.picked();
    if (stopped || !loaded || !root || folderChoice?.access() !== 'allowed' || tabState.peek() !== 'active') return;
    const groups = pending.waiting();
    const whole = all;
    // Nothing to write, once the copy was found (or written whole) at start
    if (!whole && !groups.length && copyState.value) return;
    all = false;
    try {
      copyState.value = await pending.write(groups, () => writeCopy(root, whole ? 'all' : groups));
    } catch (e) {
      all ||= whole;
      noteError({ source: 'folder-copy', message: messageOf(e) });
    }
  });
  return writing;
}

// At start, once the data can be read: what is pending, or the whole copy when the folder holds none
registerDataLoader(
  async () => {
    loaded = true;
    await flush();
  },
  { later: true }
);

/** A backup writes the copy into its folder: the groups changed since the last one, or all of them (whole) */
export async function backUpCopy(root: FileSystemDirectoryHandle, whole: boolean) {
  const groups = pending.waiting();
  const wasAll = all;
  all = false;
  try {
    await pending.write(groups, () => writeCopy(root, whole || wasAll ? 'all' : groups, true));
  } catch (e) {
    all ||= wasAll;
    throw e;
  }
}

/** Another browser wrote the copy: this one writes it whole from now on */
export async function takeOverCopy() {
  const root = folderChoice?.picked();
  if (!root) return;
  copyState.value = await writeCopy(root, 'all', true);
}

/** The browser deleted the data while the app was open: nothing more is written from what this page holds */
export function stopFolderCopy() {
  stopped = true;
  clearTimeout(timer);
}

/** The longest a folder whose disk does not answer holds up the deletion of the rest */
const FORGET_MS = 10_000;

/**
 * All data is being deleted: so is the copy (the folder keeps the user's files)
 * @returns where a copy may be left (the picked folder's name, and the copy's in it): the app may not use the folder now, or could not delete it
 */
export async function forgetFolderCopy(): Promise<{ folder: string; name: string } | null> {
  stopFolderCopy();
  const root = folderChoice?.picked();
  let gone = !root;
  // One being written would put back what is removed here
  if (root && folderChoice?.access() === 'allowed')
    gone = await inTime(writing.then(() => removeCopy(root)), FORGET_MS).then(
      () => true,
      () => false
    );
  pending.clear();
  return root && !gone ? { folder: root.name, name: COPY_DIR } : null;
}

// ---- Bringing it back ----
/** Whether a folder holds a copy */
export async function holdsCopy(root: FileSystemDirectoryHandle): Promise<boolean> {
  return !!(await readCopyInfo(root));
}

/** The folder the files are kept in: after the browser deleted the data while the app was open, its copy can come back */
export const pickedFolder = () => folderChoice?.picked() ?? null;

/**
 * Puts the copy a folder holds in place of the data in this browser, then reloads. held: the browser deleted the data
 * while the app was open, so the database is opened again first
 */
export async function restoreFolderCopy(root: FileSystemDirectoryHandle, o: { held?: boolean; onProgress?: (done: number, total: number) => void } = {}) {
  // From a click: a browser that dropped its leave to use the folder with the data asks for it again
  if (!(await askLeave(root))) throw new TranslatedError(() => t('copy.notAllowed', { folder: root.name }));
  const copy = await readCopy(root, o.onProgress);
  if (!copy) throw new TranslatedError(() => t('copy.none', { folder: root.name }));
  if (o.held) {
    // Its bucket went with the data
    await placeDatabase(databaseName());
    await db().open();
  }
  stopFolderCopy();
  // Where the folder is a backup, the files come back with the copy (it holds their contents); one of a folder the files
  // were kept in leaves that folder set as their place, to be brought into the app (state/folder-backup.ts)
  await restoreCopy(root, copy, folderLeaveForgotten && copy.backup ? 'backup' : 'files');
  pending.clear();
  try {
    writeStored('lost', null);
  } catch {
    /* no localStorage */
  }
  location.reload();
}
