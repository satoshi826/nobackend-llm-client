// What lists show: files without their contents, from the catalog (lib/db/catalog.ts), and searching them
import { effect, signal } from '@preact/signals';
import * as fdb from '../../../lib/db/files';
import { catalogFile, catalogLoaded, ensureCatalog, type FileEntry, type FolderEntry } from '../../../lib/db/catalog';
import { filesVersion } from '../../../state/stored';
import { pdfText } from '../extract';

export const fileList = signal<FileEntry[] | null>(null);
/** Every folder, those with nothing in them too, as fileList is loaded */
export const folderList = signal<FolderEntry[]>([]);

/** Bring the lists up to date (the catalog is in memory once loaded, so this is cheap) */
export async function refreshFiles(): Promise<void> {
  const [files, folders] = await Promise.all([fdb.listFiles(), fdb.listFolders()]);
  fileList.value = files;
  // The same list while no folder came, went or changed: what derives from it is not worked out again
  if (folders.length !== folderList.peek().length || folders.some((f, i) => f !== folderList.peek()[i])) folderList.value = folders;
}

// A list already shown follows every change to the stored files (whoever made it)
effect(() => {
  void filesVersion.value;
  if (fileList.peek()) void refreshFiles();
});

export const getFile = fdb.getFile;

/** Bumped each time the catalog is loaded (also after an import), for what reads it before files change */
export const catalogLoads = signal(0);

/**
 * A stored file as the catalog has it now, read again as files change: the same entry while it does not change.
 * undefined while the catalog loads, null when there is no such file
 */
export function fileEntry(id: string): FileEntry | null | undefined {
  void filesVersion.value;
  void catalogLoads.value;
  if (!catalogLoaded()) {
    void ensureCatalog().then(() => catalogLoads.value++, () => {});
    return undefined;
  }
  return catalogFile(id) ?? null;
}

/** Lowercased texts for searching inside files, by id with the change they belong to (read the first time a search needs them) */
const searchTexts = new Map<string, { at: number; text: string }>();

/** The text files whose whole text holds `query` (read only for a search: lists carry no texts) */
export async function searchContents(query: string): Promise<Set<string>> {
  const q = query.trim().toLowerCase();
  const files = (await fdb.listFiles()).filter((f) => f.kind === 'text');
  const stale = files.filter((f) => searchTexts.get(f.id)?.at !== f.updatedAt);
  for (let i = 0; i < stale.length; i += 200) {
    const part = stale.slice(i, i + 200);
    const texts = await fdb.readTexts(part.map((f) => f.id));
    for (const f of part) searchTexts.set(f.id, { at: f.updatedAt, text: (texts.get(f.id) ?? '').toLowerCase() });
  }
  return new Set(files.filter((f) => searchTexts.get(f.id)?.text.includes(q)).map((f) => f.id));
}
/** A file's current text (or the one before its last change) */
export const readText = fdb.readText;

/** PDFs' texts, by id with the change they belong to (taken out the first time they are needed) */
const pdfTexts = new Map<string, { at: number; text: Promise<string> }>();

/**
 * What a model reads of a file as text: a text file's text, or the text in a PDF (taken out by pdf.js when first
 * needed, kept while the app is open). Throws when a PDF holds no text; '' for any other file
 */
export async function textOf(f: FileEntry): Promise<string> {
  if (f.kind === 'text') return fdb.readText(f.id);
  if (f.kind !== 'pdf') return '';
  const had = pdfTexts.get(f.id);
  if (had?.at === f.updatedAt) return had.text;
  const text = fdb.readBytes(f.id).then((data) => (data ? pdfText(data) : ''));
  pdfTexts.set(f.id, { at: f.updatedAt, text });
  // A failure is not kept: the next read tries again
  text.catch(() => pdfTexts.delete(f.id));
  return text;
}

/** How many stored files there are, and their bytes: all, or text files (text) or the others */
export const fileUsage = fdb.fileUsage;
