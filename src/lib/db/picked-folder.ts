// A folder the user picked in the browser (File System Access API), as the disk of a folder's store (folder-store.ts),
// following the rules of the desktop app's Files folder (desktop/src-tauri/src/files.rs):
//   - A name finds the entry of its folder that is the same name under the app's folding (pathKey), however it is
//     spelled on disk; where several are, the first in code unit order is the one, and the others are not listed. A new
//     name is written in NFC
//   - The system's own files (.DS_Store and the like, the browser's .crswap files of a write under way) and folders
//     whose name starts with '.' (.git) are neither listed nor written
//   - A write says what it replaces (the version it read, or nothing for a new file) and is refused otherwise; the
//     browser writes it beside the file and gives it the file's name when done, so it is never half written
//   - Removing deletes for good: the browser has no way to the Trash
//   - Changes made outside the app are heard from the browser where it tells them (FileSystemObserver), else when the
//     page comes back to the front
// Using the folder needs the user's leave (once per visit, or kept for an installed app): until it is given, the
// listing is null and every read or write says so.
import { TranslatedError } from '../i18n';
import { t } from './messages';
import { MAX_FILE_BYTES, MAX_FOLDERS, pathKey } from '../paths';
import { tooLargeError } from './file-store';
import { StaleWrite, type Disk, type Listed } from './folder-store';

type Dir = FileSystemDirectoryHandle;
type FileHandle = FileSystemFileHandle;

const isDir = (h: FileSystemHandle): h is Dir => h.kind === 'directory';
const isFile = (h: FileSystemHandle): h is FileHandle => h.kind === 'file';

/** A folder's handle as the settings keep it (the database keeps the browser's own handle, class and all) */
export const isFolderHandle = (v: unknown): v is Dir => typeof FileSystemDirectoryHandle === 'function' && v instanceof FileSystemDirectoryHandle;

/** Asks the user for leave to use a folder (from a click), when the browser does not give it already; true once given */
export const askLeave = async (root: Dir) => (await root.requestPermission?.({ mode: 'readwrite' })) === 'granted';

/** Whether this browser lets the user pick a folder for the app to read and write */
export const canPickFolder = (): boolean => typeof globalThis.showDirectoryPicker === 'function';

/** What tells the browser's platform: its client hints where it gives them (Chromium), else its user agent */
type Browser = { userAgent: string; userAgentData?: { platform: string } };

/**
 * Whether the browser forgets the leave to use a picked folder at every start, so the files cannot be kept there
 * (they could not be read until the user taps): Chrome on Android (and the browsers built on it there), where even an
 * installed app gets the question again each launch; desktop Chrome keeps the leave for an installed app. No API
 * tells beforehand whether a browser keeps it, so it is told by the platform: Android, by its client hints, else by
 * its user agent. There the folder is a backup instead (folder-backup.ts)
 */
export const forgetsFolderLeave = (b: Browser): boolean => (b.userAgentData ? b.userAgentData.platform === 'Android' : /Android/.test(b.userAgent));

/** This browser: see forgetsFolderLeave */
export const folderLeaveForgotten = typeof navigator !== 'undefined' && forgetsFolderLeave(navigator);

/** Asks the user for a folder (null when they cancel) */
export async function pickFolder(): Promise<Dir | null> {
  if (!globalThis.showDirectoryPicker) throw new Error('This browser cannot pick a folder');
  try {
    return await globalThis.showDirectoryPicker({ mode: 'readwrite', id: 'files' });
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') return null;
    throw e;
  }
}

/** The system's own files, and the browser's of a write under way: never listed, never written */
function isSystemName(name: string): boolean {
  return ['.ds_store', '.localized', 'icon\r', '.trashes', '.fseventsd', '.spotlight-v100', '.temporaryitems', '.documentrevisions-v100', 'desktop.ini', 'thumbs.db'].includes(name.toLowerCase()) || name.startsWith('._') || name.endsWith('.crswap');
}

/** A folder of tools (.git, .vscode): neither listed nor written */
const isDotFolder = (name: string) => name.startsWith('.');

/** A version: it changes with a write (its time or its size) */
const versionOf = (f: File) => `${f.lastModified}-${f.size}`;

/** The entries of a folder by their name in the app (folded), each the first in code unit order of those that fold to it */
async function entriesOf(dir: Dir): Promise<Map<string, FileSystemHandle>> {
  const all: FileSystemHandle[] = [];
  for await (const h of dir.values()) if (!isSystemName(h.name)) all.push(h);
  all.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const out = new Map<string, FileSystemHandle>();
  for (const h of all) if (!out.has(pathKey(h.name))) out.set(pathKey(h.name), h);
  return out;
}

