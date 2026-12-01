// The file store of the desktop app (desktop/): the files are one folder on disk, the Files folder, which the shell
// reaches for the app page through its endpoints (desktop/src-tauri/src/files.rs). Only current contents are there.
// Each file's record, the content before its last change and the thumbnail stay in the browser's database as the
// web's store keeps them (file-store.web.ts), the record with the version of the content on disk it describes.
// What another program changes in the folder comes in as from outside: the record is made again from the disk (an
// upload, saved by 'outside'), and the content before and the thumbnail are dropped.
import { db, PREVIEW_CHARS, type FileRecord } from './schema';
import { seal } from './sealed';
import { removeContents } from './contents';
import { fileStore as records } from './file-store.web';
import { changedOutside, type FileStore, type OutsideChange } from './file-store';
import { TranslatedError } from '../i18n';
import { t } from './messages';
import { fileMime, isTextMime, pathFits, pathKey, SNIFF_BYTES } from '../paths';

/** A record as this store keeps it: with the version of the content on disk it describes */
type Kept = FileRecord & { disk: string };

/** A file of the folder, as the shell lists it */
interface Listed {
  path: string;
  size: number;
  /** Last changed (ms) */
  mtime: number;
  version: string;
}

/** Reads of the disk made at once (the first listing of a folder another program filled reads each new file's start) */
const READS_AT_ONCE = 8;

async function call(endpoint: string, params: Record<string, string>, init: RequestInit = {}): Promise<Response> {
  return fetch(`/__files/${endpoint}?${new URLSearchParams(params)}`, { ...init, headers: { 'X-NBL-Native': '1', ...init.headers } });
}

async function listDisk(): Promise<{ root: string; at: number; files: Listed[] }> {
  const r = await call('list', {});
  if (!r.ok) throw new Error(`The Files folder could not be read (${r.status})`);
  return r.json();
}

/** Every stored file by id, as the store last saved or heard of it */
const known = new Map<string, Kept>();
/** The folder, as the user knows it, and the count of changes the last listing came after */
let root = '';
let listedAt = 0;
/** Asks the watch to read the folder again now (set while one runs) */
let wake: (() => void) | null = null;

let queue: Promise<unknown> = Promise.resolve();
/** Writes and readings of the folder, one at a time: a listing never sees a write of the app half done */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn);
  queue = run.catch(() => undefined);
  return run;
}

async function each<T>(items: T[], fn: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, items.length) }, worker));
}

const recordOf = ({ disk: _d, ...r }: Kept): FileRecord => r;

/**
 * The record of a file another program made or changed (had: its record before), from its start: its type as a file
 * brought in gets it, and a text's preview. Null when it is gone meanwhile
 */
async function fromDisk(l: Listed, had: Kept | undefined): Promise<Kept | null> {
  // A type its name gives that is no text needs no read
  let mime = await fileMime(l.path, new Blob());
  let preview: string | undefined;
  if (isTextMime(mime)) {
    const r = await call('read', { path: l.path, limit: String(SNIFF_BYTES + 1) });
    if (!r.ok) return null;
    const head = await r.blob();
    mime = await fileMime(l.path, head);
    // Four bytes at most per character
    if (isTextMime(mime)) preview = (await head.slice(0, PREVIEW_CHARS * 4).text()).slice(0, PREVIEW_CHARS);
  }
  return {
    id: had?.id ?? crypto.randomUUID(),
    path: l.path,
    mime,
    origin: { kind: 'upload' },
    ...(had?.conversationId ? { conversationId: had.conversationId } : {}),
    ...(had?.messageId ? { messageId: had.messageId } : {}),
    createdAt: had?.createdAt ?? l.mtime,
    updatedAt: l.mtime,
    bytes: l.size,
    current: { at: l.mtime, by: 'outside' },
    ...(preview !== undefined ? { preview } : {}),
    // The listing's version, not the read's: a change after the listing is read again with the next one
    disk: l.version
  };
}

async function putRecords(recs: Kept[]) {
  const rows = await Promise.all(recs.map((r) => seal('files', r)));
  if (rows.length) await db().files.bulkPut(rows);
}

/**
 * Bring the records in line with the folder as listed: a file whose version differs, or that has no record, is made
 * again from the disk (one path, one file: a listed path that does not fit the app's limits is left out), a record
 * with no file goes. Saves and returns what changed
 */
async function reconcile(listed: Listed[]): Promise<OutsideChange> {
  const byKey = new Map([...known.values()].map((r) => [pathKey(r.path), r]));
  const put: Kept[] = [];
  const kept = new Set<string>();
  await each(
    listed.filter((l) => pathFits(l.path)),
    async (l) => {
      const had = byKey.get(pathKey(l.path));
      if (had?.disk === l.version) {
        kept.add(had.id);
        // Renamed outside in case only: the disk's spelling
        if (had.path !== l.path) put.push({ ...had, path: l.path });
        return;
      }
      const rec = await fromDisk(l, had);
      if (!rec) return;
      kept.add(rec.id);
      put.push(rec);
    }
  );
  const removed = [...known.keys()].filter((id) => !kept.has(id));
  // The content before and the thumbnail belonged to the content another program replaced
  const replaced = put.filter((r) => known.get(r.id) && known.get(r.id)!.disk !== r.disk).map((r) => r.id);
  if (replaced.length) await removeContents(replaced);
  if (removed.length) await records.remove(removed);
  await putRecords(put);
  for (const id of removed) known.delete(id);
  for (const r of put) known.set(r.id, r);
  return { put: put.map(recordOf), removed };
}

