// Files: every file the app keeps, of any type: documents a model wrote, images and videos a chat made, files the
// user brought in, data a page saved; and the folders they are in. A file's record holds what lists show; its contents
// are apart: the current one, the one before its last change (for undo), nothing older, and a thumbnail for images,
// videos and HTML pages (a picture of the page, of the version thumbOf names). A text is kept as text, anything else as
// bytes. These functions take and give files by path, over the filesystem of /user (catalog.ts userFs): a file is a
// node in a folder, and a path's folders are made as a file is put there. Lists and path checks read the catalog, which
// the filesystem keeps up to date; a content is read only when it is needed. The files of temporary chats are held in
// memory only.
import { PREVIEW_CHARS, textBytes, type FileRecord, type Origin, type SavedBy, type Stamp } from './schema';
import type { DataTable } from './data-tables';
import { allFiles, allFolders, catalogFile, ensureCatalog, folderAt, isTemporary, recordOf, resetCatalog, tree, userFs, withTakenPaths, type FileEntry, type FolderEntry, type TextEntry } from './catalog';
import { nodeOf } from './nodes';
import { TranslatedError } from '../i18n';
import { baseName, cleanFileName, cleanFolderName, extOfMime, fitPath, folderOf, freeDir, freePath, isTextMime, pathFits, textMimeFromName, timeName, type PathSpace } from '../paths';
import { fileStore } from '#file-store';
import type { Content, Contents, Slot, StoreOp } from '../vfs/store';
import { VfsError, type DirNode, type Node, type NodeId } from '../vfs/types';

/** Upper bound for one file's text */
export const MAX_FILE_CHARS = 2_000_000;
/** Upper bound for one file's bytes, as it comes in (from the device, or written by a script) */
export const MAX_FILE_BYTES = 30 * 1024 * 1024;

/** The thumbnail's type when it is encrypted (made as WebP; a browser that cannot write it gives PNG, which shows as well) */
const THUMB_MIME = 'image/webp';

/** A text file's record (not saved) */
export function newFile(o: { id: string; path: string; origin: Origin; text: string; by: SavedBy; conversationId?: string; mime?: string }): FileRecord {
  const now = Date.now();
  return {
    id: o.id,
    path: o.path,
    mime: o.mime ?? textMimeFromName(o.path),
    origin: o.origin,
    ...(o.conversationId ? { conversationId: o.conversationId } : {}),
    createdAt: now,
    updatedAt: now,
    bytes: textBytes(o.text),
    preview: o.text.slice(0, PREVIEW_CHARS),
    current: { at: now, by: o.by }
  };
}

/** A content, from memory (a temporary file) or the store; a thumbnail typed as it is made */
const content = (id: string, slot: Slot): Promise<Content | undefined> => userFs.read(id, slot, slot === 'thumb' ? THUMB_MIME : undefined);

/**
 * The folder a folder's path ('a/b/'; '' the top) is, and the folders of it that are not there yet, to make first
 * (made at `createdAt`, last changed at `updatedAt`)
 */
function folderFor(dir: string, createdAt: number, updatedAt = createdAt): { parent: NodeId | null; made: DirNode[] } {
  let parent: NodeId | null = null;
  let path = '';
  const made: DirNode[] = [];
  for (const name of dir.split('/').slice(0, -1)) {
    path += `${name}/`;
    const there = made.length ? undefined : folderAt(path);
    if (there) {
      parent = there.id;
      continue;
    }
    const d: DirNode = { id: crypto.randomUUID(), parent, name, kind: 'dir', createdAt, updatedAt, attrs: {} };
    made.push(d);
    parent = d.id;
  }
  return { parent, made };
}

/**
 * Write a record at its path with the contents that changed with it (held in memory, for a temporary file), making
 * the folders of its path that are not there. A folder that is there is used as it is spelled
 */
async function write(f: FileRecord, contents: Contents, inMemory: boolean): Promise<FileEntry> {
  const had = tree.get(f.id);
  const same = had && tree.pathOf(f.id) === f.path;
  const { parent, made } = same ? { parent: had.parent, made: [] } : folderFor(folderOf(f.path), f.updatedAt);
  const node = nodeOf(recordOf(f), parent, same ? had.name : baseName(f.path));
  await userFs.commit([...made.map((d) => ({ op: 'put' as const, node: d })), { op: 'put', node, contents }], { held: inMemory });
  return catalogFile(f.id)!;
}

