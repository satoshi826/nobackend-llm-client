// Where the files are kept, where the browser lets the user choose (lib/db/file-store.web.ts): this browser, or a
// folder they pick. Moving them either way writes them over now and takes effect with a reload. A picked folder needs
// the user's leave once per visit (an installed app keeps it): until given, the Files tab asks for it.
import { signal } from '@preact/signals';
import { folderChoice } from '../../../lib/db/files';
import type { FolderAccess } from '../../../lib/db/file-store';
import { askConfirm } from '../../../components/ConfirmDialog';
import { restoreFromFolder } from '../../../components/restore-folder';
import { showToast } from '../../../state/ui';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';

export { folderChoice };

/** Whether the app may use the picked folder now */
export const folderAccess = signal<FolderAccess>(folderChoice?.access() ?? 'none');
folderChoice?.onAccess((a) => (folderAccess.value = a));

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
    showToast(t('where.moveFailed', { message: (e as Error).message }), 'error');
  }
}

/**
 * Asks for a folder, then, once the user confirms, moves the files there. A folder that holds a copy of the data (of
 * this browser before it lost its data, or of another) offers to bring that back instead: only one database writes it
 */
export async function moveToFolder() {
  if (!folderChoice) return;
  const handle = await folderChoice.pick().catch((e: unknown) => {
    showToast(t('where.moveFailed', { message: (e as Error).message }), 'error');
    return null;
  });
  if (!handle || (await restoreFromFolder(handle))) return;
  const ok = await askConfirm({ title: t('where.toFolderTitle'), message: t('where.toFolderText', { folder: handle.name }), confirmLabel: t('where.toFolder') });
  if (ok) await move(() => folderChoice!.useFolder(handle, progress));
}

/** Once the user confirms, moves the files back into this browser (the folder keeps its files) */
export async function moveToBrowser(folder: string) {
  if (!folderChoice) return;
  const ok = await askConfirm({ title: t('where.toBrowserTitle'), message: t('where.toBrowserText', { folder }), confirmLabel: t('where.toBrowser') });
  if (ok) await move(() => folderChoice!.useBrowser(progress));
}

/** Asks the browser for leave to use the picked folder (from a click) */
export async function allowFolder() {
  if (!(await folderChoice?.allow())) showToast(t('where.notAllowed'), 'error');
}
