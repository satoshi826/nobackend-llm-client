// The file store of the desktop app (desktop/): the files are one folder on disk, the Files folder, which the shell
// reaches for the app page through its endpoints (desktop/src-tauri/src/files.rs). Only current contents are there.
// Each node (files and folders), the content before a file's last change and the thumbnail stay in the browser's
// database as the web's store keeps them (file-store.web.ts), a file's node with the version of the content on disk it
// describes. What another program changes in the folder comes in as from outside: the node is made again from the
// disk (an upload, saved by 'outside'), and the content before and the thumbnail are dropped. The disk shows folders
// only through the files in them: a folder with none is kept in the database alone.
import { PREVIEW_CHARS } from './schema';
import { removeContents } from './contents';
import { fileStore as records } from './file-store.web';
import { changedOutside } from './file-store';
import { TranslatedError } from '../i18n';
import { t } from './messages';
import { baseName, fileMime, folderOf, isTextMime, pathFits, pathKey, SNIFF_BYTES } from '../paths';
import { Tree } from '../vfs/tree';
import type { OutsideChange, Store, StoreOp } from '../vfs/store';
import type { DirNode, FileNode, Node, NodeId } from '../vfs/types';

/** A node as this store keeps it: a file's with the version of the content on disk it describes */
type Kept = DirNode | (FileNode & { disk: string });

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

/** Every stored node by id, as the store last saved or heard of it, and their paths */
const known = new Map<NodeId, Kept>();
const tree = new Tree();

function keep(nodes: Kept[]) {
  for (const n of nodes) known.set(n.id, n);
  tree.put(nodes);
}
function forget(ids: NodeId[]) {
  for (const id of ids) known.delete(id);
  tree.remove(ids);
}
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

/** A node as the filesystem sees it (without what only this store needs) */
const nodeOf = (n: Kept): Node => {
  if (n.kind === 'dir') return n;
  const { disk: _d, ...rest } = n;
  return rest;
};

/** A kept file's path in the folder */
const pathOf = (id: NodeId) => tree.pathOf(id);

/**
 * The node of a file another program made or changed (had: its node before; parent: the folder it is in), from its
 * start: its type as a file brought in gets it, and a text's preview. Null when it is gone meanwhile
 */
async function fromDisk(l: Listed, had: Extract<Kept, { kind: 'file' }> | undefined, parent: NodeId | null): Promise<Kept | null> {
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
  const { conversationId, messageId } = had?.attrs ?? {};
  return {
    id: had?.id ?? crypto.randomUUID(),
    parent,
    name: baseName(l.path),
    kind: 'file',
    attrs: { origin: { kind: 'upload' }, ...(conversationId ? { conversationId } : {}), ...(messageId ? { messageId } : {}) },
    mime,
    createdAt: had?.createdAt ?? l.mtime,
    updatedAt: l.mtime,
    bytes: l.size,
    current: { at: l.mtime, by: 'outside' },
    ...(preview !== undefined ? { preview } : {}),
    // The listing's version, not the read's: a change after the listing is read again with the next one
    disk: l.version
  };
}

/**
 * The folder a listed file lies in, made (as nodes, in `made`) where the app has none: folders are the app's, so one
 * another program made is taken in with its first file, and one left empty stays
 */
function folderFor(path: string, made: DirNode[], at: number): NodeId | null {
  let parent: NodeId | null = null;
  let p = '';
  for (const name of folderOf(path).split('/').slice(0, -1)) {
    p += `${name}/`;
    const there = tree.at(p);
    if (there?.kind === 'dir') {
      parent = there.id;
      continue;
    }
    const d: DirNode = { id: crypto.randomUUID(), parent, name, kind: 'dir', createdAt: at, updatedAt: at, attrs: {} };
    made.push(d);
    tree.put([d]);
    parent = d.id;
  }
  return parent;
}

/**
 * Bring the nodes in line with the folder as listed: a file whose version differs, or that has no node, is made again
 * from the disk (one path, one file: a listed path that does not fit the app's limits is left out), a file node with no
 * file goes; folders stay. Saves and returns what changed
 */
