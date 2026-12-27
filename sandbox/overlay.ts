// The shell's filesystem in the sandbox: the tree the app gave (paths, types and sizes, no contents), and what a run
// changes, kept over it in memory. A file's content is asked of the app when a command first reads it. Nothing reaches
// the app's files: at the end, changes() says what the run changed, node by node, for the app to check and make. Names
// compare as the app's filesystem compares them (case folded), and a new name must be one every disk takes.
import { FsError, type ShellFs, type ShellStat } from '../src/lib/shell/types';
import { MAX_FILE_BYTES, nameProblem, pathKey } from '../src/lib/vfs/names';
import { WRITE_MAX, type ShellEntry, type WireChange } from './shell-protocol';

interface Node {
  /** The tree's id, or '+1', '+2' … for a node the run made */
  id: string;
  name: string;
  parent: Dir | null;
  stat: ShellStat;
  /** A folder's entries, by their names' keys */
  children?: Map<string, Node>;
  /** A file's content, once read or written in this run */
  data?: Uint8Array;
  /** A copy's content is the tree's file `of`'s, unchanged */
  of?: string;
  /** A file of the tree whose content the run replaced */
  written?: boolean;
  /** What a file held that was emptied: a line's > empties it before the command it is for writes */
  emptied?: Pick<Node, 'data' | 'of' | 'written' | 'stat'>;
}
/** A folder: a node with its entries */
type Dir = Node & { children: Map<string, Node> };
const isDir = (n: Node): n is Dir => n.children !== undefined;

/** Rounded up: a file just over a limit does not read as one at it */
const mb = (n: number) => `${(Math.ceil((n / 1024 / 1024) * 10) / 10).toFixed(1)} MB`;
/** Files a message names at most */
const NAMED = 10;

/** Whether two contents are the same bytes */
export const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

export class OverlayFs implements ShellFs {
  private root: Dir;
  /** Where each node of the tree was: its folder's id and its name */
  private was = new Map<string, { parent: string | null; name: string }>();
  private scratch: Set<Node>;
  private scratchPaths: string[];
  /** The tree's file contents read in this run, by id */
  private reads = new Map<string, Promise<Uint8Array>>();
  /** The same, once read: a write that leaves a file as it was is no change */
  private originals = new Map<string, Uint8Array>();
  private made = 0;
  /** Bytes held by files the run made or changed */
  private held = 0;
  private clock = 0;
  private load: (id: string) => Promise<Uint8Array>;

  /**
   * tree: every file and folder, each folder before what is in it, '/' first; scratch: folders whose contents are not
   * given back; load: the content of a file of the tree, by id (throws an error with an Errno `code`)
   */
  constructor(
    tree: readonly ShellEntry[],
    scratch: readonly string[],
    load: (id: string) => Promise<Uint8Array>
  ) {
    this.load = load;
    const [top, ...rest] = tree;
    const root = top?.path === '/' ? this.node(top, '', null) : undefined;
    if (!root || !isDir(root)) throw new Error('the tree starts with its top, "/"');
    this.root = root;
    for (const e of rest) {
      const i = e.path.lastIndexOf('/');
      const dir = this.walk(e.path.slice(0, i) || '/');
      if (!dir || !isDir(dir)) throw new Error(`no folder for ${e.path}`);
      dir.children.set(pathKey(e.path.slice(i + 1)), this.node(e, e.path.slice(i + 1), dir));
    }
    this.scratchPaths = scratch.map((p) => pathKey(`${p}/`));
    this.scratch = new Set(scratch.flatMap((p) => this.walk(p) ?? []));
  }

  private node(e: ShellEntry, name: string, parent: Dir | null): Node {
    const stat: ShellStat = { kind: e.kind, size: e.size, mtime: e.mtime, mode: e.mode, owner: e.owner, ...(e.note ? { note: e.note } : {}) };
    const n: Node = { id: e.id, name, parent, stat, ...(e.kind === 'dir' ? { children: new Map() } : {}) };
    this.was.set(e.id, { parent: parent?.id ?? null, name });
    return n;
  }

  private now() {
    return (this.clock = Math.max(Date.now(), this.clock + 1));
  }

  /** The node at a path, or undefined; ENOTDIR when a file is on the way */
  private walk(path: string): Node | undefined {
    let n: Node = this.root;
    for (const part of path.split('/')) {
      if (!part) continue;
      if (!n.children) throw new FsError('ENOTDIR');
      const next = n.children.get(pathKey(part));
      if (!next) return undefined;
      n = next;
    }
    return n;
  }

