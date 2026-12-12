// The copy of the data kept in the folder the files are kept in (lib/db/folder-copy.ts). Written in the tab that uses
// the data, a few seconds after the data changes and when the page is hidden, while the app may use the folder; the
// groups not yet written are kept in localStorage, so neither a reload nor a folder waiting for the user's leave loses
// one; where the folder is a backup (state/folder-backup.ts), they wait for the next backup. Brought back from the
// screen shown when the browser deleted the data while the app was open, the notice of a database found empty,
// Settings → Privacy and data, and when the user picks a folder holding a copy for the files or for backups.
import { messageOf, stringsOf } from '../lib/parse';
import { signal } from '@preact/signals';
import { onTableWrite } from '../lib/db/changes';
import { folderChoice } from '../lib/db/files';
import { groupOf, readCopy, readCopyInfo, removeCopy, restoreCopy, writeCopy } from '../lib/db/folder-copy';
import { readStored, writeStored } from '../lib/db/mirror';
import { askLeave, folderLeaveForgotten } from '../lib/db/picked-folder';
import { db } from '../lib/db/schema';
import { currentDataKey, setDataKey } from '../lib/db/sealed';
import { importDataKey } from '../lib/crypto/data';
import { noteError } from '../lib/error-log';
import { TranslatedError } from '../lib/i18n';
import { vault } from '../lib/vault/client';
import { registerDataLoader } from './lifecycle';
import { dataLock } from './lock';
import { tabState } from './tab';
import { t } from './messages';

/** How the copy stands, for Settings: when it was last written, or that another browser writes it */
export type CopyState = { at: number } | 'other' | null;
export const copyState = signal<CopyState>(null);

const WAIT_MS = 2000;
const PENDING = 'copyPending';
const pending = new Set(stringsOf(readStored(PENDING)));
let all = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let writing: Promise<void> = Promise.resolve();
let loaded = false;
let stopped = false;

function keepPending() {
  try {
    writeStored(PENDING, pending.size ? [...pending] : null);
  } catch {
    /* no localStorage: kept in memory only */
  }
}

function later() {
  timer ??= setTimeout(() => void flush(), WAIT_MS);
}

/** Writes what changed, once the data has been still for a moment */
export function watchFolderCopy() {
  if (!folderChoice) return;
  onTableWrite((table, rows) => {
    if (stopped) return;
    if (rows === null) all = true;
    else {
      const before = pending.size;
      for (const row of rows) {
        const g = groupOf(table, row);
        if (g) pending.add(g);
      }
      // Kept only when a group is added: a reply streaming into one message adds none
      if (pending.size !== before) keepPending();
    }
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
    const groups = [...pending];
    const whole = all;
    // Nothing to write, once the copy was found (or written whole) at start
    if (!whole && !groups.length && copyState.value) return;
    pending.clear();
    all = false;
    try {
      const r = await writeCopy(root, whole ? 'all' : groups);
      copyState.value = r;
      keepPending();
    } catch (e) {
      for (const g of groups) pending.add(g);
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
  const groups = [...pending];
  const wasAll = all;
  pending.clear();
  all = false;
  try {
    await writeCopy(root, whole || wasAll ? 'all' : groups, true);
    keepPending();
  } catch (e) {
    for (const g of groups) pending.add(g);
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

/** All data is being deleted: so is the copy (the folder keeps the user's files) */
export async function forgetFolderCopy() {
  stopFolderCopy();
  pending.clear();
  keepPending();
  const root = folderChoice?.picked();
  if (root && folderChoice?.access() === 'allowed') await removeCopy(root).catch(() => {});
}

// ---- Bringing it back ----
/** Whether a folder holds a copy */
export async function holdsCopy(root: FileSystemDirectoryHandle): Promise<boolean> {
  return !!(await readCopyInfo(root));
}

/** The folder the files are kept in: after the browser deleted the data while the app was open, its copy can come back */
export const pickedFolder = () => folderChoice?.picked() ?? null;

/**
 * Puts the copy a folder holds in place of the data in this browser, then reloads. An encrypted copy opens with the
 * data key the vault unwraps: the passphrase it was made with, set and unlocked here. held: the browser deleted the
 * data while the app was open, and the copy opens with the data key this page still holds; its rows are then stored
 * plain, as the wrapped data key was deleted with the data
 */
export async function restoreFolderCopy(root: FileSystemDirectoryHandle, o: { held?: boolean; onProgress?: (done: number, total: number) => void } = {}) {
  // From a click: a browser that dropped its leave to use the folder with the data asks for it again
  if (!(await askLeave(root))) throw new TranslatedError(() => t('copy.notAllowed', { folder: root.name }));
  const copy = await readCopy(root, o.onProgress);
  if (!copy) throw new TranslatedError(() => t('copy.none', { folder: root.name }));
  let from = null;
  if (o.held) {
    from = currentDataKey();
    setDataKey(null);
    await db().open();
  } else if (copy.wrapped) {
    if (dataLock.value !== 'unlocked') throw new TranslatedError(() => t('copy.sealed'));
    from = await importDataKey(await vault.dataKey('unwrap-data-key', copy.wrapped));
  }
  stopFolderCopy();
  // Where the folder is a backup, the files come back with the copy (it holds their contents); one of a folder the files
  // were kept in leaves that folder set as their place, to be brought into the app (state/folder-backup.ts)
  await restoreCopy(root, copy, from, folderLeaveForgotten && copy.backup ? 'backup' : 'files', o.onProgress);
  pending.clear();
  keepPending();
  try {
    writeStored('lost', null);
  } catch {
    /* no localStorage */
  }
  location.reload();
}
