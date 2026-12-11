// The trash as the Files tab shows it (Recently deleted): the files deleted from the Files tab or by a model, kept
// TRASH_DAYS (lib/db/trash.ts). What stayed longer is purged when the data loads and each time the trash is read; the
// answers that showed a purged file keep an empty slot from then on.
import { effect, signal } from '@preact/signals';
import { expiredTrash, listTrash, purgeTrash, type TrashEntry } from '../../../lib/db/trash';
import { restoreFile } from '../../../lib/db/files';
import type { FileEntry } from '../../../lib/db/catalog';
import { emptySlots } from '../../../state/media';
import { registerDataLoader } from '../../../state/lifecycle';
import { filesVersion } from '../../../state/stored';

/** The files in the trash, the most recently deleted first (null until first read) */
export const trashList = signal<TrashEntry[] | null>(null);

/** Delete files in the trash for good: the answers that showed them keep an empty slot */
async function purge(ids: string[]) {
  if (ids.length) await emptySlots(await purgeTrash(ids));
}

/** Read the trash again, after purging what stayed longer than TRASH_DAYS */
export async function refreshTrash(): Promise<void> {
  await purge(await expiredTrash());
  trashList.value = await listTrash();
}

/** Put files back where they were (a free name next to a path taken since), with their ids; the files as they are now */
export async function restoreTrashed(ids: readonly string[]): Promise<FileEntry[]> {
  const out: FileEntry[] = [];
  for (const id of ids) {
    const f = await restoreFile(id);
    if (f) out.push(f);
  }
  await refreshTrash();
  return out;
}

/** Delete files in the trash for good (the caller asks first) */
export async function deleteForGood(ids: string[]): Promise<void> {
  await purge(ids);
  await refreshTrash();
}

/** Delete every file in the trash for good (the caller asks first) */
export async function emptyTrash(): Promise<void> {
  await deleteForGood((await listTrash()).map((e) => e.id));
}

// A list read follows deletions and restores, whoever made them
effect(() => {
  void filesVersion.value;
  if (trashList.peek()) void refreshTrash();
});

registerDataLoader(refreshTrash, { later: true });
