// Keeping the files, and with them a copy of the data, in a folder the user picks (lib/db/file-store.web.ts,
// state/folder-copy.ts): moving the files there and back (Settings → Files, Settings → Privacy and data, the note
// that the data is at risk), or, where the browser forgets the folder's leave, picking the folder backed up to
// (state/folder-backup.ts); and bringing the data back from a folder's copy (the notice of a database found empty,
// Settings → Privacy and data, and a folder holding a copy picked for the files or for backups), each once the user
// confirms
import { signal } from '@preact/signals';
import { folderChoice } from '../lib/db/files';
import { formatNumber } from '../lib/i18n';
import { messageOf } from '../lib/parse';
import { holdsCopy, restoreFolderCopy } from '../state/folder-copy';
import { backsUpToFolder, useBackupFolder } from '../state/folder-backup';
import { ownsCopy } from '../lib/db/folder-copy';
import { tellLeftInFolder } from '../state/tell';
import { dataWork, showToast } from '../state/toast';
import { askConfirm } from './ConfirmDialog';
import { t } from './messages';

/** Where the browser lets the user pick a folder */
export const canPickFolder = !!folderChoice;

/** Where the files can be kept in a folder: the browser lets the user pick one, and keeps the leave to use it */
export const canKeepInFolder = canPickFolder && !backsUpToFolder;

/** While the files are being moved: how far it got (null when not moving) */
export const moving = signal<string | null>(null);

const progress = (done: number, total: number) => (moving.value = t('where.moving', { done: formatNumber(done), total: formatNumber(total) }));

async function move(run: () => Promise<void>) {
  moving.value = t('where.moving', { done: '0', total: '…' });
  try {
    await run();
    location.reload();
  } catch (e) {
    moving.value = null;
    showToast(t('where.moveFailed', { message: messageOf(e) }), 'error');
  }
}

/**
 * Asks for a folder, then, once the user confirms, moves the files there. A folder that holds a copy of the data (of
 * this browser before it lost its data, or of another) offers to bring that back instead: only one database writes it
 */
export async function moveToFolder() {
  const choice = folderChoice;
  if (!choice) return;
  const handle = await choice.pick().catch((e: unknown) => {
    showToast(t('where.moveFailed', { message: messageOf(e) }), 'error');
    return null;
  });
  if (!handle || (await restoreFromFolder(handle))) return;
  const ok = await askConfirm({ title: t('where.toFolderTitle'), message: t('where.toFolderText', { folder: handle.name }), confirmLabel: t('where.toFolder') });
  if (ok) await move(() => choice.useFolder(handle, progress));
}

/** Once the user confirms, moves the files back into this browser (the folder keeps its files) */
export async function moveToBrowser(folder: string) {
  const choice = folderChoice;
  if (!choice) return;
  const ok = await askConfirm({ title: t('where.toBrowserTitle'), message: t('where.toBrowserText', { folder }), confirmLabel: t('where.toBrowser') });
  if (ok) await move(async () => tellLeftInFolder(folder, await choice.useBrowser(progress)));
}

/**
 * Asks for a folder (unless given one), and, once the user confirms, puts its copy in place of the data here and
 * reloads. Returns false when there was nothing to do (cancelled, or no copy in a folder given)
 */
export async function restoreFromFolder(given?: FileSystemDirectoryHandle): Promise<boolean> {
  const root = given ?? (await folderChoice?.pick().catch(() => null));
  if (!root) return false;
  if (!(await holdsCopy(root))) {
    if (!given) showToast(t('copy.none', { folder: root.name }), 'error');
    return false;
  }
  const ok = await askConfirm({ title: t('copy.restoreTitle'), message: t('copy.restoreText', { folder: root.name }), confirmLabel: t('app.restoreFolder') });
  if (!ok) return true;
  dataWork.value = t('copy.restoring', { done: '0', total: '…' });
  try {
    await restoreFolderCopy(root, { onProgress: (done, total) => (dataWork.value = t('copy.restoring', { done: formatNumber(done), total: formatNumber(total) })) });
  } catch (e) {
    dataWork.value = '';
    showToast(t('app.restoreHeldFailed', { message: messageOf(e) }), 'error');
  }
  return true;
}

/**
 * Asks for a folder to back up to, and backs up into it. A folder that holds another database's copy offers to bring
 * that back instead
 */
export async function chooseBackupFolder() {
  const handle = await folderChoice?.pick().catch((e: unknown) => {
    showToast(t('backup.failed', { message: messageOf(e) }), 'error');
    return null;
  });
  if (!handle) return;
  if ((await holdsCopy(handle)) && !(await ownsCopy(handle))) {
    await restoreFromFolder(handle);
    return;
  }
  await runBackup(() => useBackupFolder(handle));
}

/** Runs a backup, and says how it went */
export async function runBackup(run: () => Promise<void>) {
  try {
    await run();
    showToast(t('backup.done'));
  } catch (e) {
    showToast(t('backup.failed', { message: messageOf(e) }), 'error');
  }
}
