// The tree in memory: every node of a store by id, the nodes in each folder, and the path each node has (a folder's
// with a closing '/': 'a/b/'; a file's 'a/b/c.md'), with an index of paths. Paths are worked out from the entries;
// renaming or moving a folder works out its contents' paths again here, in memory, and changes no other node.
import type { Node, NodeId } from './types';
import { pathKey } from './names';

export class Tree {
  private nodes = new Map<NodeId, Node>();
  /** Folder (null: the top) → the nodes in it */
  private kids = new Map<NodeId | null, Set<NodeId>>();
  private paths = new Map<NodeId, string>();
  /** Path key → node */
  private byKey = new Map<string, NodeId>();

  get(id: NodeId): Node | undefined {
    return this.nodes.get(id);
  }

  /** Every node, in no order */
  all(): IterableIterator<Node> {
    return this.nodes.values();
  }

  get size(): number {
    return this.nodes.size;
  }

  /** The nodes right inside a folder (null: the top) */
  children(dir: NodeId | null): Node[] {
    return [...(this.kids.get(dir) ?? [])].flatMap((id) => this.nodes.get(id) ?? []);
  }

  /** Every node inside a folder, at any depth (not the folder itself) */
  descendants(dir: NodeId): Node[] {
    const out: Node[] = [];
    const walk = (id: NodeId) => {
      for (const k of this.kids.get(id) ?? []) {
        const n = this.nodes.get(k);
        if (n) out.push(n);
        walk(k);
      }
    };
    walk(dir);
    return out;
  }

  /** A node's path ('' for one not in the tree) */
  pathOf(id: NodeId): string {
    return this.paths.get(id) ?? '';
  }

  /** The node at a path (a folder's with or without its closing '/'), compared as paths are */
  at(path: string): Node | undefined {
    const k = pathKey(path);
    const id = this.byKey.get(k) ?? (k.endsWith('/') ? undefined : this.byKey.get(`${k}/`));
    return id === undefined ? undefined : this.nodes.get(id);
  }

  /** Whether a path key ('a/b.md', or a folder's 'a/b/') is a node's */
  has(key: string): boolean {
    return this.byKey.has(key);
  }

  /** The node whose path key this is */
  idAt(key: string): NodeId | undefined {
    return this.byKey.get(key);
  }

  /** Add or replace nodes; the paths of those whose entry changed, and of everything inside them, are worked out again */
  put(nodes: readonly Node[]) {
    const moved: NodeId[] = [];
    for (const n of nodes) {
      const had = this.nodes.get(n.id);
      if (had && had.parent === n.parent && had.name === n.name && had.kind === n.kind) {
        this.nodes.set(n.id, n);
        continue;
      }
      if (had) this.kids.get(had.parent)?.delete(n.id);
      this.nodes.set(n.id, n);
      let set = this.kids.get(n.parent);
      if (!set) this.kids.set(n.parent, (set = new Set()));
      set.add(n.id);
      moved.push(n.id);
    }
    this.reindex(moved);
  }

  /** Take nodes out (a folder's contents are the caller's to take out too) */
  remove(ids: readonly NodeId[]) {
    for (const id of ids) {
      const n = this.nodes.get(id);
      if (!n) continue;
      this.kids.get(n.parent)?.delete(id);
      this.nodes.delete(id);
      this.unindex(id);
    }
  }

  clear() {
    this.nodes.clear();
    this.kids.clear();
    this.paths.clear();
    this.byKey.clear();
  }

  private unindex(id: NodeId) {
    const old = this.paths.get(id);
    if (old === undefined) return;
    const k = pathKey(old);
    if (this.byKey.get(k) === id) this.byKey.delete(k);
    this.paths.delete(id);
  }

  /** Work out the paths of these nodes and of everything inside them (each from its parent's, parents first) */
  private reindex(ids: NodeId[]) {
    const todo = new Set<NodeId>();
    const add = (id: NodeId) => {
      if (todo.has(id)) return;
      todo.add(id);
      for (const k of this.kids.get(id) ?? []) add(k);
    };
    for (const id of ids) add(id);
    const done = new Set<NodeId>();
    const path = (id: NodeId, seen: number): string => {
      const n = this.nodes.get(id);
      if (n && todo.has(id) && !done.has(id)) {
        // A parent not in the tree (yet), or a loop, puts the node at the top
        const parent = n.parent !== null && this.nodes.has(n.parent) && seen < 64 ? path(n.parent, seen + 1) : '';
        this.unindex(id);
        const p = parent + n.name + (n.kind === 'dir' ? '/' : '');
        this.paths.set(id, p);
        this.byKey.set(pathKey(p), id);
        done.add(id);
      }
      return this.paths.get(id) ?? '';
    };
    for (const id of todo) path(id, 0);
  }
}