/** Read the folder again: what changed outside the app since it was last read */
async function refresh(): Promise<OutsideChange> {
  const disk = await listDisk();
  listedAt = disk.at;
  return reconcile(disk.files);
}

/** Hear of a change outside the app now, not when the shell tells it (a write refused, a read of a newer content) */
const hearNow = () => wake?.();

function refusal(r: Response, path: string): Error {
  if (r.status === 412) {
    hearNow();
    return changedOutside(path);
  }
  if (r.status === 400) return new TranslatedError(() => t('files.badName', { path }));
  return new Error(`${path} could not be saved in the Files folder (${r.status})`);
}

/** Write a content at a path: over the version given, or as a new file. Returns its new version */
async function writeDisk(path: string, data: string | Blob, over: string | undefined): Promise<string> {
  const r = await call('write', { path }, { method: 'PUT', body: data, headers: over ? { 'If-Match': over } : { 'If-None-Match': '*' } });
  if (!r.ok) throw refusal(r, path);
  return r.headers.get('ETag')!;
}

async function moveDisk(from: string, to: string) {
  const r = await call('move', { from, to }, { method: 'POST' });
  if (!r.ok) throw refusal(r, to);
}

async function readDisk(rec: Kept): Promise<Blob | undefined> {
  const r = await call('read', { path: rec.path });
  if (r.status === 413) throw new TranslatedError(() => t('files.tooLarge', { path: rec.path }));
  if (!r.ok) return undefined;
  if (r.headers.get('ETag') !== rec.disk) hearNow();
  return r.blob();
}

export const fileStore: FileStore = {
  list: () =>
    serial(async () => {
      const [disk, stored] = await Promise.all([listDisk(), records.list()]);
      root = disk.root;
      listedAt = disk.at;
      known.clear();
      for (const r of stored as Kept[]) known.set(r.id, r);
      await reconcile(disk.files);
      return [...known.values()].map(recordOf);
    }),
  async read(id, slot, mime) {
    if (slot !== 'current') return records.read(id, slot, mime);
    const rec = known.get(id);
    const data = rec && (await readDisk(rec));
    if (!rec || !data) return undefined;
    return isTextMime(rec.mime) ? data.text() : data.slice(0, data.size, mime || rec.mime);
  },
  async readTexts(ids) {
    const out = new Map<string, string>();
    await each(ids, async (id) => {
      const rec = known.get(id);
      const data = rec && (await readDisk(rec).catch(() => undefined));
      out.set(id, data ? await data.text() : '');
    });
    return out;
  },
  write: (f, { current, ...kept }) =>
    serial(async () => {
      const had = known.get(f.id);
      // Contents first, then the record: a stop between leaves a file the next listing takes in as from outside
      if (had && had.path !== f.path) await moveDisk(had.path, f.path);
      let disk = had?.disk;
      if (current !== undefined) disk = await writeDisk(f.path, current, disk);
      if (disk === undefined) throw new Error(`${f.path} has no content to save`);
      const rec: Kept = { ...f, disk };
      await records.write(rec, kept);
      known.set(f.id, rec);
    }),
  saveThumb: (id, thumb) => serial(() => (known.has(id) ? records.saveThumb(id, thumb) : Promise.resolve())),
  moveFolder: (from, to, moved) =>
    serial(async () => {
      await moveDisk(from, to);
      const recs = moved.map((f): Kept => ({ ...f, disk: known.get(f.id)?.disk ?? '' }));
      await putRecords(recs);
      for (const r of recs) known.set(r.id, r);
    }),
  remove: (ids) =>
    serial(async () => {
      const paths = ids.flatMap((id) => known.get(id)?.path ?? []);
      const r = paths.length ? await call('trash', {}, { method: 'POST', body: JSON.stringify(paths) }) : null;
      if (r && !r.ok) throw new Error(`The files could not be moved to the Trash (${r.status})`);
      for (const id of ids) known.delete(id);
      await records.remove(ids);
    }),
  watch(changed) {
    let stopped = false;
    let poll: AbortController | null = null;
    let woken = false;
    wake = () => {
      woken = true;
      poll?.abort();
    };
    void (async () => {
      while (!stopped) {
        if (!woken)
          try {
            poll = new AbortController();
            const r = await call('changes', { after: String(listedAt) }, { signal: poll.signal });
            if (!r.ok) throw new Error(`changes: ${r.status}`);
            if ((await r.json()).at === listedAt) continue;
          } catch {
            if (stopped) return;
            // Woken: read the folder now. Else the shell could not be reached: try again in a while
            if (!woken) await new Promise((ok) => setTimeout(ok, 2000));
          }
        woken = false;
        try {
          const c = await serial(refresh);
          if (!stopped && (c.put.length || c.removed.length)) changed(c);
        } catch {
          await new Promise((ok) => setTimeout(ok, 2000));
        }
      }
    })();
    return () => {
      stopped = true;
      wake = null;
      poll?.abort();
    };
  },
  folder: {
    async location() {
      if (!root) root = (await listDisk()).root;
      return root;
    },
    async show(path) {
      const r = await call('reveal', path ? { path } : {}, { method: 'POST' });
      if (!r.ok) throw new Error(`The Finder could not show ${path ?? 'the Files folder'} (${r.status})`);
    }
  },
  reseal: records.reseal
};
