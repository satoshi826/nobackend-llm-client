// Data management (backup, import, delete all)
import * as repo from '../lib/db/repo';
import { exportBackup, importBackup } from '../lib/db/export';
import { fileUsage, leftOutOfBackup } from '../lib/db/files';
import { saveSettings, settings } from './settings';
import { loadConversations } from './conversations';
import { loadFeatureData, loadLaterData } from './lifecycle';
import { stopAll } from './runs';
import { dropTasks } from './tasks';
import { clearAllKeys, LOCAL_KEY_COPY, LOCAL_KEY_DB } from './keys';
import { t } from './messages';
import { keepData } from './keep-data';
import { tellLeftOut } from './tell';
import { forgetStoredData } from './mirror';
import { forgetFolderCopy } from './folder-copy';
import { clearLogs } from '../lib/db/db-log';
import { clearDatabase } from '../lib/db/place';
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

/** Write a backup file, and say which files it leaves out as too large to open */
export async function downloadExport() {
  try {
    const file = await exportBackup(settings.value.backupIncludeImages);
    const ext = file.type === 'application/zip' ? 'zip' : 'json';
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nobackend-llm-client-backup-${new Date().toISOString().slice(0, 10)}.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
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


/** Delete this app's data in this browser (including keys in a same-origin key vault) */
export async function wipeEverything() {
  stopAll();
  dropTasks();
  // Nothing left to tell a loss by, nor to restore
  await forgetStoredData();
  await forgetFolderCopy();
  // Ask the vault to delete first, so keys are removed even if the vault is on another origin
  try {
    await Promise.race([clearAllKeys(), new Promise((r) => setTimeout(r, 3000))]);
  } catch {
    /* Continue even if the vault cannot be reached */
  }
  await repo.wipeAll();
  await clearDatabase(LOCAL_KEY_DB);
  // A same-origin vault's copy of its keys (vault/store.ts), and one left from before the vault moved to its own origin
  localStorage.removeItem(LOCAL_KEY_COPY);
  // Last: the deletes above are noted in them
  clearLogs(databaseName());
  location.reload();
}
