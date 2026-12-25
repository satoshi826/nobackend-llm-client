// The file store of a folder the user opens outside the app: the desktop app's Files folder (file-store.desktop.ts),
// or a folder the user picked in the browser (picked-folder.ts). Only current contents are in the folder. Each node
// (files and folders) and the thumbnail stay in the browser's database as its store keeps them (file-store.db.ts), a
// file's node with the version of the content on disk it describes; a file's earlier versions are kept there too, by
// the filesystem (vfs/versions.ts). What another program changes in the folder comes in as from outside: the node is
// made again from the disk (an upload, saved by 'outside'), and the thumbnail is dropped. The disk shows folders only through the
// files in them: a folder with none is kept in the database alone. A file put in the trash leaves the folder: its
// current content is kept in the database with the rest, until it is restored (written to the folder again) or purged.
import { PREVIEW_CHARS } from './schema';
import { dropContents, removeContents, writeContents } from './contents';
import { dbStore as records } from './file-store.db';
import { changedOutside, tooLargeForTrash, tooLargeToOpen } from './file-store';
import { TranslatedError } from '../i18n';
import { t } from './messages';
import { baseName, fileMime, folderOf, isTextMime, pathFits, pathKey, SNIFF_BYTES } from '../paths';
import { Tree } from '../vfs/tree';
import { StoppedPartway, takenOut, type FilesFolder, type OutsideChange, type Store, type StoreOp, type Trashed } from '../vfs/store';
import type { DirNode, FileNode, Node, NodeId } from '../vfs/types';

/** A file of the folder, as the disk lists it */
export interface Listed {
  /** Its path in the app: names in NFC, '/' between them */
  path: string;
  size: number;
  /** Last changed (ms) */
  mtime: number;
  /** Changes with every write to it */
  version: string;
}

/** A write refused because the file is not the version it was to replace (or, for a new file, because one is there) */
export class StaleWrite extends Error {}

/**
 * The folder, as a store reaches it. A path is the app's ('trip/notes.md'; a folder's ends with '/'), found under the
 * app's folding (paths.ts pathKey) however the disk spells it. The system's own files and folders whose name starts
 * with '.' are neither listed nor written (a write there throws files.badName)
 */
export interface Disk {
  /**
   * Every file (folders only through their files), and the count of changes the listing came after; null while the
   * folder cannot be reached (not allowed yet): the nodes are then as last saved, until `changed` tells it can be
   */
  list(): Promise<{ at: number; files: Listed[] } | null>;
  /** Where the folder is, as the user knows it */
  location(): Promise<string>;
  /** A file's first `limit` bytes, or all of it (throws files.tooLarge over 30 MB), its version, and whether its owner lets it be read only, where the disk tells; undefined when it is not there */
  read(path: string, limit?: number): Promise<{ data: Blob; version: string; readOnly?: boolean } | undefined>;
  /** Writes a content over the version given, or as a new file (none given); returns its new version. StaleWrite otherwise */
  write(path: string, data: string | Blob, over: string | undefined): Promise<string>;
  /** Moves a file, or a folder ('a/' to 'b/c/'), to a path that is free (StaleWrite otherwise) */
  move(from: string, to: string): Promise<void>;
  /** Removes these files (one that is not there is skipped), and the folders that leaves empty */
  remove(paths: string[]): Promise<void>;
  /** Resolves once the folder may have changed after the count `after`, with the count now; rejects when aborted */
  changed(after: number, signal: AbortSignal): Promise<number>;
  /** Shows a file, or a folder, in the system's file manager (the folder itself with no path), where the app can */
  reveal?(path?: string): Promise<void>;
}

/**
 * A node as this store keeps it: a file's with the version of the content on disk it describes (a stored node is read
 * back as a Node, whose type does not say it has one)
 */
type Kept = DirNode | (FileNode & { disk?: string });

/** Reads of the disk made at once (the first listing of a folder another program filled reads each new file's start) */
const READS_AT_ONCE = 8;

async function each<T>(items: T[], fn: (item: T) => Promise<void>) {
  // One iterator shared by the workers: each takes the next item when it is free
  const queue = items.values();
  const worker = async () => {
    for (const item of queue) await fn(item);
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, items.length) }, worker));
}

/** A text as it is on disk, with the byte order mark it may begin with */
const textIn = async (data: Blob) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(await data.arrayBuffer());

