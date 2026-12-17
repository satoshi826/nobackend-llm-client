// The catalog: the Files tab's files and folders as the app's functions show them, over the filesystem of /user
// (lib/vfs). It keeps a copy of the filesystem's tree in memory while the data is open: loaded once the data can be
// read, then kept up to date by what the filesystem tells changed (the app's changes, and those made outside it). A
// file is shown as an entry with its path, worked out from the tree; lists, path checks and lookups by path read it
// instead of the database.
import type { FileRecord } from './schema';
import { fileStore } from '#file-store';
import { filesChanged } from './changes';
import { isTextMime, type PathSpace } from '../paths';
import { Vfs } from '../vfs/vfs';
import { Tree } from '../vfs/tree';
import type { DirNode, FileNode, NodeId } from '../vfs/types';
import { recordOfNode } from './nodes';

/** How many of its latest versions each file keeps, by default (Settings → Files) */
export const VERSIONS_KEPT = 3;
let versionsKept = VERSIONS_KEPT;
/** Keep this many of each file's latest versions from the next change on (trimVersions lets the others go now) */
export function keepVersions(n: number) {
  versionsKept = n;
}

/** The type thumbnails are kept in */
export const THUMB_MIME = 'image/webp';

/**
 * The filesystem of the Files tab's files: what /user names; their versions are kept in the database, each with the
 * picture of its view taken while it was the current one (thumbOf)
 */
export const userFs = new Vfs(fileStore, {
  store: () => import('./versions').then((m) => m.dbVersions),
  limit: () => versionsKept,
  picture: { of: (n) => n.attrs.thumbOf === n.current.at, mime: THUMB_MIME }
});

/** Its tree as the catalog has it, and the nodes held in memory only (temporary chats') */
export const tree = new Tree();
const held = new Set<NodeId>();
let loading: Promise<void> | null = null;
let loaded = false;
/** Entries made, kept while their node and path stay the same (a row that did not change gets the same entry) */
const made = new Map<NodeId, { node: FileNode; path: string; entry: FileEntry }>();

userFs.on((e) => {
  if (e.kind === 'put') {
    tree.put(e.nodes);
    const inMemory = new Set(e.held);
    for (const n of e.nodes) {
      if (inMemory.has(n.id)) held.add(n.id);
      else held.delete(n.id);
    }
  } else if (e.kind === 'removed') {
    tree.remove(e.ids);
    for (const id of e.ids) {
      held.delete(id);
      made.delete(id);
    }
  } else return forgetStored();
  filesChanged();
});

/** Drop what was loaded from the store (temporary entries stay) */
function forgetStored() {
  tree.remove([...tree.all()].filter((n) => !held.has(n.id)).map((n) => n.id));
  for (const id of made.keys()) if (!tree.get(id)) made.delete(id);
  loading = null;
  loaded = false;
}

/** What a file holds, from its type: text is read and written as text; the rest are bytes */
export type FileKind = 'text' | 'image' | 'video' | 'pdf' | 'other';

export const kindOfMime = (mime: string): FileKind =>
  isTextMime(mime) ? 'text' : mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime === 'application/pdf' ? 'pdf' : 'other';

type EntryBase = Omit<FileRecord, 'preview'>;
/** A file as lists show it: its record, with what it holds told once, when it is read (kind) */
export type FileEntry = (EntryBase & { kind: 'text'; preview: string }) | (EntryBase & { kind: Exclude<FileKind, 'text'> });
/** A text file as lists show it */
export type TextEntry = Extract<FileEntry, { kind: 'text' }>;

/** A record as the catalog shows it */
export function entryOf(r: FileRecord): FileEntry {
  const kind = kindOfMime(r.mime);
  const { preview, ...rest } = r;
  return kind === 'text' ? { ...rest, kind, preview: preview ?? '' } : { ...rest, kind };
}

/** An entry as a record */
export function recordOf(e: FileRecord | FileEntry): FileRecord {
  if (!('kind' in e)) return e;
  const { kind: _k, ...rest } = e;
  return rest;
}

