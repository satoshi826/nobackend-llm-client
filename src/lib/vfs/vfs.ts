// A filesystem over one store: its tree in memory (loaded once per opening of the data), changes made through it and
// checked against the tree, and what changed told to listeners. Nodes may also be held in memory only, beside the
// store's (never written: a temporary chat's files); a held folder that a stored node is put into is stored with it.
// Every call answers with a promise and takes and gives plain data, so it can later run in a worker of its own: a
// client keeps its own copy of the tree from what load gives and what the events tell, which are told before the call
// that made them settles. Where it is given a place for them, a file's versions are kept as its content changes
// (which ones: version-rules.ts).
import { memoryStore } from './memory';
import { nameProblem, pathKey } from './names';
import { SLOTS, StoppedPartway, takenOut, type Content, type Contents, type OutsideChange, type Slot, type Store, type StoreOp } from './store';
import { Tree } from './tree';
import { VfsError, type FileNode, type Node, type NodeId, type VfsEvent } from './types';
import type { Version, VersionStore } from './versions';
import type { VersionLimit } from './version-rules';

/**
 * Where a filesystem keeps its store's files' versions (loaded when first needed), how many each keeps, and which
 * files' thumbnails are pictures of their current version's view (of the type `mime`), kept with it once replaced
 */
export interface VersionOptions {
  store: () => Promise<VersionStore>;
  limit: VersionLimit;
  picture?: { of(n: FileNode): boolean; mime: string };
}

export class Vfs {
  /** Every node by id; the tree with paths is made from them when a change is first checked, and kept from then on */
  private nodes = new Map<NodeId, Node>();
  private paths: Tree | null = null;
  private memory = memoryStore();
  private held = new Set<NodeId>();
  private listeners = new Set<(e: VfsEvent) => void>();
  private loading: Promise<void> | null = null;
  private stopWatching: (() => void) | null = null;
  private store: Store;
  /** Where the store's files' versions are kept, loaded when first needed, and how many each keeps; none: no versions are kept */
  private versions?: VersionOptions;
  private memoryVersions: Promise<VersionStore> | null = null;
  /** Commits one after another: each keeps versions from the nodes as the one before left them */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(store: Store, versions?: VersionOptions) {
    this.store = store;
    this.versions = versions;
  }

  /** The versions of a node's store: memory's for a held one */
  private versionsOf(held: boolean): Promise<VersionStore> | undefined {
    if (!this.versions) return undefined;
    if (!held) return this.versions.store();
    return (this.memoryVersions ??= import('./version-rules').then((m) => m.memoryVersions()));
  }

  private file(id: NodeId): FileNode | undefined {
    const n = this.nodes.get(id);
    return n?.kind === 'file' ? n : undefined;
  }

  private get tree(): Tree {
    if (!this.paths) {
      this.paths = new Tree();
      this.paths.put([...this.nodes.values()]);
    }
    return this.paths;
  }

  private put(nodes: readonly Node[]) {
    for (const n of nodes) this.nodes.set(n.id, n);
    this.paths?.put(nodes);
  }

  private drop(ids: readonly NodeId[]) {
    for (const id of ids) this.nodes.delete(id);
    this.paths?.remove(ids);
  }