async function find(dir: Dir, name: string): Promise<FileSystemHandle | undefined> {
  return (await entriesOf(dir)).get(pathKey(name));
}

/** A path's names, or files.badName (empty, '.', '..', a system name, or a folder starting with '.') */
function namesOf(path: string): string[] {
  const folder = path.endsWith('/');
  const all = (folder ? path.slice(0, -1) : path).split('/');
  const bad = all.some((n, i) => n === '' || n === '.' || n === '..' || n.includes('\0') || isSystemName(n) || ((i + 1 < all.length || folder) && isDotFolder(n)));
  if (bad) throw new TranslatedError(() => t('files.badName', { path }));
  return all;
}

/** The folder a path's folders lead to (made in NFC when `make`), or undefined when one is missing */
async function folderAt(root: Dir, names: string[], make: boolean): Promise<Dir | undefined> {
  let dir = root;
  for (const name of names) {
    const h = await find(dir, name);
    if (h && isDir(h)) dir = h;
    else if (h) throw new StaleWrite(name);
    else if (make) dir = await dir.getDirectoryHandle(name.normalize('NFC'), { create: true });
    else return undefined;
  }
  return dir;
}

/** Where a path is: its folder, and its entry there (when there is one) */
async function place(root: Dir, path: string, make = false): Promise<{ dir: Dir; name: string; found?: FileSystemHandle } | undefined> {
  const names = namesOf(path);
  const last = names.pop();
  if (last === undefined) return undefined;
  const dir = await folderAt(root, names, make);
  if (!dir) return undefined;
  const found = await find(dir, last);
  return { dir, name: found?.name ?? last.normalize('NFC'), found };
}

async function writeFile(h: FileHandle, data: string | Blob) {
  const w = await h.createWritable();
  try {
    await w.write(data);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => undefined);
    throw e;
  }
}

/** Moves a file to a folder and name (copied, then removed, where the browser cannot move it) */
async function moveFile(from: { dir: Dir; h: FileHandle }, to: Dir, name: string) {
  if (from.h.move) return from.h.move(to, name);
  const copy = await to.getFileHandle(name, { create: true });
  await writeFile(copy, await from.h.getFile());
  await from.dir.removeEntry(from.h.name);
}

/** A folder left with nothing but the system's files goes too, up to the picked folder (the app has no empty folders on disk) */
async function dropEmptyFolders(root: Dir, names: string[]) {
  for (const [i, name] of [...names.entries()].reverse()) {
    const up = await folderAt(root, names.slice(0, i), false);
    const dir = up && (await find(up, name));
    if (!up || !dir || !isDir(dir)) return;
    for await (const h of dir.values()) if (!isSystemName(h.name)) return;
    await up.removeEntry(dir.name, { recursive: true });
  }
}

/** Every file under a folder, with its path from `prefix`, as far down as the app's paths go */
async function walk(dir: Dir, prefix: string, depth: number, out: { path: string; dir: Dir; h: FileHandle }[]) {
  for (const [, h] of await entriesOf(dir)) {
    const path = prefix + h.name.normalize('NFC');
    if (isDir(h)) {
      if (!isDotFolder(h.name) && depth < MAX_FOLDERS) await walk(h, `${path}/`, depth + 1, out);
    } else if (isFile(h)) out.push({ path, dir, h });
  }
}

