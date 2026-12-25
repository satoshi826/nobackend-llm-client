// Backing up to a folder, where the browser forgets a folder's leave at every start (lib/db/folder-backup.ts): the
// folder the user picked and when the last backup was made, and the backup itself, written on a press, which is what
// asks the browser's leave again. Where a folder is still set as the files' place there (from before, or from a copy
// restored from a folder they were kept in), its files are brought into the app once the user allows it (the Files
// tab asks), and the folder is then the backup folder.
import { signal } from '@preact/signals';
import { folderChoice } from '../lib/db/files';
import { backUpFiles, checkBackupFolder, readBackupFolder, saveBackupFolder, type BackupFolder } from '../lib/db/folder-backup';
import { ownsCopy } from '../lib/db/folder-copy';
import { askLeave, folderLeaveForgotten, pickedDisk } from '../lib/db/picked-folder';
import { formatNumber, TranslatedError } from '../lib/i18n';
import { messageOf } from '../lib/parse';
import { backUpCopy } from './folder-copy';
import { registerDataLoader } from './lifecycle';
import { tellLeftInFolder } from './tell';
import { dataWork, showToast } from './toast';
import { t } from './messages';

/** Where the files are backed up to a folder instead of kept in one: a browser that lets the user pick one, and forgets it */
export const backsUpToFolder = !!folderChoice && folderLeaveForgotten;

/** The backup folder, and when the last backup was made */
export const backupFolder = signal<BackupFolder | null>(null);

/** While a backup is written */
export const backingUp = signal(false);

registerDataLoader(
  async () => {
    if (backsUpToFolder) backupFolder.value = await readBackupFolder();
  },
  { later: true }
);

/** The disk of each folder, made once (it listens to the page) */
const disks = new WeakMap<FileSystemDirectoryHandle, ReturnType<typeof pickedDisk>>();
function diskOf(root: FileSystemDirectoryHandle) {
  let d = disks.get(root);
  if (!d) disks.set(root, (d = pickedDisk(root)));
  return d;
}

async function backUp(b: BackupFolder, whole: boolean) {
  backingUp.value = true;
  try {
    // From the press: the browser asks again for the leave it forgot
    if (!(await askLeave(b.folder))) throw new TranslatedError(() => t('backup.notAllowed', { folder: b.folder.name }));
    await backUpFiles(b.folder, diskOf(b.folder));
    await backUpCopy(b.folder, whole);
    const done = { folder: b.folder, at: Date.now() };
    await saveBackupFolder(done);
    backupFolder.value = done;
  } finally {
    backingUp.value = false;
  }
}

/** Writes what changed since the last backup into the backup folder (from a press) */
export async function backUpNow() {
  const b = backupFolder.peek();
  if (b && !backingUp.peek()) await backUp(b, false);
}

/**
 * Makes a folder the user just picked the backup folder, and backs up into it at once (the picker gave the leave). One
 * that holds this database's copy is an earlier backup folder; any other is refused when it has a file at one of the
 * files' paths
 */
export async function useBackupFolder(folder: FileSystemDirectoryHandle) {
  if (backingUp.peek()) return;
  if (!(await ownsCopy(folder))) await checkBackupFolder(folder, diskOf(folder));
  await backUp({ folder, at: null }, true);
}

// ---- A folder still set as the files' place ----
let bringing = false;

/** Brings the files of a folder still set as their place into the app once the app may use it, then reloads */
export function watchFolderBackup() {
  const choice = folderChoice;
  if (!backsUpToFolder || !choice) return;
  choice.onAccess((a) => {
    const folder = choice.picked();
    if (a !== 'allowed' || !folder || bringing) return;
    bringing = true;
    const progress = (done: string, total: string) => (dataWork.value = t('backup.bringing', { folder: folder.name, done, total }));
    progress('0', '…');
    void choice
      .useBrowser((done, total) => progress(formatNumber(done), formatNumber(total)))
      .then(async (left) => {
        await saveBackupFolder({ folder, at: null });
        tellLeftInFolder(folder.name, left);
      })
      .then(() => location.reload())
      .catch((e: unknown) => {
        bringing = false;
        dataWork.value = '';
        showToast(t('backup.bringFailed', { message: messageOf(e) }), 'error');
      });
  });
}