  private need(path: string): Node {
    const n = this.walk(path);
    if (!n) throw new FsError('ENOENT');
    return n;
  }

  /** The folder a path names an entry of, and the entry's name (one every disk takes) */
  private place(path: string): { dir: Dir; name: string; key: string } {
    const i = path.lastIndexOf('/');
    const dir = this.need(path.slice(0, i) || '/');
    if (!isDir(dir)) throw new FsError('ENOTDIR');
    const name = path.slice(i + 1).normalize('NFC');
    if (nameProblem(name)) throw new FsError('EINVAL');
    return { dir, name, key: pathKey(name) };
  }

  private add(dir: Dir, name: string, kind: 'file' | 'dir', content?: { data?: Uint8Array; of?: string; size: number }): Node {
    const n: Node = {
      id: `+${++this.made}`,
      name,
      parent: dir,
      stat: { kind, size: content?.size ?? 0, mtime: this.now(), mode: kind === 'dir' ? 0o755 : 0o644, owner: dir.stat.owner },
      ...(kind === 'dir' ? { children: new Map() } : { data: content?.data, of: content?.of })
    };
    dir.children.set(pathKey(name), n);
    return n;
  }

  /** The bytes a file holds that count against WRITE_MAX: those the run made it hold */
  private owned(n: Node) {
    return n.of || (this.was.has(n.id) && !n.written) ? 0 : (n.data?.length ?? 0);
  }

  private detach(n: Node) {
    n.parent?.children.delete(pathKey(n.name));
    this.held -= this.owned(n);
  }

  /** A file's content: read of the app the first time (once for every copy of it) */
  private async content(n: Node): Promise<Uint8Array> {
    if (n.data) return n.data;
    const id = n.of ?? n.id;
    let p = this.reads.get(id);
    if (!p) {
      p = this.load(id).then((data) => (this.originals.set(id, data), data));
      this.reads.set(id, p);
      p.catch(() => this.reads.delete(id));
    }
    return (n.data = await p);
  }

  /** Whether a file of that size may be at a path: the app opens none larger again. A scratch folder's is not given back */
  private allowed(path: string, size: number) {
    return size <= MAX_FILE_BYTES || this.scratchPaths.some((s) => pathKey(path).startsWith(s));
  }

  private allow(path: string, size: number) {
    if (!this.allowed(path, size)) throw new FsError('EFBIG', `${mb(size)} is more than one file may hold (${mb(MAX_FILE_BYTES)}): make it smaller, or write it as several files`);
  }

  /** The size of the largest file of a node that the run made or changed */
  private largest(n: Node): number {
    if (n.children) return Math.max(0, ...[...n.children.values()].map((c) => this.largest(c)));
    return this.was.has(n.id) && !n.written ? 0 : n.stat.size;
  }

  /** Give a file a new content, within WRITE_MAX for all a run makes */
  private setData(n: Node, data: Uint8Array) {
    const owned = this.owned(n);
    if (this.held - owned + data.length > WRITE_MAX) throw new FsError('ENOSPC');
    this.held += data.length - owned;
    n.emptied = data.length ? undefined : { data: n.data, of: n.of, written: n.written, stat: n.stat };
    n.data = data;
    n.of = undefined;
    if (this.was.has(n.id)) n.written = true;
    n.stat = { ...n.stat, size: data.length, mtime: this.now() };
  }

  async stat(path: string) {
    return this.walk(path)?.stat ?? null;
  }

  async readdir(path: string) {
    const n = this.need(path);
    if (!n.children) throw new FsError('ENOTDIR');
    return [...n.children.values()].map((c) => ({ name: c.name, stat: c.stat }));
  }

  async read(path: string) {
    const n = this.need(path);
    if (n.children) throw new FsError('EISDIR');
    return this.content(n);
  }

  async write(path: string, data: Uint8Array, o?: { append?: boolean }) {
    const n = this.walk(path);
    if (n?.children) throw new FsError('EISDIR');
    if (n) {
      const all = o?.append ? concat(await this.content(n), data) : data;
      try {
        this.allow(path, all.length);
        this.setData(n, all);
      } catch (e) {
        // Refused: what > emptied for it is as it was
        if (n.emptied && !o?.append) this.held += this.owned(Object.assign(n, n.emptied, { emptied: undefined }));
        throw e;
      }
      return;
    }
    const { dir, name } = this.place(path);
    this.allow(path, data.length);
    this.setData(this.add(dir, name, 'file'), data);
  }

