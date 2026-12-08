// What a Python run changed in the files it was given: its filesystem afterwards compared, by bytes, with what it got,
// as edits for the shell's filesystem. A file it removed whose bytes it then wrote elsewhere was moved (renamed); a
// file it was not given is never taken as removed; __pycache__ is Python's own, never a change.

/** Files by absolute path, and folders */
export interface PyTree {
  files: Map<string, Uint8Array>;
  dirs: Set<string>;
}

export type PyEdit =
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
export function pyDiff(given: PyTree, found: PyTree): PyEdit[] {
  const made = [...found.dirs].filter((d) => !given.dirs.has(d) && !isCache(d)).sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1));
  const gone = [...given.files.keys()].filter((p) => !found.files.has(p) && !isCache(p));
  const added = [...found.files.keys()].filter((p) => !given.files.has(p) && !isCache(p));
  const changed = [...found.files.keys()].filter((p) => given.files.has(p) && !isCache(p) && !same(given.files.get(p)!, found.files.get(p)!));
  const renames: PyEdit[] = [];
  const paired = new Set<string>();
  const removed: string[] = [];
  for (const from of gone) {
    const bytes = given.files.get(from)!;
    const to = added.find((p) => !paired.has(p) && same(found.files.get(p)!, bytes));
    if (to === undefined) removed.push(from);
    else {
      paired.add(to);
      renames.push({ op: 'rename', from, to });
    }
  }
  const writes: PyEdit[] = [...added.filter((p) => !paired.has(p)), ...changed].map((path) => ({ op: 'write', path, data: found.files.get(path)! }));
  const dirsGone = [...given.dirs].filter((d) => !found.dirs.has(d) && !isCache(d)).sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : 1));
  return [...made.map((path): PyEdit => ({ op: 'mkdir', path })), ...renames, ...writes, ...removed.map((path): PyEdit => ({ op: 'remove', path })), ...dirsGone.map((path): PyEdit => ({ op: 'rmdir', path }))];
}
