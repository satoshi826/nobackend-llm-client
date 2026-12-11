// What a run of python3 or node changed in the files it was given: its files afterwards compared, by bytes, with what
// it got, as edits for the shell's filesystem. A file it removed whose bytes it then wrote elsewhere was moved (renamed); a
// file it was not given is never taken as removed; __pycache__ is Python's own, never a change.
import { isRecord } from '../src/lib/parse';

/** Files by absolute path, and folders */
export interface RunTree {
  files: Map<string, Uint8Array>;
  dirs: Set<string>;
}

export type RunEdit =
  | { op: 'mkdir'; path: string }
  | { op: 'rename'; from: string; to: string }
  | { op: 'write'; path: string; data: Uint8Array }
  | { op: 'remove'; path: string }
  | { op: 'rmdir'; path: string };

const isCache = (path: string) => path.split('/').includes('__pycache__');
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const depth = (path: string) => path.split('/').length;

/**
 * The edits that make `given` into `found`, in an order a filesystem takes them: folders made (outer first), moves,
 * writes, files removed, folders removed (inner first)
 */
export function runDiff(given: RunTree, found: RunTree): RunEdit[] {
  const made = [...found.dirs].filter((d) => !given.dirs.has(d) && !isCache(d)).sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1));
  const gone = [...given.files].filter(([p]) => !found.files.has(p) && !isCache(p));
  const added = [...found.files].filter(([p]) => !given.files.has(p) && !isCache(p));
  const changed = [...found.files].filter(([p, data]) => {
    const was = given.files.get(p);
    return was !== undefined && !isCache(p) && !same(was, data);
  });
  const renames: RunEdit[] = [];
  const paired = new Set<string>();
  const removed: string[] = [];
  for (const [from, bytes] of gone) {
    const to = added.find(([p, data]) => !paired.has(p) && same(data, bytes))?.[0];
    if (to === undefined) removed.push(from);
    else {
      paired.add(to);
      renames.push({ op: 'rename', from, to });
    }
  }
  const writes: RunEdit[] = [...added.filter(([p]) => !paired.has(p)), ...changed].map(([path, data]) => ({ op: 'write', path, data }));
  const dirsGone = [...given.dirs].filter((d) => !found.dirs.has(d) && !isCache(d)).sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : 1));
  return [...made.map((path): RunEdit => ({ op: 'mkdir', path })), ...renames, ...writes, ...removed.map((path): RunEdit => ({ op: 'remove', path })), ...dirsGone.map((path): RunEdit => ({ op: 'rmdir', path }))];
}

/** An edit as the shell's python3 takes it from the Python worker, in its shape only */
export function parseRunEdit(v: unknown): RunEdit | undefined {
  if (!isRecord(v)) return undefined;
  const { op, path, from, to, data } = v;
  if (op === 'rename') return typeof from === 'string' && typeof to === 'string' ? { op, from, to } : undefined;
  if (typeof path !== 'string') return undefined;
  if (op === 'write') return data instanceof Uint8Array ? { op, path, data } : undefined;
  return op === 'mkdir' || op === 'remove' || op === 'rmdir' ? { op, path } : undefined;
}