/** A written entry as the text file it must be */
function asText(e: FileEntry): TextEntry {
  if (e.kind !== 'text') throw new Error(`${e.path} is not a text file`);
  return e;
}

/** Save a new text file with its text */
export async function createFile(f: FileRecord, text: string, temporary = false): Promise<TextEntry> {
  await ensureCatalog();
  return asText(await write(f, { current: text }, temporary));
}

/** Longest side of a thumbnail (sharp in a grid tile on a 2x screen) */
const THUMB_SIZE = 480;

/** A picture drawn again at most THUMB_SIZE long, and closed */
async function drawThumb(bmp: ImageBitmap): Promise<Blob> {
  try {
    const scale = Math.min(1, THUMB_SIZE / Math.max(bmp.width, bmp.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    // WebP keeps transparency (background removal); a browser that cannot write it gives PNG
    return await canvas.convertToBlob({ type: THUMB_MIME, quality: 0.8 });
  } finally {
    bmp.close();
  }
}

/** A small copy for grids and previews (null where the browser cannot draw off screen, or for what is no picture) */
async function makeThumb(blob: Blob): Promise<Blob | null> {
  try {
    const thumb = await drawThumb(await createImageBitmap(blob));
    return thumb.size < blob.size ? thumb : blob;
  } catch {
    return null;
  }
}

/** Whether a text file's thumbnail is a picture of its current version */
export const hasPageThumb = (f: FileRecord | FileEntry): boolean => f.thumbOf === f.current.at;

/**
 * Keep a picture of an HTML page's view (from the sandbox: drawn again here, at most THUMB_SIZE long) as its file's
 * thumbnail, for the version shown (its current stamp's time). Not when the file changed since, or is gone; its
 * record's times stay, as its content did not change
 */
export async function setPageThumb(id: string, version: number, view: ImageBitmap): Promise<void> {
  const thumb = await drawThumb(view);
  // In the queue of saves, and only over the node as it was read: a change saved meanwhile is never written over
  await withTakenPaths(async () => {
    const n = tree.get(id);
    if (n?.kind !== 'file' || n.current.at !== version) return;
    await userFs.commit([{ op: 'put', node: { ...n, attrs: { ...n.attrs, thumbOf: version } }, contents: { thumb } }], { expect: new Map([[id, n.updatedAt]]) });
  });
}

/** A new file of bytes, as lists of what was brought in or made describe it */
export interface NewBytes {
  id: string;
  mime: string;
  origin: Origin;
  /** The conversation it was made in or brought into, and the answer that shows it (images and videos a chat made) */
  conversationId?: string;
  messageId?: string;
  /** The folder it goes in ('a/'; default: the top) */
  folder?: string;
  /** Its file name, when it has one; else it is named by the time it is saved: '20261127-160816.webp' */
  name?: string;
}

/**
 * Save a new file of bytes at a free path (a taken name gets a number). An image gets a thumbnail; poster: a frame to
 * make a video's from. Throws when the path is too deep or too long
 */
export async function storeBytes(meta: NewBytes, blob: Blob, temporary: boolean, poster?: Blob): Promise<FileEntry> {
  const now = Date.now();
  const thumb = meta.mime.startsWith('image/') || poster ? await makeThumb(poster ?? blob) : null;
  // The path is chosen and saved in one turn of the queue, so two files saved in the same second get two names
  return withTakenPaths(async (space) => {
    const ext = extOfMime(meta.mime);
    const want = (meta.folder ?? '') + (meta.name ?? timeName(now, ext));
    const f: FileRecord = {
      id: meta.id,
      path: freePath(fitPath(cleanFileName(want, ext)), space),
      mime: meta.mime,
      origin: meta.origin,
      ...(meta.conversationId ? { conversationId: meta.conversationId } : {}),
      ...(meta.messageId ? { messageId: meta.messageId } : {}),
      createdAt: now,
      updatedAt: now,
      bytes: blob.size,
      current: { at: now, by: meta.origin.kind === 'made' ? 'model' : 'upload' }
    };
    return write(f, { current: blob, ...(thumb ? { thumb } : {}) }, temporary);
  });
}

/** Save a file's record itself (a rename, a move); its contents stay */
export async function putFile(f: TextEntry): Promise<TextEntry>;
export async function putFile(f: FileRecord | FileEntry): Promise<FileEntry>;
export async function putFile(f: FileRecord | FileEntry): Promise<FileEntry> {
  await ensureCatalog();
  return write(recordOf(f), {}, isTemporary(f.id));
}

export async function getFile(id: string): Promise<FileEntry | undefined> {
  await ensureCatalog();
  return catalogFile(id);
}

/** All files, most recently changed first */
export async function listFiles(): Promise<FileEntry[]> {
  await ensureCatalog();
  return allFiles();
}

/** A text file's current text, or the one before its last change ('' when there is none) */
export async function readText(id: string, which: 'current' | 'previous' = 'current'): Promise<string> {
  const c = await content(id, which);
  return typeof c === 'string' ? c : '';
}

/** The current texts of several text files, by id, read together ('' for one with none) */
export const readTexts = (ids: string[]): Promise<Map<string, string>> => userFs.readTexts(ids);

/**
 * A file's current content (or the one before its last change) as bytes, typed by its type (a text as UTF-8); null
 * when it is not stored in this browser
 */
export async function readBytes(id: string, which: 'current' | 'previous' = 'current'): Promise<Blob | null> {
  await ensureCatalog();
  const f = catalogFile(id);
  if (!f) return null;
  const c = await content(id, which);
  if (c === undefined) return null;
  return typeof c === 'string' ? new Blob([c], { type: f.mime }) : c;
}

/**
 * A file's thumbnail: an image's (made when first needed for an image stored without one), a video's, or a picture of
 * an HTML page of its current version; null when there is none
 */
export async function readThumb(id: string): Promise<Blob | null> {
  await ensureCatalog();
  const f = catalogFile(id);
  if (!f || (f.kind === 'text' ? !hasPageThumb(f) : f.kind !== 'image' && f.kind !== 'video')) return null;
  const had = await content(id, 'thumb');
  if (had instanceof Blob) return had;
  if (f.kind !== 'image') return null;
  const full = await readBytes(id);
  const thumb = full && (await makeThumb(full));
  if (!thumb) return full;
  await userFs.commit([{ op: 'put', node: tree.get(id)!, contents: { thumb } }]);
  return thumb;
}

/**
 * Save a new current text. The one it replaces becomes the previous text, unless keepPrevious (appending to a file
 * being written, a page saving its data): then the previous text stays as it was. now: its time, when the caller
 * must know it before the change is heard of
 */
export async function setText(id: string, text: string, by: SavedBy, keepPrevious = false, now = Date.now()): Promise<TextEntry> {
  await ensureCatalog();
  const got = catalogFile(id);
  if (!got) throw new Error(`No file ${id}`);
  const f = asText(got);
  const stamp: Stamp = { at: now, by };
  const next: TextEntry = { ...f, current: stamp, bytes: textBytes(text), preview: text.slice(0, PREVIEW_CHARS), updatedAt: now, ...(keepPrevious ? {} : { previous: f.current }) };
  const contents: Contents = { current: text };
  if (!keepPrevious) contents.previous = await readText(id);
  return asText(await write(next, contents, isTemporary(id)));
}

/** Save a new file of bytes at the path its record names (the caller checked it is free) */
export async function createBytes(f: FileRecord, data: Blob, temporary = false): Promise<FileEntry> {
  await ensureCatalog();
  const thumb = f.mime.startsWith('image/') ? await makeThumb(data) : null;
  return write(f, { current: data, ...(thumb ? { thumb } : {}) }, temporary);
}

/**
 * Save new bytes as a file's current content (a file that is not text, whose type stays); the bytes it replaces
 * become the previous ones, and its thumbnail is made again
 */
export async function setBytes(id: string, data: Blob, by: SavedBy): Promise<FileEntry> {
  await ensureCatalog();
  const f = catalogFile(id);
  if (!f) throw new Error(`No file ${id}`);
  if (f.kind === 'text') throw new Error(`${f.path} is a text file`);
  const now = Date.now();
  const before = await readBytes(id);
  const thumb = f.kind === 'image' ? await makeThumb(data) : null;
  const next: FileEntry = { ...f, bytes: data.size, updatedAt: now, current: { at: now, by }, previous: f.current };
  return write(next, { current: data, ...(before ? { previous: before } : {}), ...(thumb ? { thumb } : {}) }, isTemporary(id));
}

export async function deleteFiles(ids: string[]): Promise<void> {
  await ensureCatalog();
  const there = ids.filter((id) => catalogFile(id));
  if (there.length) await userFs.commit([{ op: 'remove', ids: there }]);
}

export const isTemporaryFile = (id: string): boolean => isTemporary(id);

/**
 * A change to the Files tab's files and folders, by node (a command line's, as lib/session.ts sorts them): a folder
 * made, a file made with its content (text, or bytes of `mime`), a file's new content, a node put in another folder or
 * under another name, a node removed (a folder with all that was in it, which come as changes of their own)
 */
export type NodeChange =
  | { op: 'mkdir'; id: NodeId; parent: NodeId | null; name: string }
  | { op: 'create'; id: NodeId; parent: NodeId | null; name: string; data: string | Blob; mime: string; origin: Origin; conversationId?: string }
  | { op: 'write'; id: NodeId; data: string | Blob }
  | { op: 'move'; id: NodeId; parent: NodeId | null; name: string }
  | { op: 'remove'; id: NodeId };

/**
 * Make changes all at once, or none: none when a node in `expect` changed since its time there (its updatedAt when it
 * was read: VfsError EAGAIN), or when the tree would not take them (a name taken …). A file's new content keeps the one
 * it replaces as the one before (for undo); a text file put under another name takes the type the name gives; new
 * nodes of a temporary chat are held in memory only
 */
export async function changeFiles(changes: readonly NodeChange[], o: { by: SavedBy; expect: ReadonlyMap<NodeId, number>; temporary: boolean }): Promise<void> {
  await ensureCatalog();
  const now = Date.now();
  const nodes = new Map<NodeId, Node>();
  const contents = new Map<NodeId, Contents>();
  const removed: NodeId[] = [];
  const node = (id: NodeId): Node => {
    const n = nodes.get(id) ?? tree.get(id);
    if (!n) throw new VfsError('ENOENT', id);
    return n;
  };
  for (const c of changes) {
    if (c.op === 'remove') removed.push(c.id);
    else if (c.op === 'mkdir') nodes.set(c.id, { id: c.id, parent: c.parent, name: c.name, kind: 'dir', createdAt: now, updatedAt: now, attrs: {} });
    else if (c.op === 'create') {
      const text = typeof c.data === 'string' ? c.data : undefined;
      const r: FileRecord = {
        id: c.id,
        path: c.name,
        mime: c.mime,
        origin: c.origin,
        ...(c.conversationId ? { conversationId: c.conversationId } : {}),
        createdAt: now,
        updatedAt: now,
        bytes: text === undefined ? (c.data as Blob).size : textBytes(text),
        ...(text !== undefined ? { preview: text.slice(0, PREVIEW_CHARS) } : {}),
        current: { at: now, by: o.by }
      };
      nodes.set(c.id, nodeOf(r, c.parent, c.name));
      contents.set(c.id, { current: c.data, ...(await thumbOf(c.mime, c.data)) });
    } else if (c.op === 'move') {
      const n = node(c.id);
      nodes.set(c.id, { ...n, parent: c.parent, name: c.name, ...(n.kind === 'file' && isTextMime(n.mime) ? { mime: textMimeFromName(c.name) } : {}) });
    } else {
      const n = node(c.id);
      if (n.kind !== 'file') throw new VfsError('EISDIR', tree.pathOf(c.id));
      const text = typeof c.data === 'string' ? c.data : undefined;
      const before = await content(c.id, 'current');
      nodes.set(c.id, {
        ...n,
        bytes: text === undefined ? (c.data as Blob).size : textBytes(text),
        ...(text !== undefined ? { preview: text.slice(0, PREVIEW_CHARS) } : {}),
        updatedAt: now,
        current: { at: now, by: o.by },
        previous: n.current
      });
      contents.set(c.id, { current: c.data, ...(before !== undefined ? { previous: before } : {}), ...(await thumbOf(n.mime, c.data)) });
    }
  }
  const ops: StoreOp[] = [...nodes.values()].map((n) => ({ op: 'put' as const, node: n, ...(contents.has(n.id) ? { contents: contents.get(n.id) } : {}) }));
  if (removed.length) ops.push({ op: 'remove', ids: removed });
  await withTakenPaths(() => userFs.commit(ops, { held: o.temporary, expect: o.expect }));
}

/** An image's thumbnail, for a content it is given */
const thumbOf = async (mime: string, data: string | Blob): Promise<Contents> => {
  const thumb = mime.startsWith('image/') && data instanceof Blob ? await makeThumb(data) : null;
  return thumb ? { thumb } : {};
};

/** The folder of the user's the files are kept in, where they are kept in one (the desktop app's Files folder) */
export const filesFolder = fileStore.folder;

/** Files of a temporary chat disappear with it, and the folders held for them that are left empty */
async function forgetTemporaryFiles(conversationId: string) {
  const ids = new Set(allFiles().flatMap((f) => (f.conversationId === conversationId && isTemporary(f.id) ? [f.id] : [])));
  const left = (n: NodeId): boolean => tree.children(n).some((c) => (c.kind === 'dir' ? left(c.id) : !ids.has(c.id)));
  for (const n of tree.all()) if (n.kind === 'dir' && isTemporary(n.id) && !left(n.id)) ids.add(n.id);
  if (ids.size) await userFs.commit([{ op: 'remove', ids: [...ids] }]);
}

// ---- folders ----

/** The folder at a path ('a/b/'), made with the folders above it where they are not there; its id */
export async function makeFolder(path: string, temporary = false): Promise<NodeId> {
  await ensureCatalog();
  const { parent, made } = folderFor(path, Date.now());
  if (made.length) await userFs.commit(made.map((d) => ({ op: 'put', node: d })), { held: temporary });
  return parent!;
}

/** Every folder, in no order */
export async function listFolders(): Promise<FolderEntry[]> {
  await ensureCatalog();
  return allFolders();
}

/**
 * Remove folders ('a/b/') with the folders inside them; one that still holds a file (anywhere below) stays, with the
 * folders that lead to it
 */
export async function removeFolders(paths: string[]): Promise<void> {
  await ensureCatalog();
  const holdsFile = (n: NodeId): boolean => tree.children(n).some((c) => c.kind === 'file' || holdsFile(c.id));
  const ids = new Set<NodeId>();
  for (const p of paths) {
    const d = folderAt(p);
    if (!d) continue;
    for (const n of [d, ...tree.descendants(d.id)]) if (n.kind === 'dir' && !holdsFile(n.id)) ids.add(n.id);
  }
  if (ids.size) await userFs.commit([{ op: 'remove', ids: [...ids] }]);
}

/** How many stored files there are, and their bytes: all, or text files (text) or the others */
export async function fileUsage(text?: boolean): Promise<{ count: number; bytes: number }> {
  const files = (await listFiles()).filter((f) => !isTemporary(f.id) && (text === undefined || (f.kind === 'text') === text));
  return { count: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0) };
}

// ---- backup: a folder by its path, so one that holds nothing comes back too ----
export interface ExportedFolder {
  path: string;
  createdAt: number;
  updatedAt: number;
}

/** A folder before the folders inside it */
const byPath = (a: ExportedFolder, b: ExportedFolder) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** Every stored folder */
async function exportFolders(): Promise<ExportedFolder[]> {
  await ensureCatalog();
  const out: ExportedFolder[] = [];
  for (const n of tree.all()) if (n.kind === 'dir' && !isTemporary(n.id)) out.push({ path: tree.pathOf(n.id), createdAt: n.createdAt, updatedAt: n.updatedAt });
  return out.sort(byPath);
}

/** Keep only well-formed folders: a path that fits, cleaned as a working folder's is */
export function cleanFolders(raw: unknown): ExportedFolder[] {
  if (!Array.isArray(raw)) return [];
  const at = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Date.now());
  return raw
    .flatMap((f: any) => {
      const path = typeof f?.path === 'string' ? cleanFolderName(f.path) : '';
      return path && pathFits(path) ? [{ path, createdAt: at(f.createdAt), updatedAt: at(f.updatedAt) }] : [];
    })
    .sort(byPath);
}