function entryOfNode(n: FileNode): FileEntry {
  const path = tree.pathOf(n.id);
  const had = made.get(n.id);
  if (had?.node === n && had.path === path) return had.entry;
  const entry = entryOf(recordOfNode(n, path));
  made.set(n.id, { node: n, path, entry });
  return entry;
}

let queue: Promise<unknown> = Promise.resolve();
/**
 * Run `fn` with the paths in use, one call at a time, so two saves started together cannot take the same path. `fn`
 * should save what it names, and read the records it changes, before it returns
 */
export function withTakenPaths<T>(fn: (space: PathSpace) => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    await ensureCatalog();
    return fn(catalogSpace);
  });
  queue = run.catch(() => undefined);
  return run;
}

/** Load the catalog if it is not loaded (once per opening of the data; calls made meanwhile share the load) */
export function ensureCatalog(): Promise<void> {
  loading ??= userFs
    .load()
    // The page answers input between reading the store and working out every path (each takes a while with thousands
    // of files); the nodes are taken after it, with what changed meanwhile
    .then(() => new Promise((r) => setTimeout(r, 0)))
    .then(() => userFs.load())
    .then((got) => {
      tree.put(got.nodes);
      for (const id of got.held) held.add(id);
      loaded = true;
    })
    .catch((e: unknown) => {
      loading = null;
      throw e;
    });
  return loading;
}

/** Forget what was loaded (after an import, a change of the passphrase, or a wipe); temporary entries stay */
export function resetCatalog() {
  forgetStored();
  void userFs.reset();
}

// ---- reading (call ensureCatalog first) ----
/** The catalog is loaded: what reads it finds every file */
export const catalogLoaded = (): boolean => loaded;
export function catalogFile(id: string): FileEntry | undefined {
  const n = tree.get(id);
  return n?.kind === 'file' ? entryOfNode(n) : undefined;
}
export const isTemporary = (id: string): boolean => held.has(id);
/** Every file, most recently changed first */
export function allFiles(): FileEntry[] {
  const out: FileEntry[] = [];
  for (const n of tree.all()) if (n.kind === 'file') out.push(entryOfNode(n));
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}
/** The files in the folder at this path ('a/b/') and in the folders inside it, most recently changed first */
export function filesIn(dir: string): FileEntry[] {
  const d = folderAt(dir);
  const out: FileEntry[] = [];
  if (d) for (const n of tree.descendants(d.id)) if (n.kind === 'file') out.push(entryOfNode(n));
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}
/** The file at this path */
export function atPath(path: string): FileEntry | undefined {
  const n = tree.at(path);
  return n?.kind === 'file' ? entryOfNode(n) : undefined;
}
/** The folder at this path ('a/b/') */
export function folderAt(path: string): DirNode | undefined {
  const n = path ? tree.at(path) : undefined;
  return n?.kind === 'dir' ? n : undefined;
}
/** A folder's path ('a/b/'), or '' when there is no such folder */
export function folderPath(id: string | undefined): string {
  const n = id ? tree.get(id) : undefined;
  return n?.kind === 'dir' ? tree.pathOf(n.id) : '';
}
/** A folder as lists show it: its path ('a/b/') and when it last changed */
export interface FolderEntry {
  path: string;
  updatedAt: number;
}
/** Folders' entries made, kept while their node and path stay the same (a list that did not change holds the same entries) */
const folderEntries = new WeakMap<DirNode, FolderEntry>();
/** Every folder, in no order */
export function allFolders(): FolderEntry[] {
  const out: FolderEntry[] = [];
  for (const n of tree.all()) {
    if (n.kind !== 'dir') continue;
    const path = tree.pathOf(n.id);
    let e = folderEntries.get(n);
    if (e?.path !== path) folderEntries.set(n, (e = { path, updatedAt: n.updatedAt }));
    out.push(e);
  }
  return out;
}
/** The paths in use, for the checks in lib/paths.ts: a file's by its path, a folder's whether it is there */
export const catalogSpace: PathSpace = {
  ownerOf(k) {
    const id = tree.idAt(k);
    return id !== undefined && tree.get(id)?.kind === 'file' ? id : undefined;
  },
  holds: (f) => tree.has(f)
};