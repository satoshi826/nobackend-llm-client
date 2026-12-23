// What goes with files that are deleted: the input boxes they waited in, and the answers that showed one gone for good
import type { FileEntry } from '../../../lib/db/catalog';
import { changeDrafts } from '../../../state/drafts';
import { emptySlots, filesDeleted } from '../../../state/media';
import { keepPointed } from './pointed';

/**
 * After files were deleted with other changes (a command line of the shell): as the Files tab's deleting does once they
 * are gone. forGood: they keep no trash (a temporary chat's), so the answers that showed one keep an empty slot now
 */
export async function deletedFiles(files: readonly FileEntry[], forGood: boolean) {
  if (forGood) await emptySlots(files);
  const ids = files.map((f) => f.id);
  filesDeleted(ids);
  letGo(ids);
}

/** Deleted files leave every input box they were attached or pointed at in */
export function letGo(ids: readonly string[]) {
  changeDrafts((d) => (d.attachments.some((a) => ids.includes(a.fileId)) ? { ...d, attachments: d.attachments.filter((a) => !ids.includes(a.fileId)) } : d));
  for (const id of ids) keepPointed(id, () => false);
}