async function reconcile(listed: Listed[]): Promise<OutsideChange> {
  const byKey = new Map<string, Extract<Kept, { kind: 'file' }>>();
  for (const n of known.values()) if (n.kind === 'file') byKey.set(pathKey(pathOf(n.id)), n);
  const put: Kept[] = [];
  const made: DirNode[] = [];
  const kept = new Set<NodeId>();
  const fitting = listed.filter((l) => pathFits(l.path));
  // Folders first, in one go: reading the files' starts goes on at once
  const parents = new Map(fitting.map((l) => [l.path, folderFor(l.path, made, l.mtime)]));
  await each(fitting, async (l) => {
    const had = byKey.get(pathKey(l.path));
    if (had?.disk === l.version) {
      kept.add(had.id);
      // Renamed outside in case only: the disk's spelling
      if (had.name !== baseName(l.path)) put.push({ ...had, name: baseName(l.path) });
      return;
    }
    const node = await fromDisk(l, had, parents.get(l.path)!);
    if (!node) return;
    kept.add(node.id);
    put.push(node);
  });
  const removed = [...known.values()].filter((n) => n.kind === 'file' && !kept.has(n.id)).map((n) => n.id);
  // The content before and the thumbnail belonged to the content another program replaced
  const replaced = put.filter((n) => {
    const had = known.get(n.id);
    return had?.kind === 'file' && n.kind === 'file' && had.disk !== n.disk;
  });
  if (replaced.length) await removeContents(replaced.map((n) => n.id));
  if (removed.length) await records.commit([{ op: 'remove', ids: removed }]);
  const changed = [...made, ...put];
  if (changed.length) await records.commit(changed.map((node) => ({ op: 'put', node })));
  forget(removed);
  keep(changed);
  return { put: changed.map(nodeOf), removed };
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

async function readDisk(n: Extract<Kept, { kind: 'file' }>): Promise<Blob | undefined> {
  const path = pathOf(n.id);
  const r = await call('read', { path });
  if (r.status === 413) throw new TranslatedError(() => t('files.tooLarge', { path }));
  if (!r.ok) return undefined;
  if (r.headers.get('ETag') !== n.disk) hearNow();
  return r.blob();
}

/** A kept file by id */
const fileOf = (id: NodeId) => {
  const n = known.get(id);
  return n?.kind === 'file' ? n : undefined;
};

export const fileStore: Store = {
  list: () =>
    serial(async () => {
      const [disk, stored] = await Promise.all([listDisk(), records.list()]);
      root = disk.root;
      listedAt = disk.at;
      known.clear();
      tree.clear();
      keep(stored as Kept[]);
      await reconcile(disk.files);
      return [...known.values()].map(nodeOf);
    }),
  async read(id, slot, mime) {
    if (slot !== 'current') return records.read(id, slot, mime);
    const n = fileOf(id);
    const data = n && (await readDisk(n));
    if (!n || !data) return undefined;
    return isTextMime(n.mime) ? data.text() : data.slice(0, data.size, mime || n.mime);
  },
  async readTexts(ids) {
    const out = new Map<string, string>();
    await each(ids, async (id) => {
      const n = fileOf(id);
      const data = n && (await readDisk(n).catch(() => undefined));
      out.set(id, data ? await data.text() : '');
    });
    return out;
  },
  // The changes on disk first, in order, then every node in one transaction: a stop or a refusal halfway leaves files
  // the next listing takes in as from outside, never a node the disk does not have. A folder is on disk only while
  // files are in it: one with none is the app's alone
  commit: (ops) =>
    serial(async () => {
      const staged = new Tree();
      staged.put([...known.values()]);
      const saved: StoreOp[] = [];
      for (const op of ops) {
        if (op.op === 'remove') {
          const paths = op.ids.flatMap((id) => (fileOf(id) ? [pathOf(id)] : []));
          const r = paths.length ? await call('trash', {}, { method: 'POST', body: JSON.stringify(paths) }) : null;
          if (r && !r.ok) throw new Error(`The files could not be moved to the Trash (${r.status})`);
          staged.remove(op.ids);
          saved.push(op);
          continue;
        }
        const { node, contents: { current, ...rest } = {} } = op;
        const had = known.get(node.id);
        const from = staged.pathOf(node.id);
        const to = (node.parent === null ? '' : staged.pathOf(node.parent)) + node.name + (node.kind === 'dir' ? '/' : '');
        const onDisk = had?.kind === 'file' || (had?.kind === 'dir' && tree.descendants(had.id).some((n) => n.kind === 'file'));
        if (had && onDisk && from !== to) await moveDisk(from, to);
        if (node.kind === 'dir') {
          staged.put([node]);
          saved.push({ op: 'put', node });
          continue;
        }
        let disk = had?.kind === 'file' ? had.disk : undefined;
        if (current !== undefined) disk = await writeDisk(to, current, disk);
        if (disk === undefined) throw new Error(`${to} has no content to save`);
        const kept: Kept = { ...node, disk };
        staged.put([kept]);
        saved.push({ op: 'put', node: kept as Node, contents: rest });
      }
      await records.commit(saved);
      forget(ops.flatMap((op) => (op.op === 'remove' ? op.ids : [])));
      keep(saved.flatMap((op) => (op.op === 'put' ? [op.node as Kept] : [])));
    }),
  caps: { atomic: false, emptyDirs: true },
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
