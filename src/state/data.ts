// Data management (backup, import, delete all)
import * as repo from '../lib/db/repo';
import { exportBackup, importBackup } from '../lib/db/export';
import { removeBackups, zipOnDisk } from '../lib/db/backup-disk';
import { fileUsage, leftOutOfBackup } from '../lib/db/files';
import { saveSettings, settings } from './settings';
import { loadConversations } from './conversations';
import { loadFeatureData, loadLaterData } from './lifecycle';
import { stopAll } from './runs';
import { dropTasks } from './tasks';
import { clearAllKeys } from './keys';
import { t } from './messages';
import { keepData } from './keep-data';
import { tellLeft, tellLeftOut } from './tell';
import { forgetFetchPage } from './fetch-page';
import { forgetStoredData } from './mirror';
import { forgetFolderCopy } from './folder-copy';
import { dropShared } from '../lib/shared';
import { clearLogs } from '../lib/db/db-log';
import { databaseName } from '../lib/db/schema';

export type { StorageBreakdown } from '../lib/db/storage-usage';
/** What each kind of data takes in this browser's storage */
export { storageBreakdown } from '../lib/db/storage-usage';
/** How many files other than text are kept, and their bytes (they make backups large) */
export const binaryUsage = () => fileUsage(false);

/** The browser could not hold the data (out of memory, or its Blob storage is full) */
function outOfMemory(e: unknown): boolean {
  return e instanceof RangeError || (e instanceof DOMException && ['NotReadableError', 'QuotaExceededError', 'DataCloneError'].includes(e.name));
}

/**
 * The backup, and what removes it from the disk once it is saved. Where its zip cannot be written there (an older
 * Safari, too little room), it is made of the files' Blobs as they are stored
 */
async function makeBackup(): Promise<{ file: Blob; remove?: () => Promise<void> }> {
  const binary = settings.value.backupIncludeImages;
  let disk: Awaited<ReturnType<typeof zipOnDisk>> | undefined;
  try {
    return { file: await exportBackup(binary, async () => (disk = await zipOnDisk())), remove: disk?.remove };
  } catch {
    await disk?.remove();
    return { file: await exportBackup(binary) };
  }
}

/** Write a backup file, and say which files it leaves out as too large to open */
export async function downloadExport() {
  try {
    const { file, remove } = await makeBackup();
    const ext = file.type === 'application/zip' ? 'zip' : 'json';
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nobackend-llm-client-backup-${new Date().toISOString().slice(0, 10)}.${ext}`;
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      void remove?.();
    }, 60_000);
  } catch (e) {
    throw outOfMemory(e) ? new Error(t('data.exportTooLarge')) : e;
  }
  await saveSettings({ lastBackupAt: Date.now() });
  tellLeftOut(await leftOutOfBackup(settings.value.backupIncludeImages));
}

export async function importFromFile(file: File) {
  let r;
  try {
    r = await importBackup(file);
  } catch (e) {
    throw outOfMemory(e) ? new Error(t('data.importTooLarge')) : e;
  }
  // Search reads the messages again, the imported ones with them
  repo.clearSearchCache();
  await loadConversations();
  await loadFeatureData();
  await loadLaterData();
  void keepData();
  return r;
}


/** Whether a deletion went through (one that says nothing did when it does not fail) */
const went = (deletion: Promise<boolean | void>): Promise<boolean> => deletion.then((gone) => gone !== false, () => false);

/** Delete this app's data in this browser, API keys too. What cannot be deleted does not keep the rest: it is told after the reload */
export async function wipeEverything() {
  stopAll();
  dropTasks();
  // Nothing left to tell a loss by, nor to restore
  const copies = await went(forgetStoredData());
  const copy = await forgetFolderCopy();
  const keys = await went(clearAllKeys());
  const rows = await went(repo.wipeAll());
  const backups = await went(removeBackups());
  const shared = await went(dropShared());
  const fetchPage = await went(forgetFetchPage());
  // Last: the deletes above are noted in them
  clearLogs(databaseName());
  tellLeft({ data: !(copies && backups && rows && shared && fetchPage), keys: !keys, copy });
  location.reload();
}