/**
 * Bring in a folder by its path, in the folder freeDir gives (a folder already there is used as it is): its id, none
 * when that path no longer fits, and whether it was made here
 */
async function bringFolder(f: ExportedFolder, space: PathSpace): Promise<{ id?: NodeId; made: boolean }> {
  const path = freeDir(f.path, space);
  if (!pathFits(path)) return { made: false };
  const { parent, made } = folderFor(path, f.createdAt, f.updatedAt);
  if (made.length) await userFs.commit(made.map((d) => ({ op: 'put', node: d })));
  return { id: parent!, made: made.length > 0 };
}

/** Add the folders that are not there yet; returns how many were added */
function importFolders(rows: ExportedFolder[]): Promise<number> {
  return withTakenPaths(async (space) => {
    let added = 0;
    for (const f of rows) if ((await bringFolder(f, space)).made) added++;
    return added;
  });
}

/** A conversation's working folder from a backup, by its path (made when it is not there); its id */
export function importWorkDir(path: string): Promise<NodeId | undefined> {
  const now = Date.now();
  return withTakenPaths(async (space) => (await bringFolder({ path, createdAt: now, updatedAt: now }, space)).id);
}

export const foldersTable: DataTable<ExportedFolder> = {
  key: 'folders',
  exportRows: () => exportFolders(),
  clean: (raw) => cleanFolders(raw),
  importRows: (rows) => importFolders(rows)
};

