// What the user does to folders and files: new folders, moving, renaming, deleting, editing, downloading
import * as fdb from '../../../lib/db/files';
import { moveFolder } from '../../../lib/db/paths';
import { isTemporary, withTakenPaths, type FileEntry } from '../../../lib/db/catalog';
import { TRASH_DAYS } from '../../../lib/db/trash';
import { baseName, checkNames, cleanFileName, cleanFolderName, extOf, fitPath, folderOf, freeFolder, freePath, isInside, textMimeFromName, pathFree, pathKey } from '../../../lib/paths';
import { downloadStored, emptySlots, removeFiles } from '../../../state/media';
import { updateConversation } from '../../../state/conversations';
import { currentConv, showChat, startNewChat } from '../../../state/screen/open';
import { showToast } from '../../../state/ui';
import { dropFromPreview } from '../../../state/preview';
import { t } from '../messages';
import { changeDrafts } from '../../../state/drafts';
import { keepPointed } from './pointed';
import { fileList, folderList, refreshFiles } from './lists';
import { filerFolder, openFolder } from './navigation';
import { formatNumber, TranslatedError } from '../../../lib/i18n';
import { messageOf } from '../../../lib/parse';

/**
 * The path `make` gives, when its names are ones every disk takes and it fits (pathFits); else undefined, after a
 * toast asking for another name, or a shorter one
 */
function fitting(make: () => string): string | undefined {
  try {
    return fitPath(make());
  } catch (e) {
    if (!(e instanceof TranslatedError)) throw e;
    showToast(e.message, 'error');
    return undefined;
  }
}

/**
 * Make a new folder in `parent` (kept, empty, to drop or move things into): its path ('a/b/'), or undefined (after a
 * toast) when that name is in use, is not one every disk takes, or is too deep or too long
 */
export async function createFolder(parent: string, raw: string): Promise<string | undefined> {
  const path = fitting(() => {
    checkNames(raw);
    return parent + cleanFolderName(raw);
  });
  if (!path || path === parent) return undefined;
  return withTakenPaths(async (space) => {
    if (freeFolder(path, space) !== path) {
      showToast(t('folder.exists', { name: path }), 'error');
      return undefined;
    }
    await fdb.makeFolder(path);
    return path;
  });
}

/**
 * Rename or move a folder: its entry changes, and everything inside it follows (the chats working in it keep it). False
 * (after a toast) when the new place is not free, a name is not one every disk takes, or a path it would give is too
 * deep or too long. A change of case alone is a rename too
 */
export async function renameFolder(from: string, raw: string): Promise<boolean> {
  const to = fitting(() => {
    checkNames(raw);
    return cleanFolderName(raw);
  });
  if (!to || to === from) return false;
  // Into itself, it would never end
  if (pathKey(to) !== pathKey(from) && isInside(to, from)) {
    showToast(t('folder.intoItself'), 'error');
    return false;
  }
  let ok: boolean;
  try {
    ok = await withTakenPaths(() => moveFolder(from, to));
  } catch (e) {
    if (!(e instanceof TranslatedError)) throw e;
    showToast(e.message, 'error');
    return false;
  }
  if (!ok) {
    showToast(t('folder.taken', { name: to }), 'error');
    return false;
  }
  if (filerFolder.value && isInside(filerFolder.value, from)) openFolder(to + filerFolder.value.slice(from.length));
  return true;
}

/**
 * Move files into `folder` ('' is the top), keeping their names; a name already there gets a number. One whose path
 * there would be too deep or too long stays (after a toast)
 */
export async function moveItems(ids: string[], folder: string) {
  await withTakenPaths(async (space) => {
    for (const id of ids) {
      // Read inside the queue: what is saved now, not what was listed
      const f = await fdb.getFile(id);
      if (!f) continue;
      const path = fitting(() => freePath(folder + baseName(f.path), space, id));
      if (path && f.path !== path) await fdb.putFile({ ...f, path });
    }
  });
}

/** A folder as the file manager lists it: its path ('a/b/') and its name */
export interface FolderRef {
  path: string;
  name: string;
}

/**
 * Move folders (with all they hold) and files into `target`. A folder never goes into itself, and one already right
 * in the target stays
 */
export async function moveEntries(folders: FolderRef[], ids: string[], target: string) {
  for (const f of folders) if (!isInside(target, f.path) && pathKey(folderOf(f.path.slice(0, -1))) !== pathKey(target)) await renameFolder(f.path, target + f.name);
  if (ids.length) await moveItems(ids, target);
}

/** What deleting goes through with: the folders chosen, and every file chosen or inside them */
export interface Removal {
  folders: string[];
  ids: string[];
}

/** What deleting these takes: a folder goes with everything inside it */
export function planRemoval(folders: string[], ids: string[]): Removal {
  const inFolders = (path: string) => folders.some((f) => isInside(path, f));
  return { folders, ids: [...new Set([...ids, ...(fileList.value ?? []).filter((f) => inFolders(f.path)).map((f) => f.id)])] };
}

