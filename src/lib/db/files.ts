// Files: every file the app keeps, of any type: documents a model wrote, images and videos a chat made, files the
// user brought in, data a page saved; and the folders they are in. A file's record holds what lists show; its contents
// are apart: the current one, and a thumbnail for images, videos and HTML pages (a picture of the page, of the version
// thumbOf names); its earlier versions apart again (the filesystem keeps them: vfs/versions.ts), each named by its
// stamp's time: the latest few (versionsKept), the one before its last change among them, for undo, and the latest that
// is the user's own. A text is kept as text, anything else as bytes. These functions take and give files by path, over the filesystem of /user (catalog.ts userFs): a file is a
// node in a folder, and a path's folders are made as a file is put there. Lists and path checks read the catalog, which
// the filesystem keeps up to date; a content is read only when it is needed. A deleted file goes into the trash
// (trash.ts), from which it can be restored. The files of temporary chats are held in memory only.
import { PREVIEW_CHARS, textBytes, type FileRecord, type Origin, type SavedBy, type Stamp, type TrashRecord } from './schema';
import type { DataTable } from './data-tables';
import { allFiles, allFolders, catalogFile, catalogLoaded, ensureCatalog, folderAt, isTemporary, recordOf, THUMB_MIME, tree, userFs, withTakenPaths, type FileEntry, type FolderEntry, type TextEntry } from './catalog';
import { nodeOf } from './nodes';
import { inMemory } from './bytes';
import { formatNumber, TranslatedError } from '../i18n';
import { t } from './messages';
import { baseName, cleanFileName, cleanFolderName, extOfMime, fitPath, folderOf, freeDir, freePath, isTextMime, MAX_FILE_BYTES, pathFits, textMimeFromName, timeName, type PathSpace } from '../paths';
import { fileStore } from '#file-store';
import { tooLargeError, tooLargeForTrash, tooLargeToOpen } from './file-store';
import { leaveTrash, trashed } from './trash';
import type { Content, Contents, Slot, StoreOp } from '../vfs/store';
import type { Version } from '../vfs/versions';
import { fieldsOf, isOneOf, isRecord } from '../parse';
import { VfsError, type DirNode, type FileNode, type Node, type NodeId } from '../vfs/types';

/** Upper bound for one file's text */
export const MAX_FILE_CHARS = 2_000_000;
export { MAX_FILE_BYTES, tooLargeError, tooLargeToOpen };

/** Refuse a content too large to be opened again where the files are a folder of the user's */
export function checkSize(path: string, data: string | Blob): void {
  const size = typeof data === 'string' ? textBytes(data) : data.size;
  if (size <= MAX_FILE_BYTES) return;
  const mb = (n: number) => formatNumber(Math.ceil((n / 1024 / 1024) * 10) / 10);
  throw new TranslatedError(() => t('files.tooLargeToSave', { path, size: mb(size), max: mb(MAX_FILE_BYTES) }));
}

/** The character a text file of some programs begins with (a byte order mark). It stays in what is kept; a text read here comes without it */
const MARK = '\ufeff';
const withoutMark = (text: string) => (text.startsWith(MARK) ? text.slice(1) : text);

/** A new version's stamp at `now`, after the current one's (no two of a file's versions share a time) */
const stampAfter = (by: SavedBy, current: Stamp, now = Date.now()): Stamp => ({ at: now <= current.at ? current.at + 1 : now, by });

/** What a new file's record is made from: who saved it, and where it came from */
export interface NewRecord {
  id: string;
  path: string;
  mime: string;
  origin: Origin;
  by: SavedBy;
  /** The conversation it was made in or brought into, and the answer that shows it (images and videos a chat made) */
  conversationId?: string;
  messageId?: string;
}

/** A new file's record (not saved), for its content (a text, or bytes), made at `now` */
function recordFor(o: NewRecord, data: string | Blob, now = Date.now()): FileRecord {
  return {
    id: o.id,
    path: o.path,
    mime: o.mime,
    origin: o.origin,
    ...(o.conversationId ? { conversationId: o.conversationId } : {}),
    ...(o.messageId ? { messageId: o.messageId } : {}),
    createdAt: now,
    updatedAt: now,
    ...(typeof data === 'string' ? { bytes: textBytes(data), preview: withoutMark(data).slice(0, PREVIEW_CHARS) } : { bytes: data.size }),
    current: { at: now, by: o.by }
  };
}