// ---- backup: a file with its content and the one before its last change (text, or bytes: an entry of the zip) ----
export type ExportedVersion = Stamp & ({ text: string } | { data: Blob });
export interface ExportedFile {
  id: string;
  path: string;
  mime: string;
  origin: Origin;
  conversationId?: string;
  messageId?: string;
  createdAt: number;
  updatedAt: number;
  current: ExportedVersion;
  previous?: ExportedVersion;
}

/** Every stored file with its contents; binary: files other than text too (they are large: the user chooses) */
async function exportFiles(binary: boolean): Promise<ExportedFile[]> {
  const out: ExportedFile[] = [];
  for (const f of await listFiles()) {
    if (isTemporary(f.id) || (f.kind !== 'text' && !binary)) continue;
    const version = async (which: 'current' | 'previous'): Promise<{ text: string } | { data: Blob }> => {
      if (f.kind === 'text') return { text: await readText(f.id, which) };
      const c = await content(f.id, which);
      // A File, so the zip entry it becomes is named with the file's extension
      return { data: new File([c instanceof Blob ? c : ''], baseName(f.path), { type: f.mime }) };
    };
    out.push({
      id: f.id,
      path: f.path,
      mime: f.mime,
      origin: f.origin,
      ...(f.conversationId ? { conversationId: f.conversationId } : {}),
      ...(f.messageId ? { messageId: f.messageId } : {}),
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
      current: { ...f.current, ...(await version('current')) },
      ...(f.previous ? { previous: { ...f.previous, ...(await version('previous')) } } : {})
    });
  }
  return out;
}

