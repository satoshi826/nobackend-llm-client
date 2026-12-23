// Where the files are kept, where the browser lets the user choose (lib/db/file-store.web.ts): this browser, or a
// folder they pick. Moving them either way (components/data-folder.ts) writes them over now and takes effect with a
// reload. A picked folder needs the user's leave once per visit (an installed app keeps it): until given, the Files
// tab asks for it.
import { signal } from '@preact/signals';
import { folderChoice } from '../../../../lib/db/files';
import type { FolderAccess } from '../../../../lib/db/file-store';
import { showToast } from '../../../../state/toast';
import { t } from '../../messages';

export { folderChoice };
export { canKeepInFolder, moveToBrowser, moveToFolder, moving } from '../../../../components/data-folder';
export { backsUpToFolder } from '../../../../state/folder-backup';

/** Whether the app may use the picked folder now */
export const folderAccess = signal<FolderAccess>(folderChoice?.access() ?? 'none');
folderChoice?.onAccess((a) => (folderAccess.value = a));

/** Asks the browser for leave to use the picked folder (from a click) */
export async function allowFolder() {
  if (!(await folderChoice?.allow())) showToast(t('where.notAllowed'), 'error');
}