/** A node as the filesystem sees it (without what only this store needs) */
const nodeOf = (n: Kept): Node => {
  if (n.kind === 'dir') return n;
  const { disk: _d, ...rest } = n;
  return rest;
};

export function folderStore(disk: Disk): Store {
  /** Every stored node by id, as the store last saved or heard of it, and their paths */
  const known = new Map<NodeId, Kept>();
  const tree = new Tree();
  /** The count of changes the last listing came after */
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

  function keep(nodes: Kept[]) {
    for (const n of nodes) known.set(n.id, n);
    tree.put(nodes);
  }
  function forget(ids: NodeId[]) {
    for (const id of ids) known.delete(id);
    tree.remove(ids);
  }
  /** A kept file's path in the folder */
  const pathOf = (id: NodeId) => tree.pathOf(id);
  /** A kept file by id */
  const fileOf = (id: NodeId) => {
    const n = known.get(id);
    return n?.kind === 'file' ? n : undefined;
  };

  /**
   * The node of a file another program made or changed (had: its node before; parent: the folder it is in), from its
   * start: its type as a file brought in gets it, and a text's preview. Null when it is gone meanwhile
   */
  async function fromDisk(l: Listed, had: Extract<Kept, { kind: 'file' }> | undefined, parent: NodeId | null): Promise<Kept | null> {
    // A type its name gives that is no text needs no read
    let mime = await fileMime(l.path, new Blob());
    let preview: string | undefined;
    if (isTextMime(mime)) {
      const head = (await disk.read(l.path, SNIFF_BYTES + 1))?.data;
      if (!head) return null;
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
   * The folder a listed file lies in, made (as nodes, in `made`) where the app has none: folders are the app's, so
   * one another program made is taken in with its first file, and one left empty stays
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
   * Bring the nodes in line with the folder as listed: a file whose version differs, or that has no node, is made
   * again from the disk (one path, one file: a listed path that does not fit the app's limits is left out), a file
   * node with no file goes; folders stay. Saves and returns what changed
   */
  async function reconcile(listed: Listed[]): Promise<OutsideChange> {
    const byKey = new Map<string, Extract<Kept, { kind: 'file' }>>();
    for (const n of known.values()) if (n.kind === 'file') byKey.set(pathKey(pathOf(n.id)), n);
    const put: Kept[] = [];
    const made: DirNode[] = [];
    const kept = new Set<NodeId>();
    const fitting = listed.filter((l) => pathFits(l.path));
    // Folders first, in one go: reading the files' starts goes on at once
    const withParents = fitting.map((l) => ({ l, parent: folderFor(l.path, made, l.mtime) }));
    await each(withParents, async ({ l, parent }) => {
      const had = byKey.get(pathKey(l.path));
      if (had?.disk === l.version) {
        kept.add(had.id);
        // Renamed outside in case only: the disk's spelling
        if (had.name !== baseName(l.path)) put.push({ ...had, name: baseName(l.path) });
        return;
      }
      const node = await fromDisk(l, had, parent);
      if (!node) return;
      kept.add(node.id);
      put.push(node);
    });
    const removed = [...known.values()].filter((n) => n.kind === 'file' && !kept.has(n.id)).map((n) => n.id);
    // The thumbnail belonged to the content another program replaced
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

  /** Read the folder again: what changed outside the app since it was last read (nothing while it cannot be reached) */
  async function refresh(): Promise<OutsideChange> {
    const listing = await disk.list();
    if (!listing) return { put: [], removed: [] };
    listedAt = listing.at;
    return reconcile(listing.files);
  }

  /** Hear of a change outside the app now, not when the disk tells it (a write refused, a read of a newer content) */
  const hearNow = () => wake?.();

  /** A refusal of a write or a move, as the app tells it: what it would replace changed outside the app */
  function refusal(path: string): Error {
    hearNow();
    return changedOutside(path);
  }
  async function refused<T>(path: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw e instanceof StaleWrite ? refusal(path) : e;
    }
  }

  async function readDisk(n: Extract<Kept, { kind: 'file' }>): Promise<Blob | undefined> {
    // The limit is for what another program wrote (tooLargeToOpen): the app's own is read whole
    const r = await disk.read(pathOf(n.id), n.current.by === 'outside' ? undefined : Number.MAX_SAFE_INTEGER);
    if (r && r.version !== n.disk) hearNow();
    return r?.data;
  }

  /** A put as the disk takes it: where it goes, for a new file or a new place, and where it leaves (none for what is not on the disk: a new file, a folder with no file in it) */
  interface Placed {
    op: Extract<StoreOp, { op: 'put' }>;
    from?: string;
    to?: string;
  }

  /** The puts of a commit, placed: a folder with no file in it is not on the disk */
  function placed(puts: Extract<StoreOp, { op: 'put' }>[]): Placed[] {
    const after = new Tree();
    after.put([...known.values(), ...puts.map((op) => op.node)]);
    return puts.map((op) => {
      const { id, kind, parent, name } = op.node;
      const had = known.get(id);
      const onDisk = !!had && (kind === 'file' || tree.descendants(id).some((n) => n.kind === 'file'));
      // One that only its folder takes along stays where it is in it
      if (had ? !onDisk || (had.parent === parent && had.name === name) : kind === 'dir') return { op };
      return { op, ...(onDisk ? { from: pathOf(id) } : {}), to: after.pathOf(id) };
    });
  }

  /**
   * A commit's ops in an order in which none is in another's way on the disk: what goes to the trash first, then each
   * file and folder once its folder is there and what holds its new place has left it (of some that wait for each other,
   * one steps aside under a name of its own), and folders are removed last
   */
  function inOrder(ops: StoreOp[], puts: Placed[]): StoreOp[] {
    const key = (path: string) => pathKey(path).replace(/\/?$/, '/');
    const left = puts.map((p) => ({ ...p, leaves: p.from === undefined ? undefined : key(p.from), lands: p.to === undefined ? undefined : key(p.to) }));
    const out: StoreOp[] = [];
    while (left.length) {
      const next = left.findIndex(
        (p) => !left.some((q) => q !== p && (q.op.node.id === p.op.node.parent || (p.lands !== undefined && q.leaves !== undefined && (p.lands.startsWith(q.leaves) || q.leaves.startsWith(p.lands)))))
      );
      const [p] = left.splice(next, next < 0 ? 0 : 1);
      if (p) {
        out.push(p.op);
        continue;
      }
      const aside = left.find((q) => q.leaves !== undefined);
      const had = aside && known.get(aside.op.node.id);
      // Nothing leaves: a folder in itself, which the filesystem refuses before
      if (!aside || !had) return [...out, ...left.map((q) => q.op)];
      out.push({ op: 'put', node: { ...had, name: `${had.name}.${crypto.randomUUID().slice(0, 8)}` } });
      aside.leaves = undefined;
    }
    const of = (kind: StoreOp['op']) => ops.filter((op) => op.op === kind);
    return [...of('trash'), ...out, ...of('remove')];
  }

  /** Refuses a commit before any of it is made, where the disk shows that it would refuse one of these */
  const look = (puts: Placed[]) =>
    each(puts, async ({ op: { node, contents }, to }) => {
      const had = fileOf(node.id);
      if (had && node.kind === 'file' && contents?.current !== undefined) {
        const path = pathOf(had.id);
        // Heard of meanwhile, and not what this replaces: its writer never saw it
        if (had.current.by === 'outside' && node.previous && node.previous.at !== had.current.at) throw changedOutside(path);
        const there = await disk.read(path, 0);
        if (there?.version !== had.disk) throw refusal(path);
        if (there?.readOnly) throw new TranslatedError(() => t('files.readOnly', { path }));
      }
      if (to !== undefined && !tree.at(to) && (await disk.read(to, 0))) throw refusal(to);
    });

  const folder: FilesFolder = {
    location: () => disk.location(),
    ...(disk.reveal ? { show: disk.reveal } : {})
  };

  return {
    list: () =>
      serial(async () => {
        const [listing, stored] = await Promise.all([disk.list(), records.list()]);
        known.clear();
        tree.clear();
        keep(stored);
        if (listing) {
          listedAt = listing.at;
          await reconcile(listing.files);
        }
        return [...known.values()].map(nodeOf);
      }),
    async read(id, slot, mime) {
      if (slot !== 'current') return records.read(id, slot, mime);
      const n = fileOf(id);
      const data = n && (await readDisk(n));
      if (!n || !data) return undefined;
      return isTextMime(n.mime) ? textIn(data) : data.slice(0, data.size, mime || n.mime);
    },
    async readTexts(ids) {
      const out = new Map<string, string>();
      await each(ids, async (id) => {
        const n = fileOf(id);
        const data = n && (await readDisk(n).catch(() => undefined));
        out.set(id, data ? await textIn(data) : '');
      });
      return out;
    },
    // The changes on disk first, then the nodes of those made in one transaction: a stop halfway leaves files the next
    // listing takes in as from outside, never a node the disk does not have. A folder is on disk only while files are in
    // it: one with none is the app's alone
    commit: (ops) =>
      serial(async () => {
        const large = ops.flatMap((op) => (op.op === 'trash' ? op.files.filter((f) => tooLargeToOpen(f.node)) : []));
        if (large.length) throw tooLargeForTrash(large.map((f) => f.path));
        const puts = placed(ops.flatMap((op) => (op.op === 'put' ? [op] : [])));
        await look(puts);
        const staged = new Tree();
        staged.put([...known.values()]);
        const saved: StoreOp[] = [];
        /** Files written to the folder that had no node: one the trash gave back leaves its content kept in the database */
        const fresh: NodeId[] = [];
        /** Whether anything on the disk changed: until then a refusal leaves everything as it was */
        let touched = false;
        const remove = async (ids: NodeId[]) => {
          const paths = ids.flatMap((id) => (fileOf(id) ? [pathOf(id)] : []));
          if (!paths.length) return;
          await disk.remove(paths);
          touched = true;
        };
        const make = async (op: StoreOp) => {
          if (op.op === 'remove') {
            await remove(op.ids);
            staged.remove(op.ids);
            saved.push(op);
            return;
          }
          if (op.op === 'trash') {
            // Each file's content into the database first; one gone from the folder meanwhile is gone
            const kept: Trashed[] = [];
            for (const f of op.files) {
              const n = fileOf(f.node.id);
              const data = n && (await readDisk(n));
              if (!data) continue;
              await writeContents(f.node.id, { current: isTextMime(n.mime) ? await textIn(data) : data });
              kept.push(f);
            }
            const ids = op.files.map((f) => f.node.id);
            await remove(ids);
            staged.remove(ids);
            const gone = ids.filter((id) => !kept.some((f) => f.node.id === id));
            if (kept.length) saved.push({ op: 'trash', files: kept });
            if (gone.length) saved.push({ op: 'remove', ids: gone });
            return;
          }
          const { node, contents: { current, ...rest } = {} } = op;
          const had = known.get(node.id);
          const from = staged.pathOf(node.id);
          const to = (node.parent === null ? '' : staged.pathOf(node.parent)) + node.name + (node.kind === 'dir' ? '/' : '');
          const onDisk = had?.kind === 'file' || (had?.kind === 'dir' && staged.descendants(had.id).some((n) => n.kind === 'file'));
          if (had && onDisk && from !== to) {
            await refused(to, () => disk.move(from, to));
            touched = true;
            // Where it is now, should its new content be refused
            saved.push({ op: 'put', node: { ...had, parent: node.parent, name: node.name } });
          }
          if (node.kind === 'dir') {
            staged.put([node]);
            saved.push({ op: 'put', node });
            return;
          }
          let version = had?.kind === 'file' ? had.disk : undefined;
          if (current !== undefined) {
            version = await refused(to, () => disk.write(to, current, version));
            touched = true;
          }
          if (current !== undefined && !had) fresh.push(node.id);
          if (version === undefined) throw new Error(`${to} has no content to save`);
          const kept: Kept = { ...node, disk: version };
          staged.put([kept]);
          saved.push({ op: 'put', node: kept, contents: rest });
        };
        let stopped: { by: unknown } | undefined;
        try {
          for (const op of inOrder(ops, puts)) await make(op);
        } catch (e) {
          if (!touched) throw e;
          stopped = { by: e };
        }
        await records.commit(saved);
        if (fresh.length) await dropContents(fresh, 'current');
        forget(saved.flatMap(takenOut));
        keep(saved.flatMap((op) => (op.op === 'put' ? [op.node] : [])));
        if (stopped) throw new StoppedPartway(stopped.by, saved.map((op) => (op.op === 'put' ? { op: 'put', node: nodeOf(op.node) } : op)));
      }),
    caps: { atomic: false, emptyDirs: true },
    watch(changed) {
      let stopped = false;
      let waiting: AbortController | null = null;
      let woken = false;
      wake = () => {
        woken = true;
        waiting?.abort();
      };
      void (async () => {
        while (!stopped) {
          if (!woken)
            try {
              waiting = new AbortController();
              if ((await disk.changed(listedAt, waiting.signal)) === listedAt) continue;
            } catch {
              if (stopped) return;
              // Woken: read the folder now. Else the disk could not be reached: try again in a while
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
        waiting?.abort();
      };
    },
    folder
  };
}