const MIME = /^[\w.+-]{1,60}\/[\w.+-]{1,60}$/;

/** Keep only well-formed files: a path that fits, and a text file with texts, any other with bytes (a zip entry the backup has) */
export function cleanFiles(raw: unknown, entries: ReadonlyMap<string, Blob>): ExportedFile[] {
  if (!Array.isArray(raw)) return [];
  const isStr = (x: unknown): x is string => typeof x === 'string';
  const out: ExportedFile[] = [];
  for (const f of raw as any[]) {
    if (!f || !isStr(f.id) || !isStr(f.path) || !isStr(f.mime) || !MIME.test(f.mime)) continue;
    // Development only, goes before the first release: a type taken as text only now (application/javascript, say),
    // held as bytes in a backup from before, comes in as bytes and is kept as text (importFiles)
    const wasBytes = !/^(text\/|application\/(json|xml)$|image\/svg\+xml$)/.test(f.mime) && isStr(f.current?.data?.file);
    const text = isTextMime(f.mime) && !wasBytes;
    const version = (v: any): ExportedVersion | undefined => {
      if (!v || typeof v !== 'object') return undefined;
      const stamp: Stamp = { at: Number.isFinite(v.at) ? v.at : Date.now(), by: ['user', 'upload', 'outside'].includes(v.by) ? v.by : 'model' };
      if (text) return isStr(v.text) ? { ...stamp, text: v.text.slice(0, MAX_FILE_CHARS) } : undefined;
      const data = isStr(v.data?.file) ? entries.get(v.data.file) : undefined;
      return data ? { ...stamp, data: data.slice(0, data.size, f.mime) } : undefined;
    };
    const current = version(f.current);
    if (!current) continue;
    const previous = version(f.previous);
    const path = cleanFileName(f.path, text ? 'md' : extOfMime(f.mime));
    if (!pathFits(path)) continue;
    const o = f.origin;
    const origin: Origin = o?.kind === 'web' && isStr(o.url) && o.url.startsWith('https://') ? { kind: 'web', url: o.url.slice(0, 2000) } : o?.kind === 'upload' ? { kind: 'upload' } : { kind: 'made' };
    out.push({
      id: f.id,
      path,
      // A text file's type is its extension's, whatever the backup says
      mime: text ? textMimeFromName(path) : f.mime,
      origin,
      ...(isStr(f.conversationId) ? { conversationId: f.conversationId } : {}),
      ...(isStr(f.messageId) ? { messageId: f.messageId } : {}),
      createdAt: Number.isFinite(f.createdAt) ? f.createdAt : Date.now(),
      updatedAt: Number.isFinite(f.updatedAt) ? f.updatedAt : Date.now(),
      current,
      ...(previous ? { previous } : {})
    });
  }
  return out;
}

