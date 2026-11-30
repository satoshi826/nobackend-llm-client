// File storage: every file the app keeps, of any type: documents a model wrote, images and videos a chat made, files
// the user brought in, data a page saved. A file's record (files) holds what lists show; its contents live apart
// (contents.ts): the current one, the one before its last change (for undo), nothing older, and a thumbnail for images
// and videos. A text is kept as text, anything else as bytes. Lists and path checks read the catalog (catalog.ts),
// which these writers keep up to date; a content is read only when it is needed. Files of temporary chats stay in
// memory. With a passphrase, records are encrypted (sealed.ts), and contents in contents.ts.
import { db, PREVIEW_CHARS, textBytes, type FileRecord, type Origin, type SavedBy, type Stamp } from './schema';
import { currentDataKey, seal, unseal } from './sealed';
import type { DataKey } from '../crypto/data';
import type { DataTable } from './data-tables';
import { filesChanged } from './changes';
import { allFiles, catalogFile, dropFile, ensureCatalog, isTemporary, putFile as catalogPut, recordOf, resetCatalog, withTakenPaths, type FileEntry, type TextEntry } from './catalog';
import { baseName, cleanFileName, extOfMime, fitPath, freePath, isTextMime, pathFits, textMimeFromName, timeName } from '../paths';
import { forgetContents, holdContents, readContent, readCurrentTexts, removeContents, resealContents, writeContents, type Contents } from './contents';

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

/** Write a record with the contents that changed with it (or keep them in memory, for a temporary file) */
async function write(f: FileRecord, contents: Contents, inMemory: boolean): Promise<FileEntry> {
  if (inMemory) holdContents(f.id, contents);
  else {
    const key = currentDataKey();
    const rec = await seal('files', recordOf(f), key);
    await writeContents(f.id, contents, key, () => db().files.put(rec));
  }
  const e = catalogPut(recordOf(f), inMemory);
  filesChanged();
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

/** A small copy for grids and previews (null where the browser cannot draw off screen, or for what is no picture) */
async function makeThumb(blob: Blob): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, THUMB_SIZE / Math.max(bmp.width, bmp.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    // WebP keeps transparency (background removal); a browser that cannot write it gives PNG
    const thumb = await canvas.convertToBlob({ type: THUMB_MIME, quality: 0.8 });
    return thumb.size < blob.size ? thumb : blob;
  } catch {
    return null;
  }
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
  const c = await readContent(id, which, '');
  return typeof c === 'string' ? c : '';
}

/** The current texts of several text files, by id (read together) */
export const readTexts = readCurrentTexts;

/**
 * A file's current content (or the one before its last change) as bytes, typed by its type (a text as UTF-8); null
 * when it is not stored in this browser
 */
export async function readBytes(id: string, which: 'current' | 'previous' = 'current'): Promise<Blob | null> {
  await ensureCatalog();
  const f = catalogFile(id);
  if (!f) return null;
  const c = await readContent(id, which, f.mime);
  if (c === undefined) return null;
  return typeof c === 'string' ? new Blob([c], { type: f.mime }) : c;
}

/** An image's or a video's thumbnail (made when first needed for an image stored without one); null when there is none */
export async function readThumb(id: string): Promise<Blob | null> {
  await ensureCatalog();
  const f = catalogFile(id);
  if (!f || (f.kind !== 'image' && f.kind !== 'video')) return null;
  const had = await readContent(id, 'thumb', THUMB_MIME);
  if (had instanceof Blob) return had;
  if (f.kind === 'video') return null;
  const full = await readBytes(id);
  const thumb = full && (await makeThumb(full));
  if (!thumb) return full;
  if (isTemporary(id)) holdContents(id, { thumb });
  else await writeContents(id, { thumb }, currentDataKey());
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
  for (const id of ids) dropFile(id);
  await removeContents(ids, () => db().files.bulkDelete(ids));
  filesChanged();
}

export const isTemporaryFile = (id: string): boolean => isTemporary(id);

