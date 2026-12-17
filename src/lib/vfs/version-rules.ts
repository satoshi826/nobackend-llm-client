// Which versions a file keeps, worked out as its content changes (loaded with the first change: versions.ts): its
// latest versions, as many as its limit says, never fewer than two (the current one and the one before, for undo). A
// change that keeps no previous stamp (appending to a file, a page saving its data) amends the current version: the one
// it replaces is not kept.
import type { Content, StoreOp } from './store';
import type { FileNode, NodeId } from './types';
import type { Version, VersionStore } from './versions';

/** How many of its latest versions a file keeps, by the file as it is now (never fewer than two) */
export type VersionLimit = (n: FileNode) => number;

const rowOf = (n: FileNode, key: string): Version => ({ fileId: n.id, ...n.current, mime: n.mime, bytes: n.bytes, key });

/** The rows of a file that stay: its latest `limit`, and the one before the current one */
function staying(n: FileNode, rows: Iterable<Version>, limit: VersionLimit): Set<Version> {
  const newest = [...rows].filter((v) => v.at <= n.current.at).sort((a, b) => b.at - a.at);
  const keep = new Set(newest.slice(0, Math.max(2, limit(n))));
  for (const v of newest) if (v.at === n.previous?.at) keep.add(v);
  return keep;
}

/**
 * Keep the versions these changes make and replace, before the store writes them (a replaced content is read from
 * where it is now). before: a node as it is before the changes; current: its current content there. Returns the rows
 * it added, to take back when the store's commit fails
 */
export async function keepVersions(ops: readonly StoreOp[], versions: VersionStore, limit: VersionLimit, before: (id: NodeId) => FileNode | undefined, current: (n: FileNode) => Promise<Content | undefined>): Promise<Version[]> {
  const put: Version[] = [];
  const remove: Version[] = [];
  const contents: [string, Content][] = [];
  const added: Version[] = [];
  for (const op of ops) {
    if (op.op !== 'put' || op.node.kind !== 'file' || op.contents?.current === undefined) continue;
    const n = op.node;
    const rows = new Map((await versions.list(n.id)).map((v) => [v.at, v]));
    const made = rowOf(n, await versions.key(op.contents.current));
    if (!rows.has(made.at)) added.push(made);
    put.push(made);
    const was = before(n.id);
    let replaced: Version | undefined;
    if (was && was.current.at !== made.at) {
      const old = rows.get(was.current.at);
      // Replaced, it is kept (from where it is now, unless its content is kept already); amended, it goes
      if (n.previous?.at === was.current.at) replaced = old ?? rowOf(was, '');
      else if (old) {
        rows.delete(old.at);
        remove.push(old);
      }
    }
    if (replaced) rows.set(replaced.at, replaced);
    rows.set(made.at, made);
    const stay = staying(n, rows.values(), limit);
    for (const v of rows.values()) if (!stay.has(v)) remove.push(v);
    if (was && replaced && stay.has(replaced) && !(replaced.key && (await versions.has(replaced.key)))) {
      const c = await current(was);
      if (c !== undefined) {
        const key = await versions.key(c);
        contents.push([key, c]);
        put.push({ ...replaced, key });
      }
    }
  }
  if (put.length || remove.length) await versions.commit({ put, remove, contents });
  return added;
}

/** Let a file's versions beyond its limit go (after the limit was lowered) */
export async function trim(n: FileNode, versions: VersionStore, limit: VersionLimit): Promise<void> {
  const rows = await versions.list(n.id);
  const stay = staying(n, rows, limit);
  const remove = rows.filter((v) => !stay.has(v));
  if (remove.length) await versions.commit({ put: [], remove, contents: [] });
}

/** Versions in memory (a temporary chat's files), each content by its SHA-256 */
export function memoryVersions(): VersionStore {
  const rows = new Map<string, Version>();
  const kept = new Map<string, Content>();
  const id = (v: { fileId: NodeId; at: number }) => `${v.fileId}:${v.at}`;
  const named = (key: string) => [...rows.values()].some((v) => v.key === key);
  return {
    list: async (fileId) => [...rows.values()].filter((v) => v.fileId === fileId),
    key: contentKey,
    has: async (key) => kept.has(key),
    async read(key, mime) {
      const c = kept.get(key);
      return c instanceof Blob && mime && c.type !== mime ? c.slice(0, c.size, mime) : c;
    },
    async commit(c) {
      for (const [key, content] of c.contents) kept.set(key, content);
      for (const v of c.remove) rows.delete(id(v));
      for (const v of c.put) rows.set(id(v), v);
      for (const v of c.remove) if (!named(v.key)) kept.delete(v.key);
    },
    async drop(fileIds) {
      const gone = [...rows.values()].filter((v) => fileIds.includes(v.fileId));
      for (const v of gone) rows.delete(id(v));
      for (const v of gone) if (!named(v.key)) kept.delete(v.key);
    }
  };
}

/** A content's bytes as a key is made of: a mark of its kind (a text and bytes are two contents), then the bytes */
export async function keyBytes(content: Content): Promise<Uint8Array<ArrayBuffer>> {
  const body = typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(await content.arrayBuffer());
  const out = new Uint8Array(body.length + 1);
  out[0] = typeof content === 'string' ? 0x74 : 0x62;
  out.set(body, 1);
  return out;
}

/** A key as text: base64url without padding */
export const keyText = (digest: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

/** A content's SHA-256, as a key */
export const contentKey = async (content: Content): Promise<string> => keyText(await crypto.subtle.digest('SHA-256', await keyBytes(content)));