  async problemOf(sizes: ReadonlyMap<string, number>) {
    const named = (files: [string, number][]) => files.sort(([, a], [, b]) => b - a).slice(0, NAMED).map(([path, n]) => `${path} (${mb(n)})`).join(', ');
    const large = [...sizes].filter(([path, n]) => !this.allowed(path, n));
    if (large.length) return `one file may hold ${mb(MAX_FILE_BYTES)}, and it wrote ${named(large)}. Make it smaller, or write it as several files`;
    let { held } = this;
    for (const [path, size] of sizes) {
      const n = this.walk(path);
      held += size - (n && !n.children ? this.owned(n) : 0);
    }
    if (held <= WRITE_MAX) return undefined;
    return `the files one command line writes may hold ${mb(WRITE_MAX)} together, and it wrote ${mb([...sizes.values()].reduce((a, b) => a + b, 0))}: ${named([...sizes])}. Write smaller files, or fewer in one line`;
  }

  async mkdir(path: string) {
    if (this.walk(path)) throw new FsError('EEXIST');
    const { dir, name } = this.place(path);
    this.add(dir, name, 'dir');
  }

  async rename(from: string, to: string) {
    const n = this.need(from);
    if (n === this.root) throw new FsError('EINVAL');
    const { dir, name, key } = this.place(to);
    const there = dir.children.get(key);
    // Another spelling of its own name ('a.md' → 'A.md')
    if (there === n) {
      n.name = name;
      return;
    }
    for (let p: Node | null = dir; p; p = p.parent) if (p === n) throw new FsError('EINVAL');
    if (there?.children) throw new FsError('EISDIR');
    if (there && n.children) throw new FsError('ENOTDIR');
    this.allow(to, this.largest(n));
    if (there) this.detach(there);
    n.parent?.children.delete(pathKey(n.name));
    n.name = name;
    n.parent = dir;
    dir.children.set(key, n);
  }

  async copy(from: string, to: string) {
    const s = this.need(from);
    if (s.children) throw new FsError('EISDIR');
    const { dir, name, key } = this.place(to);
    const there = dir.children.get(key);
    if (there === s) return;
    if (there?.children) throw new FsError('EISDIR');
    this.allow(to, s.stat.size);
    // Over a file that is there: that file gets the content, and keeps its id
    if (there) return this.setData(there, await this.content(s));
    const of = s.of ?? (this.was.has(s.id) && !s.written ? s.id : undefined);
    if (of) this.add(dir, name, 'file', { data: s.data, of, size: s.stat.size });
    else this.setData(this.add(dir, name, 'file'), await this.content(s));
  }

  async remove(path: string) {
    const n = this.need(path);
    if (n === this.root) throw new FsError('EINVAL');
    if (n.children?.size) throw new FsError('ENOTEMPTY');
    this.detach(n);
  }

  /** What the run changed, outside the scratch folders (shell-protocol.ts WireChange) */
  changes(): WireChange[] {
    const out: WireChange[] = [];
    const kept = new Set<string>([this.root.id]);
    const visit = (dir: Dir) => {
      for (const n of dir.children.values()) {
        kept.add(n.id);
        const was = this.was.get(n.id);
        if (was) {
          if (was.parent !== dir.id || was.name !== n.name) out.push({ op: 'move', id: n.id, parent: dir.id, name: n.name });
          if (n.written && n.data && !same(this.originals.get(n.id), n.data)) out.push({ op: 'write', id: n.id, data: n.data });
        } else if (n.children) out.push({ op: 'mkdir', id: n.id, parent: dir.id, name: n.name });
        else if (n.of) out.push({ op: 'copy', id: n.id, parent: dir.id, name: n.name, of: n.of });
        // A file made has the content it was given (setData)
        else out.push({ op: 'create', id: n.id, parent: dir.id, name: n.name, data: n.data ?? new Uint8Array() });
        if (isDir(n) && !this.scratch.has(n)) visit(n);
      }
    };
    visit(this.root);
    // What is in a folder before the folder: the tree was given folders first
    for (const id of [...this.was.keys()].reverse()) if (!kept.has(id)) out.push({ op: 'remove', id });
    return out;
  }
}

function concat(a: Uint8Array, b: Uint8Array) {
  const all = new Uint8Array(a.length + b.length);
  all.set(a);
  all.set(b, a.length);
  return all;
}