/** The disk of a picked folder. onAccess hears whether the app may use it now */
export function pickedDisk(root: Dir, onAccess?: (allowed: boolean) => void) {
  let at = 0;
  let allowed: boolean | null = null;
  const bumped = new Set<() => void>();
  const bump = () => {
    at++;
    for (const fn of bumped) fn();
  };

  const tell = (now: boolean) => {
    if (now !== allowed) onAccess?.(now);
    allowed = now;
  };
  /** Whether the app may use the folder now (asked of the browser each time: the user can take the leave back) */
  async function mayUse(): Promise<boolean> {
    const now = (await root.queryPermission?.({ mode: 'readwrite' })) === 'granted';
    tell(now);
    return now;
  }
  async function needLeave() {
    if (!(await mayUse())) throw new TranslatedError(() => t('files.folderNotAllowed', { folder: root.name }));
  }

  // Told by the browser where it can; else read again when the page comes back to the front
  let observing = false;
  async function observe() {
    const Observer = globalThis.FileSystemObserver;
    if (observing || !Observer) return;
    observing = true;
    try {
      const o = new Observer((records) => {
        if (records.some((r) => !r.relativePathComponents.some(isSystemName))) bump();
      });
      await o.observe(root, { recursive: true });
    } catch {
      observing = false;
    }
  }
  addEventListener('focus', () => !observing && bump());
  addEventListener('visibilitychange', () => document.visibilityState === 'visible' && !observing && bump());

  const disk: Disk & { allow(): Promise<boolean> } = {
    async list() {
      if (!(await mayUse())) return null;
      void observe();
      const listedAt = at;
      const found: { path: string; dir: Dir; h: FileHandle }[] = [];
      await walk(root, '', 0, found);
      const files: Listed[] = [];
      await Promise.all(
        found.map(async ({ path, h }) => {
          try {
            const f = await h.getFile();
            files.push({ path, size: f.size, mtime: f.lastModified, version: versionOf(f) });
          } catch {
            /* gone meanwhile */
          }
        })
      );
      return { at: listedAt, files };
    },
    location: async () => root.name,
    async read(path, limit) {
      await needLeave();
      const p = await place(root, path).catch((e: unknown) => (e instanceof StaleWrite ? undefined : Promise.reject(e)));
      if (!p?.found || !isFile(p.found)) return undefined;
      const f = await p.found.getFile();
      if (limit === undefined && f.size > MAX_FILE_BYTES) throw tooLargeError(path);
      // Read now: the browser's File fails to read once the file changes
      return { data: new Blob([await f.slice(0, limit ?? f.size).arrayBuffer()]), version: versionOf(f) };
    },
    async write(path, data, over) {
      await needLeave();
      const p = await place(root, path);
      const found = p?.found;
      const holds = over === undefined ? !found : !!found && isFile(found) && versionOf(await found.getFile()) === over;
      if (!holds) throw new StaleWrite(path);
      // Made where missing: only a file in the way stops it, as StaleWrite
      const target = p ?? (await place(root, path, true));
      if (!target) throw new StaleWrite(path);
      const h = await target.dir.getFileHandle(target.name, { create: true });
      await writeFile(h, data);
      return versionOf(await h.getFile());
    },
    async move(from, to) {
      await needLeave();
      const src = await place(root, from);
      if (!src?.found) throw new StaleWrite(from);
      const dst = await place(root, to);
      // Free, or the same entry under another spelling (a change of case only)
      if (dst?.found && !(await dst.found.isSameEntry(src.found))) throw new StaleWrite(to);
      const toNames = namesOf(to);
      const toName = toNames.at(-1)?.normalize('NFC');
      const into = await folderAt(root, toNames.slice(0, -1), true);
      if (!into || toName === undefined) throw new StaleWrite(to);
      const found = src.found;
      if (isFile(found)) {
        // A change of case only, where the browser cannot move: by another name between
        if (dst?.found && !found.move) {
          const between = `${src.name}.nbl-move`;
          await moveFile({ dir: src.dir, h: found }, src.dir, between);
          await moveFile({ dir: src.dir, h: await src.dir.getFileHandle(between) }, into, toName);
        } else await moveFile({ dir: src.dir, h: found }, into, toName);
      } else if (isDir(found)) {
        // A folder: its files one by one; what the app does not list (.git) stays where it was
        const files: { path: string; dir: Dir; h: FileHandle }[] = [];
        await walk(found, '', 0, files);
        for (const f of files) {
          const names = f.path.split('/');
          const name = names.pop();
          const dir = await folderAt(root, [...toNames, ...names], true);
          if (!dir || name === undefined) throw new StaleWrite(to);
          await moveFile(f, dir, name);
        }
      }
      await dropEmptyFolders(root, namesOf(from));
      bump();
    },
    async remove(paths) {
      await needLeave();
      for (const path of paths) {
        const p = await place(root, path).catch(() => undefined);
        if (p?.found?.kind !== 'file') continue;
        await p.dir.removeEntry(p.found.name);
        await dropEmptyFolders(root, namesOf(path).slice(0, -1));
      }
    },
    changed(after, signal) {
      return new Promise((done, fail) => {
        if (at > after) return done(at);
        const fn = () => {
          bumped.delete(fn);
          done(at);
        };
        bumped.add(fn);
        signal.addEventListener('abort', () => {
          bumped.delete(fn);
          fail(new DOMException('aborted', 'AbortError'));
        });
      });
    },
    /** Asks the user for leave to use the folder (from a click); true once given */
    async allow() {
      const ok = await askLeave(root);
      tell(ok);
      if (ok) bump();
      return ok;
    }
  };
  return disk;
}