  /** Hear what changes, whoever changed it; returns a stop */
  on(listener: (e: VfsEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: VfsEvent) {
    for (const fn of this.listeners) fn(e);
  }

  /** Every node (read from the store the first time, and after a reset), and those held in memory only */
  async load(): Promise<{ nodes: Node[]; held: NodeId[] }> {
    this.loading ??= (async () => {
      this.put(await this.store.list());
      this.stopWatching = this.store.watch((c) => this.takeOutside(c));
    })().catch((e: unknown) => {
      this.loading = null;
      throw e;
    });
    await this.loading;
    return { nodes: [...this.nodes.values()], held: [...this.held] };
  }

  /** Forget what was loaded from the store (after an import or a wipe); held nodes stay */
  async reset(): Promise<void> {
    this.stopWatching?.();
    this.stopWatching = null;
    this.drop([...this.nodes.keys()].filter((id) => !this.held.has(id)));
    this.loading = null;
    this.emit({ kind: 'reset' });
  }

  private takeOutside(c: OutsideChange) {
    this.drop(c.removed);
    this.put(c.put);
    if (c.removed.length) this.emit({ kind: 'removed', ids: c.removed });
    if (c.put.length) this.emit({ kind: 'put', nodes: c.put, held: [] });
  }

  /** A content of a node in the tree (bytes typed `mime`, else its file's type); undefined when there is none */
  read(id: NodeId, slot: Slot, mime?: string): Promise<Content | undefined> {
    const n = this.nodes.get(id);
    return (this.held.has(id) ? this.memory : this.store).read(id, slot, mime ?? (n?.kind === 'file' ? n.mime : ''));
  }

  /**
   * A version of a file in the tree, named by its stamp's time (bytes typed `mime`, else that version's type): the
   * current one from its store, an earlier one from where versions are kept; undefined when it is not kept
   */
  async readVersion(id: NodeId, at: number, mime?: string): Promise<Content | undefined> {
    const n = this.file(id);
    if (!n) return undefined;
    if (n.current.at === at) return this.read(id, 'current', mime);
    const versions = await this.versionsOf(this.held.has(id));
    const v = (await versions?.list(id))?.find((r) => r.at === at);
    return v?.key ? versions?.read(v.key, mime ?? v.mime) : undefined;
  }

  /** A file's versions kept, the current one among them, newest first (none for a file not in the tree) */
  async listVersions(id: NodeId): Promise<Version[]> {
    if (!this.file(id)) return [];
    const versions = await this.versionsOf(this.held.has(id));
    return ((await versions?.list(id)) ?? []).sort((a, b) => b.at - a.at);
  }

  /** The picture of a file's view of a version (its thumbnail slot's for the current one); undefined when none was kept */
  async readPicture(id: NodeId, at: number): Promise<Blob | undefined> {
    const n = this.file(id);
    const picture = this.versions?.picture;
    if (!n || !picture) return undefined;
    if (n.current.at === at) {
      const c = picture.of(n) ? await this.read(id, 'thumb', picture.mime) : undefined;
      return c instanceof Blob ? c : undefined;
    }
    const versions = await this.versionsOf(this.held.has(id));
    const thumb = (await versions?.list(id))?.find((v) => v.at === at)?.thumb;
    const c = thumb ? await versions?.read(thumb, picture.mime) : undefined;
    return c instanceof Blob ? c : undefined;
  }

  /** Let every file's versions beyond its limit go (after the limit was lowered) */
  async trimVersions(): Promise<void> {
    if (!this.versions) return;
    const { trim } = await import('./version-rules');
    for (const n of this.nodes.values()) {
      const versions = n.kind === 'file' ? await this.versionsOf(this.held.has(n.id)) : undefined;
      if (n.kind === 'file' && versions) await trim(n, versions, this.versions.limit);
    }
  }

  /** The current texts of several text files, by id ('' for one with none) */
  async readTexts(ids: NodeId[]): Promise<Map<NodeId, string>> {
    const out = await this.store.readTexts(ids.filter((id) => !this.held.has(id)));
    for (const [id, text] of await this.memory.readTexts(ids.filter((id) => this.held.has(id)))) out.set(id, text);
    return out;
  }

  /**
   * Make changes, checked against the tree first: a node put in a new place needs a folder that is there (or put
   * before it in the same commit), a name every disk takes and that nothing else in that folder has; a folder is
   * removed only with everything in it; a file put in the trash leaves the tree as a removed one does. held: new
   * nodes are kept in memory only (a node keeps where it is kept). expect: the time each node it names was last
   * changed (updatedAt) when its client read it; one changed or gone since refuses the whole commit (EAGAIN)
   */
  commit(ops: StoreOp[], o: { held?: boolean; expect?: ReadonlyMap<NodeId, number> } = {}): Promise<void> {
    const done = this.queue.then(() => this.commitNow(ops, o));
    this.queue = done.catch(() => undefined);
    return done;
  }

  private async commitNow(ops: StoreOp[], o: { held?: boolean; expect?: ReadonlyMap<NodeId, number> }): Promise<void> {
    for (const [id, at] of o.expect ?? []) if (this.nodes.get(id)?.updatedAt !== at) throw new VfsError('EAGAIN', this.tree.get(id) ? this.tree.pathOf(id) : id);
    this.check(ops);
    const stored: StoreOp[] = [];
    const inMemory: StoreOp[] = [];
    const holds: NodeId[] = [];
    let promoted: Node[] = [];
    const parentOf = (n: Node) => (n.parent === null ? undefined : this.nodes.get(n.parent));
    for (const op of ops) {
      if (op.op === 'remove') {
        const [h, s] = [op.ids.filter((id) => this.held.has(id)), op.ids.filter((id) => !this.held.has(id))];
        if (h.length) inMemory.push({ op: 'remove', ids: h });
        if (s.length) stored.push({ op: 'remove', ids: s });
        continue;
      }
      // Memory keeps no trash: a held file is removed
      if (op.op === 'trash') {
        const [h, s] = [op.files.filter((f) => this.held.has(f.node.id)), op.files.filter((f) => !this.held.has(f.node.id))];
        if (h.length) inMemory.push({ op: 'remove', ids: h.map((f) => f.node.id) });
        if (s.length) stored.push({ op: 'trash', files: s });
        continue;
      }
      const keepHeld = this.held.has(op.node.id) || (o.held && !this.nodes.has(op.node.id));
      if (keepHeld) {
        inMemory.push(op);
        holds.push(op.node.id);
        continue;
      }
      // A stored node never lies in a folder held in memory: such folders are stored first
      for (let dir = parentOf(op.node); dir && this.held.has(dir.id) && !promoted.includes(dir); dir = parentOf(dir)) {
        promoted.push(dir);
        stored.unshift({ op: 'put', node: dir });
      }
      stored.push(op);
    }
    const added = await this.keepVersions(stored, false);
    let stopped: StoppedPartway | undefined;
    try {
      if (stored.length) await this.store.commit(stored);
    } catch (e) {
      if (e instanceof StoppedPartway) stopped = e;
      // The tree follows what was made
      const made = new Map((stopped?.made ?? []).flatMap((op) => (op.op === 'put' ? [[op.node.id, op.node] as const] : [])));
      const undone = added.filter((v) => {
        const n = made.get(v.fileId);
        return n?.kind !== 'file' || n.current.at !== v.at;
      });
      if (undone.length) await (await this.versionsOf(false))?.commit({ put: [], remove: undone, contents: [] });
      if (!stopped) throw e;
      ops = stopped.made;
      promoted = promoted.filter((d) => made.has(d.id));
      inMemory.length = holds.length = 0;
    }
    await this.keepVersions(inMemory, true);
    if (inMemory.length) await this.memory.commit(inMemory);
    if (promoted.length) await this.memory.commit([{ op: 'remove', ids: promoted.map((d) => d.id) }]);
    for (const id of holds) this.held.add(id);
    for (const d of promoted) this.held.delete(d.id);
    const put = [...promoted, ...ops.flatMap((op) => (op.op === 'put' ? [op.node] : []))];
    const removed = ops.flatMap(takenOut);
    // A file removed for good goes with its versions; one put in the trash keeps them until it is purged
    const gone = ops.flatMap((op) => (op.op === 'remove' ? op.ids.filter((id) => this.nodes.get(id)?.kind === 'file') : []));
    for (const held of [false, true]) {
      const ids = gone.filter((id) => this.held.has(id) === held);
      if (ids.length) await (await this.versionsOf(held))?.drop(ids);
    }
    this.drop(removed);
    for (const id of removed) this.held.delete(id);
    this.put(put);
    if (removed.length) this.emit({ kind: 'removed', ids: removed });
    if (put.length) this.emit({ kind: 'put', nodes: put, held: put.flatMap((n) => (this.held.has(n.id) ? [n.id] : [])) });
    if (stopped) throw stopped;
  }

  /**
   * Keep files where `held` says from now on: in memory only (out of the store, with their versions, for good), or in
   * the store. One kept there already stays as it is
   */
  keep(ids: readonly NodeId[], held: boolean): Promise<void> {
    const done = this.queue.then(() => this.keepNow(ids, held));
    this.queue = done.catch(() => undefined);
    return done;
  }

  private async keepNow(ids: readonly NodeId[], held: boolean): Promise<void> {
    const files = ids.flatMap((id) => (this.held.has(id) === held ? [] : (this.file(id) ?? [])));
    if (!files.length) return;
    const [from, to] = held ? [this.store, this.memory] : [this.memory, this.store];
    const [oldVersions, newVersions] = [await this.versionsOf(!held), await this.versionsOf(held)];
    const puts: StoreOp[] = [];
    // A stored node never lies in a folder held in memory: such folders are stored with it
    const dirs: Node[] = [];
    for (const node of files) {
      const contents: Contents = {};
      for (const slot of SLOTS) {
        const c = await from.read(node.id, slot, slot === 'current' ? node.mime : '');
        if (c !== undefined) contents[slot] = c;
      }
      const dirOf = (n: Node) => (n.parent === null ? undefined : this.nodes.get(n.parent));
      for (let dir = dirOf(node); !held && dir && this.held.has(dir.id) && !dirs.includes(dir); dir = dirOf(dir)) {
        dirs.push(dir);
        puts.unshift({ op: 'put', node: dir });
      }
      puts.push({ op: 'put', node, contents });
      const rows = (await oldVersions?.list(node.id)) ?? [];
      const kept: [string, Content][] = [];
      for (const v of rows)
        for (const [key, mime] of [[v.key, v.mime], [v.thumb, '']] as const) {
          const c = key ? await oldVersions?.read(key, mime) : undefined;
          if (key && c !== undefined) kept.push([key, c]);
        }
      if (rows.length) await newVersions?.commit({ put: rows, remove: [], contents: kept });
    }
    await to.commit(puts);
    const moved = [...dirs, ...files];
    for (const n of moved) {
      if (held) this.held.add(n.id);
      else this.held.delete(n.id);
    }
    this.emit({ kind: 'put', nodes: moved, held: held ? moved.map((n) => n.id) : [] });
    await from.commit([{ op: 'remove', ids: moved.map((n) => n.id) }]);
    await oldVersions?.drop(files.map((n) => n.id));
  }

  /** Keep the versions these ops make and replace (of held nodes, or of the store's); the rows added */
  private async keepVersions(ops: StoreOp[], held: boolean) {
    if (!ops.some((op) => op.op === 'put' && op.contents?.current !== undefined)) return [];
    const versions = await this.versionsOf(held);
    if (!versions || !this.versions) return [];
    const { keepVersions } = await import('./version-rules');
    const store = held ? this.memory : this.store;
    const picture = this.versions.picture;
    return keepVersions(ops, versions, this.versions.limit, {
      node: (id) => this.file(id),
      current: (n) => store.read(n.id, 'current', n.mime),
      picture: async (n) => {
        const c = picture?.of(n) ? await store.read(n.id, 'thumb', picture.mime) : undefined;
        return c instanceof Blob ? c : undefined;
      }
    });
  }

  /** Throws (VfsError) when the commit would leave the tree as no store may keep it */
  private check(ops: StoreOp[]) {
    const removed = new Set(ops.flatMap(takenOut));
    const put = new Map(ops.flatMap((op) => (op.op === 'put' ? [[op.node.id, op.node] as const] : [])));
    const now = (id: NodeId): Node | undefined => (removed.has(id) ? undefined : (put.get(id) ?? this.tree.get(id)));
    /** Folder → the name keys taken in it by nodes put in this commit */
    const taken = new Map<NodeId | null, Map<string, NodeId>>();
    for (const n of put.values()) {
      const had = this.tree.get(n.id);
      if (had && had.parent === n.parent && had.name === n.name) continue;
      const where = n.parent === null ? n.name : `${this.tree.pathOf(n.parent)}${n.name}`;
      const problem = nameProblem(n.name);
      if (problem) throw new VfsError('EINVAL', where);
      if (had && had.kind !== n.kind) throw new VfsError(had.kind === 'dir' ? 'EISDIR' : 'ENOTDIR', where);
      if (n.parent !== null) {
        const parent = now(n.parent);
        if (!parent) throw new VfsError('ENOENT', where);
        if (parent.kind !== 'dir') throw new VfsError('ENOTDIR', where);
        // Not into itself
        for (let p: NodeId | null = n.parent; p !== null; p = now(p)?.parent ?? null) if (p === n.id) throw new VfsError('EINVAL', where);
      }
      const key = pathKey(n.name);
      // What the tree has under that name (a file's key, or a folder's), unless this commit moves or removes it
      const base = n.parent === null ? '' : this.tree.get(n.parent) ? pathKey(this.tree.pathOf(n.parent)) : null;
      const there =
        base !== null &&
        [base + key, `${base + key}/`].some((k) => {
          const other = this.tree.idAt(k);
          const o = other === undefined || other === n.id ? undefined : now(other);
          return !!o && o.parent === n.parent && pathKey(o.name) === key;
        });
      let names = taken.get(n.parent);
      if (!names) taken.set(n.parent, (names = new Map<string, NodeId>()));
      if (there || (names.has(key) && names.get(key) !== n.id)) throw new VfsError('EEXIST', where);
      names.set(key, n.id);
    }
    for (const id of removed) {
      const n = this.tree.get(id);
      if (n?.kind === 'dir' && this.tree.children(id).some((c) => !removed.has(c.id) && now(c.id)?.parent === id)) throw new VfsError('ENOTEMPTY', this.tree.pathOf(id));
    }
  }
}