/** A text file's record (not saved); its type the name's unless given */
export const newFile = (o: Omit<NewRecord, 'mime'> & { text: string; mime?: string }): FileRecord => recordFor({ ...o, mime: o.mime ?? textMimeFromName(o.path) }, o.text);

/**
 * A content read to be used: its bytes in memory (bytes.ts), so they stay as they were whatever is written to the file
 * after. A backup copies them itself (export.ts)
 */
async function used<C extends Content>(reading: Promise<C | undefined>): Promise<C | Blob | undefined> {
  const c = await reading;
  return c instanceof Blob ? inMemory(c) : c;
}

/** A content, from memory (a temporary file) or the store; a thumbnail typed as it is made */
const content = (id: string, slot: Slot): Promise<Content | undefined> => used(userFs.read(id, slot, slot === 'thumb' ? THUMB_MIME : undefined));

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
  return written(f.id);
}

/** A file's entry just after it was written */
function written(id: string): FileEntry {
  const e = catalogFile(id);
  if (!e) throw new Error(`No file ${id}`);
  return e;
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
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D context');
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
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

/** The thumbnail of a content of a type, as its contents take it: an image's, or one made from a video's frame (poster) */
async function thumbOf(mime: string, data: string | Blob, poster?: Blob): Promise<Pick<Contents, 'thumb'>> {
  const from = poster ?? (mime.startsWith('image/') && data instanceof Blob ? data : undefined);
  const thumb = from && (await makeThumb(from));
  return thumb ? { thumb } : {};
}

/** Whether a file's thumbnail is a picture of the view of its current version (an HTML page's, a 3D model's) */
export const hasPageThumb = (f: FileRecord | FileEntry): boolean => f.thumbOf === f.current.at;

/**
 * Keep a picture of an HTML page's or a 3D model's view (from the sandbox: drawn again here, at most THUMB_SIZE long) as its file's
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
export interface NewBytes extends Omit<NewRecord, 'path' | 'by'> {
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
  const thumb = await thumbOf(meta.mime, blob, poster);
  // The path is chosen and saved in one turn of the queue, so two files saved in the same second get two names
  return withTakenPaths(async (space) => {
    const ext = extOfMime(meta.mime);
    const path = freePath(fitPath(cleanFileName((meta.folder ?? '') + (meta.name ?? timeName(now, ext)), ext)), space);
    const f = recordFor({ ...meta, path, by: meta.origin.kind === 'made' ? 'model' : 'upload' }, blob, now);
    return write(f, { current: blob, ...thumb }, temporary);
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

export { keepVersions, VERSIONS_KEPT } from './catalog';

/** Let every file's versions beyond the number kept go now (after it was lowered) */
export async function trimVersions(): Promise<void> {
  await ensureCatalog();
  await userFs.trimVersions();
}

/** A text file's current text ('' when there is none) */
export async function readText(id: string): Promise<string> {
  const c = await content(id, 'current');
  return typeof c === 'string' ? withoutMark(c) : '';
}

/**
 * A text that takes the place of a file's, by a writer that read it without its mark (an editor, a model's file tools):
 * with the mark the file begins with
 */
async function asMarked(id: string, text: string): Promise<string> {
  const now = await userFs.read(id, 'current');
  return typeof now === 'string' && now.startsWith(MARK) && !text.startsWith(MARK) ? MARK + text : text;
}

/**
 * A version of a file, named by its stamp's time (the current one, or one of the earlier ones it keeps): a text as its
 * text, other bytes typed by that version's type; undefined when it is not kept
 */
export async function readVersion(id: string, at: number): Promise<string | Blob | undefined> {
  await ensureCatalog();
  const c = await used(userFs.readVersion(id, at));
  return typeof c === 'string' ? withoutMark(c) : c;
}

/** A file's versions kept, the current one first */
export async function listVersions(id: string): Promise<Version[]> {
  await ensureCatalog();
  return userFs.listVersions(id);
}

/** The picture of the view of a version of an HTML page or a 3D model, when one was taken while it was current */
export async function readPicture(id: string, at: number): Promise<Blob | undefined> {
  await ensureCatalog();
  return used(userFs.readPicture(id, at));
}

/** The current texts of several text files, by id, read together ('' for one with none) */
export async function readTexts(ids: string[]): Promise<Map<string, string>> {
  return new Map([...(await userFs.readTexts(ids))].map(([id, text]) => [id, withoutMark(text)]));
}

/** A file's current content as it is kept: a text as its text, other bytes typed by its type; null when it is not stored in this browser */
export async function readStored(id: string): Promise<string | Blob | null> {
  await ensureCatalog();
  if (!catalogFile(id)) return null;
  return (await content(id, 'current')) ?? null;
}

/** A file's current content as bytes, typed by its type (a text as UTF-8); null when it is not stored in this browser */
export async function readBytes(id: string): Promise<Blob | null> {
  await ensureCatalog();
  const f = catalogFile(id);
  if (!f) return null;
  const c = await content(id, 'current');
  if (c === undefined) return null;
  return typeof c === 'string' ? new Blob([c], { type: f.mime }) : c;
}

/**
 * A file's thumbnail: an image's (made when first needed for an image stored without one), a video's, or a picture of
 * the view of an HTML page or a 3D model of its current version; null when there is none
 */
export async function readThumb(id: string): Promise<Blob | null> {
  await ensureCatalog();
  const f = catalogFile(id);
  if (!f || (!hasPageThumb(f) && f.kind !== 'image' && f.kind !== 'video')) return null;
  const had = await content(id, 'thumb');
  if (had instanceof Blob) return had;
  if (f.kind !== 'image') return null;
  const full = await readBytes(id);
  const thumb = full && (await makeThumb(full));
  const node = tree.get(id);
  if (!thumb || !node) return thumb ?? full;
  await userFs.commit([{ op: 'put', node, contents: { thumb } }]);
  return thumb;
}

/**
 * Save a new current text. The one it replaces becomes the version before, unless amend (appending to a file being
 * written, a page saving its data again): then the current version is amended, and the one before stays as it was. now: its
 * time, when the caller must know it before the change is heard of (after the current version's, or that one's next)
 */
export async function setText(id: string, text: string, by: SavedBy, amend = false, now = Date.now()): Promise<TextEntry> {
  await ensureCatalog();
  const got = catalogFile(id);
  if (!got) throw new Error(`No file ${id}`);
  const f = asText(got);
  const kept = await asMarked(id, text);
  const stamp = stampAfter(by, f.current, now);
  const next: TextEntry = { ...f, current: stamp, bytes: textBytes(kept), preview: withoutMark(text).slice(0, PREVIEW_CHARS), updatedAt: stamp.at, ...(amend ? {} : { previous: f.current }) };
  return asText(await write(next, { current: kept }, isTemporary(id)));
}

/** Save a new file of bytes at the path it names (the caller checked it is free) */
export async function createBytes(o: NewRecord, data: Blob, temporary = false): Promise<FileEntry> {
  await ensureCatalog();
  checkSize(o.path, data);
  return write(recordFor(o, data), { current: data, ...(await thumbOf(o.mime, data)) }, temporary);
}

/**
 * A file with a new current content, a text or bytes, of the type `mime` (a file is what was last written to it, as on
 * a disk): the version it replaces becomes the one before (for undo), and an image's thumbnail is made again (the
 * image itself where none can be made, so the one before is not shown for it)
 */
async function withContent(n: FileNode, data: string | Blob, mime: string, by: SavedBy, now: number, amend = false): Promise<{ node: FileNode; contents: Contents }> {
  const text = typeof data === 'string' ? data : undefined;
  const { preview: _p, ...rest } = n;
  const current = stampAfter(by, n.current, now);
  return {
    node: {
      ...rest,
      mime,
      bytes: typeof data === 'string' ? textBytes(data) : data.size,
      ...(text !== undefined ? { preview: withoutMark(text).slice(0, PREVIEW_CHARS) } : {}),
      updatedAt: current.at,
      current,
      ...(amend ? {} : { previous: n.current })
    },
    contents: { current: data, ...(mime.startsWith('image/') && data instanceof Blob ? { thumb: data } : {}), ...(await thumbOf(mime, data)) }
  };
}

/**
 * Save a new current content of any type at a file's path, which becomes what it holds (withContent); amended, it
 * takes the current version's place instead of making one (an edit saved as it goes)
 */
export async function setContent(id: string, data: string | Blob, mime: string, by: SavedBy, amend = false): Promise<FileEntry> {
  await ensureCatalog();
  const n = tree.get(id);
  if (n?.kind !== 'file') throw new Error(`No file ${id}`);
  checkSize(tree.pathOf(id), data);
  const { node, contents } = await withContent(n, typeof data === 'string' ? await asMarked(id, data) : data, mime, by, Date.now(), amend);
  await userFs.commit([{ op: 'put', node, contents }], { held: isTemporary(id) });
  return written(id);
}

/** These files put in the trash, deleted at `at` (a temporary chat's are removed: memory keeps no trash) */
function toTrash(ids: readonly NodeId[], at: number): StoreOp {
  const files = ids.flatMap((id) => {
    const node = tree.get(id);
    return node?.kind === 'file' ? [{ node, path: tree.pathOf(id), at }] : [];
  });
  return { op: 'trash', files };
}

/**
 * Delete files: into the trash (trash.ts), but a temporary chat's, which go at once. One too large to open stays: an
 * error names those, once the rest is deleted
 */
export async function deleteFiles(ids: string[]): Promise<void> {
  await ensureCatalog();
  const large = (id: string) => {
    const f = catalogFile(id);
    return !!f && tooLargeToOpen(f);
  };
  const there = ids.filter((id) => catalogFile(id) && !large(id));
  if (there.length) await userFs.commit([toTrash(there, Date.now())]);
  const kept = ids.filter(large);
  if (kept.length) throw tooLargeForTrash(kept.map((id) => tree.pathOf(id)));
}

/**
 * Put a file in the trash back where it was, with its id, so what showed it shows it again: at its path (a free name
 * next to it, the way a copy is named, when that is taken; the folders of the path made again), with its contents.
 * Undefined when it is not in the trash
 */
export function restoreFile(id: string): Promise<FileEntry | undefined> {
  return withTakenPaths(async (space) => {
    const got = await trashed(id);
    if (!got) return undefined;
    if (got.current === undefined) throw new Error(`${got.record.path} has no content in the trash`);
    return outOfTrash(got.record, got.current, space);
  });
}

async function outOfTrash(record: TrashRecord, current: Content, space: PathSpace): Promise<FileEntry> {
  const path = freePath(record.path, space);
  const { parent, made } = folderFor(folderOf(path), Date.now());
  const node: FileNode = { ...record.node, parent, name: baseName(path) };
  await userFs.commit([...made.map((d) => ({ op: 'put' as const, node: d })), { op: 'put', node, contents: { current } }]);
  await leaveTrash(record.id);
  return written(record.id);
}

/**
 * A change to the Files tab's files and folders, by node (a command line's, as lib/session.ts sorts them): a folder
 * made, a file made with its content (text, or bytes of `mime`), a file's new content and the type it makes it (origin: content from outside, which marks a file made here), a node
 * put in another folder or under another name (a file of bytes with the type its bytes and that name make), a node
 * removed (a folder with all that was in it, which come as changes of their own)
 */
export type NodeChange =
  | { op: 'mkdir'; id: NodeId; parent: NodeId | null; name: string }
  | { op: 'create'; id: NodeId; parent: NodeId | null; name: string; data: string | Blob; mime: string; origin: Origin; conversationId?: string }
  | { op: 'write'; id: NodeId; data: string | Blob; mime: string; origin?: Origin }
  | { op: 'move'; id: NodeId; parent: NodeId | null; name: string; mime?: string }
  | { op: 'remove'; id: NodeId };

/**
 * Make changes all at once, or none: none when a node in `expect` changed since its time there (its updatedAt when it
 * was read: VfsError EAGAIN), or when the tree would not take them (a name taken …). A file's new content keeps the
 * version it replaces as the one before (for undo: withContent); a text file put under another name takes the type the
 * name gives; new nodes of a temporary chat are held in memory only. Where the files are a folder of the user's, the disk
 * may stop them partway: what was made until then stays (StoppedPartway)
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
      checkSize(c.name, c.data);
      nodes.set(c.id, nodeOf(recordFor({ ...c, path: c.name, by: o.by }, c.data, now), c.parent, c.name));
      contents.set(c.id, { current: c.data, ...(await thumbOf(c.mime, c.data)) });
    } else if (c.op === 'move') {
      const n = node(c.id);
      const mime = n.kind === 'file' ? (c.mime ?? (isTextMime(n.mime) ? textMimeFromName(c.name) : undefined)) : undefined;
      nodes.set(c.id, { ...n, parent: c.parent, name: c.name, ...(mime ? { mime } : {}) });
    } else {
      const n = node(c.id);
      if (n.kind !== 'file') throw new VfsError('EISDIR', tree.pathOf(c.id));
      checkSize(tree.pathOf(c.id), c.data);
      const w = await withContent(n, c.data, c.mime, o.by, now);
      const marks = c.origin && c.origin.kind !== 'made' && (n.attrs.origin?.kind ?? 'made') === 'made';
      const outside = marks ? { attrs: { ...w.node.attrs, origin: c.origin } } : {};
      nodes.set(c.id, { ...w.node, ...outside });
      contents.set(c.id, w.contents);
    }
  }
  const ops: StoreOp[] = [...nodes.values()].map((n) => ({ op: 'put' as const, node: n, ...(contents.has(n.id) ? { contents: contents.get(n.id) } : {}) }));
  // Files into the trash, folders removed
  const folders = removed.filter((id) => tree.get(id)?.kind === 'dir');
  if (removed.length > folders.length) ops.push(toTrash(removed, now));
  if (folders.length) ops.push({ op: 'remove', ids: folders });
  await withTakenPaths(() => userFs.commit(ops, { held: o.temporary, expect: o.expect }));
}


/** The folder of the user's the files are kept in, where they are kept in one (the desktop app's Files folder, or one picked in the browser) */
export const filesFolder = () => fileStore.folder;
/** Choosing where the files are kept, where the user can */
export { folderChoice } from '#file-store';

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
  if (parent === null) throw new Error(`Not a folder: '${path}'`);
  if (made.length) await userFs.commit(made.map((d) => ({ op: 'put', node: d })), { held: temporary });
  return parent;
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
async function* exportFolders(): AsyncGenerator<ExportedFolder> {
  await ensureCatalog();
  const out: ExportedFolder[] = [];
  for (const n of tree.all()) if (n.kind === 'dir' && !isTemporary(n.id)) out.push({ path: tree.pathOf(n.id), createdAt: n.createdAt, updatedAt: n.updatedAt });
  yield* out.sort(byPath);
}

/** Keep only well-formed folders: a path that fits, cleaned as a working folder's is */
export function cleanFolders(raw: unknown): ExportedFolder[] {
  if (!Array.isArray(raw)) return [];
  const at = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Date.now());
  return raw
    .flatMap((f: unknown) => {
      if (!isRecord(f)) return [];
      const path = typeof f.path === 'string' ? cleanFolderName(f.path) : '';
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
  return { id: parent ?? undefined, made: made.length > 0 };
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

// ---- backup: a file with its content and the version before its last change (text, or bytes: an entry of the zip) ----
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

/** Whether a backup is to hold a file; binary: files other than text too (they are large: the user chooses) */
const backedUp = (f: FileEntry, binary: boolean) => !isTemporary(f.id) && (binary || f.kind === 'text');

/** The paths of the files a backup leaves out, too large to open */
export const leftOutOfBackup = async (binary: boolean): Promise<string[]> => (await listFiles()).filter((f) => backedUp(f, binary) && tooLargeToOpen(f)).map((f) => f.path);

/** Every stored file a backup holds, with its contents: as it is when its turn comes, for files change meanwhile */
async function* exportFiles(binary: boolean): AsyncGenerator<ExportedFile> {
  for (const { id } of await listFiles()) {
    const f = await getFile(id);
    if (!f || !backedUp(f, binary) || tooLargeToOpen(f)) continue;
    const version = async (at: number): Promise<{ text: string } | { data: Blob } | undefined> => {
      const c = await userFs.readVersion(f.id, at);
      if (c === undefined) return undefined;
      if (f.kind === 'text') return { text: typeof c === 'string' ? c : '' };
      // A File, so the zip entry it becomes is named with the file's extension
      return { data: new File([c instanceof Blob ? c : ''], baseName(f.path), { type: f.mime }) };
    };
    const now = (await version(f.current.at)) ?? (f.kind === 'text' ? { text: '' } : { data: new File([], baseName(f.path), { type: f.mime }) });
    const before = f.previous && (await version(f.previous.at));
    yield {
      id: f.id,
      path: f.path,
      mime: f.mime,
      origin: f.origin,
      ...(f.conversationId ? { conversationId: f.conversationId } : {}),
      ...(f.messageId ? { messageId: f.messageId } : {}),
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
      current: { at: f.current.at, by: f.current.by, ...now },
      ...(f.previous && before ? { previous: { at: f.previous.at, by: f.previous.by, ...before } } : {})
    };
  }
}

const MIME = /^[\w.+-]{1,60}\/[\w.+-]{1,60}$/;

/** Keep only well-formed files: a path that fits, and a text file with texts, any other with bytes (a zip entry the backup has) */
export function cleanFiles(raw: unknown, entries: ReadonlyMap<string, Blob>): ExportedFile[] {
  if (!Array.isArray(raw)) return [];
  const at = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Date.now());
  const out: ExportedFile[] = [];
  for (const f of raw) {
    if (!isRecord(f) || typeof f.id !== 'string' || typeof f.path !== 'string' || typeof f.mime !== 'string' || !MIME.test(f.mime)) continue;
    const mime = f.mime;
    const text = isTextMime(mime);
    const version = (v: unknown): ExportedVersion | undefined => {
      if (!isRecord(v)) return undefined;
      const stamp: Stamp = { at: at(v.at), by: isOneOf(['user', 'page', 'upload', 'outside'], v.by) ? v.by : 'model' };
      if (text) return typeof v.text === 'string' ? { ...stamp, text: v.text } : undefined;
      const data = isRecord(v.data) && typeof v.data.file === 'string' ? entries.get(v.data.file) : undefined;
      return data ? { ...stamp, data: data.slice(0, data.size, mime) } : undefined;
    };
    const current = version(f.current);
    if (!current) continue;
    const previous = version(f.previous);
    const path = cleanFileName(f.path, text ? 'md' : extOfMime(mime));
    if (!pathFits(path)) continue;
    const o = fieldsOf(f.origin);
    const origin: Origin = o.kind === 'web' && typeof o.url === 'string' && o.url.startsWith('https://') ? { kind: 'web', url: o.url.slice(0, 2000) } : o.kind === 'upload' ? { kind: 'upload' } : { kind: 'made' };
    out.push({
      id: f.id,
      path,
      // A text file's type is its extension's, whatever the backup says
      mime: text ? textMimeFromName(path) : mime,
      origin,
      ...(typeof f.conversationId === 'string' ? { conversationId: f.conversationId } : {}),
      ...(typeof f.messageId === 'string' ? { messageId: f.messageId } : {}),
      createdAt: at(f.createdAt),
      updatedAt: at(f.updatedAt),
      current,
      ...(previous ? { previous } : {})
    });
  }
  return out;
}

/**
 * Add the files that do not exist yet, each at its path, or with a number when that is in use (principles §3: what the
 * user brings in gets the number); returns how many were added. One in the trash comes back from there, as it was
 * deleted: the backup may be older than what was written since. One whose path has no room for a number is left out
 */
function importFiles(files: ExportedFile[]): Promise<number> {
  return withTakenPaths(async (space) => {
    let added = 0;
    for (const f of files) {
      if (catalogFile(f.id)) continue;
      let path: string;
      try {
        const inTrash = await trashed(f.id);
        if (inTrash?.current !== undefined) {
          await outOfTrash(inTrash.record, inTrash.current, space);
          added++;
          continue;
        }
        path = freePath(f.path, space);
      } catch (e) {
        if (e instanceof TranslatedError) continue;
        throw e;
      }
      const { current, previous, ...rest } = f;
      const body = (v: ExportedVersion) => ('text' in v ? v.text : v.data);
      const record = (v: ExportedVersion, before?: Stamp): FileRecord => {
        const data = body(v);
        return {
          ...rest,
          path,
          bytes: typeof data === 'string' ? textBytes(data) : data.size,
          ...(typeof data === 'string' ? { preview: data.slice(0, PREVIEW_CHARS) } : {}),
          current: { at: v.at, by: v.by },
          ...(before ? { previous: before } : {})
        };
      };
      // The version before first, which the current one then replaces (the filesystem keeps it); taken for the next one's path
      if (previous && previous.at < current.at) await write(record(previous), { current: body(previous) }, false);
      await write(record(current, previous && previous.at < current.at ? { at: previous.at, by: previous.by } : undefined), { current: body(current) }, false);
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
  countMadeIn: async (id) => (await storedMadeIn(id)).length,
  // The new chat may have been made temporary, or kept after all, since a file was brought into it. (A file brought into
  // a chat not saved yet was so since the app started, with the catalog loaded)
  async onConversationAdded(id, { temporary }) {
    if (catalogLoaded()) await userFs.keep(allFiles().flatMap((f) => (f.conversationId === id ? [f.id] : [])), temporary);
  },
  // Files outlive the conversation they were made in unless the user deletes them with it; a temporary chat's go with it
  async onConversationDeleted(id, { temporary, withItems }) {
    if (temporary) await forgetTemporaryFiles(id);
    else if (withItems) await deleteFiles(await storedMadeIn(id));
  }
};