/** Files of a temporary chat disappear with it */
export function forgetTemporaryFiles(conversationId: string) {
  for (const f of allFiles()) {
    if (f.conversationId !== conversationId || !isTemporary(f.id)) continue;
    forgetContents(f.id);
    dropFile(f.id);
  }
  filesChanged();
}

/** How many stored files there are, and their bytes: all, or text files (text) or the others */
export async function fileUsage(text?: boolean): Promise<{ count: number; bytes: number }> {
  const files = (await listFiles()).filter((f) => !isTemporary(f.id) && (text === undefined || (f.kind === 'text') === text));
  return { count: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0) };
}

/** Encrypt (to: a key) or decrypt (to: null) every file record and content; safe to re-run after an interruption */
async function resealFiles(from: DataKey | null, to: DataKey | null, onProgress?: (done: number, total: number) => void): Promise<void> {
  // Converted first (under the old key), so nothing in an older shape is written in the clear
  await ensureCatalog();
  const rows = await db().files.toArray();
  let done = 0;
  for (const raw of rows) {
    const rec = await seal('files', await unseal(raw, from), to);
    await resealContents(raw.id, from, to, () => db().files.put(rec));
    onProgress?.(++done, rows.length);
  }
  resetCatalog();
}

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
    const content = async (which: 'current' | 'previous'): Promise<{ text: string } | { data: Blob }> => {
      if (f.kind === 'text') return { text: await readText(f.id, which) };
      const c = await readContent(f.id, which, f.mime);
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
      current: { ...f.current, ...(await content('current')) },
      ...(f.previous ? { previous: { ...f.previous, ...(await content('previous')) } } : {})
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
    // held as bytes in a backup from before, comes in as bytes and is kept as text as the catalog loads it (convert.ts)
    const wasBytes = !/^(text\/|application\/(json|xml)$|image\/svg\+xml$)/.test(f.mime) && isStr(f.current?.data?.file);
    const text = isTextMime(f.mime) && !wasBytes;
    const version = (v: any): ExportedVersion | undefined => {
      if (!v || typeof v !== 'object') return undefined;
      const stamp: Stamp = { at: Number.isFinite(v.at) ? v.at : Date.now(), by: v.by === 'user' || v.by === 'upload' ? v.by : 'model' };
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

/** Add files that do not exist yet; returns how many were added (paths two files share are numbered afterwards) */
async function importFiles(files: ExportedFile[]): Promise<number> {
  let n = 0;
  const key = currentDataKey();
  for (const f of files) {
    if (await db().files.get(f.id)) continue;
    const { current, previous, ...rest } = f;
    const content = (v: ExportedVersion) => ('text' in v ? v.text : v.data);
    const record: FileRecord = {
      ...rest,
      bytes: 'text' in current ? textBytes(current.text) : current.data.size,
      ...('text' in current ? { preview: current.text.slice(0, PREVIEW_CHARS) } : {}),
      current: { at: current.at, by: current.by },
      ...(previous ? { previous: { at: previous.at, by: previous.by } } : {})
    };
    const rec = await seal('files', record, key);
    await writeContents(f.id, { current: content(current), ...(previous ? { previous: content(previous) } : {}) }, key, () => db().files.put(rec));
    n++;
  }
  // Read again with what came in
  if (n) {
    resetCatalog();
    filesChanged();
  }
  return n;
}

export const filesTable: DataTable<ExportedFile> = {
  key: 'files',
  exportRows: ({ includeBinary }) => exportFiles(includeBinary),
  clean: (raw, { files }) => cleanFiles(raw, files),
  importRows: (rows) => importFiles(rows),
  reseal: resealFiles,
  countMadeIn: (id) => db().files.where('conversationId').equals(id).count(),
  // Files outlive the conversation they were made in unless the user deletes them with it; a temporary chat's go with it
  async onConversationDeleted(id, { temporary, withItems }) {
    if (temporary) forgetTemporaryFiles(id);
    else if (withItems) await deleteFiles((await db().files.where('conversationId').equals(id).primaryKeys()) as string[]);
  }
};