/**
 * Delete what a removal takes (asked first by the caller), as deleteFiles does, its folders too; the open folder,
 * when it went, gives way to its parent
 */
export async function removeEntries(r: Removal) {
  const done = await leaveLists(r.ids, r.folders, async () => {
    if (r.ids.length) await removeFiles(r.ids);
    await fdb.removeFolders(r.folders);
  });
  if (!done) return;
  letGo(r.ids);
  const open = filerFolder.value;
  if (open && r.folders.some((f) => isInside(open, f))) openFolder(folderOf(open.slice(0, -1)) || null);
}

/** Rename a file (its name in its folder); false (after a toast) when that path is in use */
export async function renameItem(it: { id: string; path: string }, raw: string): Promise<boolean> {
  return renameFile(it.id, folderOf(it.path) + raw);
}

/** Start a new chat whose working folder is `folder`, so its model works on the files already there */
export async function chatInFolder(folder: string) {
  startNewChat();
  await updateConversation({ workDirId: await fdb.makeFolder(folder) }, currentConv.value.id);
  showChat();
}

export async function saveUserText(id: string, text: string) {
  await fdb.setText(id, text, 'user');
}

/**
 * Rename a file (the name may move it into other folders); false (after a toast) when another file has that path, or
 * it is too deep or too long. A text file takes the type its new extension says; any other keeps its type, its bytes
 * being what they are
 */
export async function renameFile(id: string, name: string): Promise<boolean> {
  return withTakenPaths(async (space) => {
    const f = await fdb.getFile(id);
    if (!f) return false;
    const clean = fitting(() => {
      checkNames(name);
      return cleanFileName(name, extOf(f.path) || 'md');
    });
    if (!clean) return false;
    if (!pathFree(clean, space, id)) {
      showToast(t('rename.taken', { name: clean }), 'error');
      return false;
    }
    await fdb.putFile({ ...f, path: clean, ...(f.kind === 'text' ? { mime: textMimeFromName(clean), updatedAt: Date.now() } : {}) });
    return true;
  });
}

/**
 * Files and folders leave the lists at once, in the same task as the call (so a press's motion shows them go), then
 * `write` deletes them from storage; if that fails, the lists show what is stored again and a toast says why (false)
 */
async function leaveLists(ids: readonly string[], folders: readonly string[], write: () => Promise<void>): Promise<boolean> {
  const gone = new Set(ids);
  const files = fileList.peek();
  if (files && gone.size) fileList.value = files.filter((f) => !gone.has(f.id));
  if (folders.length) folderList.value = folderList.peek().filter((f) => !folders.some((x) => isInside(f.path, x)));
  try {
    await write();
    return true;
  } catch (e) {
    await refreshFiles();
    showToast(messageOf(e), 'error');
    return false;
  }
}

/** Delete files (into the trash), as leaveLists says: attachments waiting to be sent let go of them */
export async function deleteFiles(ids: string[]) {
  if (await leaveLists(ids, [], () => removeFiles(ids))) letGo(ids);
}

/**
 * After files were deleted with other changes (a command line of the shell): as deleteFiles does once they are gone.
 * forGood: they keep no trash (a temporary chat's), so the answers that showed one keep an empty slot now
 */
export async function deletedFiles(files: readonly FileEntry[], forGood: boolean) {
  if (forGood) await emptySlots(files);
  const ids = files.map((f) => f.id);
  dropFromPreview(ids);
  letGo(ids);
}

/** Deleted files leave every input box they were attached or pointed at in */
function letGo(ids: readonly string[]) {
  changeDrafts((d) => (d.attachments.some((a) => ids.includes(a.fileId)) ? { ...d, attachments: d.attachments.filter((a) => !ids.includes(a.fileId)) } : d));
  for (const id of ids) keepPointed(id, () => false);
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = baseName(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Download a file: a text file's current text (or the text given), another file's bytes as downloadStored gives them */
export async function downloadFile(f: FileEntry, text?: string) {
  if (f.kind !== 'text') return downloadStored(f.id);
  download(new Blob([text ?? (await fdb.readText(f.id))], { type: `${f.mime};charset=utf-8` }), f.path);
}

/** Where the files are, when they are a folder the user opens outside the app (the desktop app's Files folder) */
export const filesFolder = fdb.filesFolder;

/** Show a file or a folder ('a/'), or the whole folder, in the Finder (where the app can: the desktop app) */
export function showInFinder(path?: string) {
  filesFolder()
    ?.show?.(path)
    .catch((e: unknown) => showToast(messageOf(e), 'error'));
}

/** What a confirmation of deleting files says happens to them: they go to the trash, or (a temporary chat's alone) they are gone for good */
export const deletedHow = (ids: readonly string[]) => (ids.some((id) => !isTemporary(id)) ? t('filer.toTrash', { days: formatNumber(TRASH_DAYS) }) : t('filer.noUndo'));