/**
 * Add the files that do not exist yet, each at its path, or with a number when that is in use (principles §3: what the
 * user brings in gets the number); returns how many were added. One whose path has no room for a number is left out
 */
function importFiles(files: ExportedFile[]): Promise<number> {
  return withTakenPaths(async (space) => {
    let added = 0;
    for (const f of files) {
      if (catalogFile(f.id)) continue;
      let path: string;
      try {
        path = freePath(f.path, space);
      } catch (e) {
        if (e instanceof TranslatedError) continue;
        throw e;
      }
      const { current, previous, ...rest } = f;
      // Development only, goes before the first release: bytes of a type taken as text only now are kept as text
      const body = async (v: ExportedVersion) => ('text' in v ? v.text : isTextMime(f.mime) ? v.data.text() : v.data);
      const now = await body(current);
      const before = previous && (await body(previous));
      const record: FileRecord = {
        ...rest,
        path,
        bytes: typeof now === 'string' ? textBytes(now) : now.size,
        ...(typeof now === 'string' ? { preview: now.slice(0, PREVIEW_CHARS) } : {}),
        current: { at: current.at, by: current.by },
        ...(previous ? { previous: { at: previous.at, by: previous.by } } : {})
      };
      // Taken for the next one's path
      await write(record, { current: now, ...(before !== undefined ? { previous: before } : {}) }, false);
      added++;
    }
    return added;
  });
}

/** The stored files made in (or brought into) a conversation */
async function storedMadeIn(conversationId: string): Promise<string[]> {
  await ensureCatalog();
  return allFiles()
    .filter((f) => f.conversationId === conversationId && !isTemporary(f.id))
    .map((f) => f.id);
}

export const filesTable: DataTable<ExportedFile> = {
  key: 'files',
  exportRows: ({ includeBinary }) => exportFiles(includeBinary),
  clean: (raw, { files }) => cleanFiles(raw, files),
  importRows: (rows) => importFiles(rows),
  async reseal(from, to, onProgress) {
    // Converted first (under the old key), so nothing in an older shape is written in the clear
    await ensureCatalog();
    await fileStore.reseal?.(from, to, onProgress);
    resetCatalog();
  },
  countMadeIn: async (id) => (await storedMadeIn(id)).length,
  // Files outlive the conversation they were made in unless the user deletes them with it; a temporary chat's go with it
  async onConversationDeleted(id, { temporary, withItems }) {
    if (temporary) await forgetTemporaryFiles(id);
    else if (withItems) await deleteFiles(await storedMadeIn(id));
  }
};
