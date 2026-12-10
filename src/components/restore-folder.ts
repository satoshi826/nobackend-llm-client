// Bringing the data back from the copy in a folder (state/folder-copy.ts), from the notice of a database found empty,
// Settings → Privacy and data, and when the user picks, for the files, a folder that holds a copy: the folder is
// picked (or given), and the user confirms putting its copy in place of what this browser holds
import { folderChoice } from '../lib/db/files';
import { formatNumber } from '../lib/i18n';
import { holdsCopy, restoreFolderCopy } from '../state/folder-copy';
import { dataWork } from '../state/lock';
import { showToast } from '../state/ui';
import { askConfirm } from './ConfirmDialog';
import { t } from './messages';

/** Where the browser lets the user pick a folder */
export const canRestoreFromFolder = !!folderChoice;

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
    showToast(t('app.restoreHeldFailed', { message: (e as Error).message }), 'error');
  }
  return true;
}
