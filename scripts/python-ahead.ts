// The memory of a Python that has started and imported bpy's modules, and what scripts import most (Pyodide's snapshot):
// one begun from it is ready in a tenth of the time, as Pyodide's own start compiles a hundred modules from their source.
// It is made for the build, the dev server and e2e from the Pyodide the app ships and src/lib/bpy/python, kept in
// tmp/python-ahead/ by what it is made of, and fetched by the app when blender first runs (src/lib/sandbox/python.ts).
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { fsOf, internalsOf } from '../sandbox/pyodide.ts';
import { BPY_PATH } from '../src/lib/bpy/path.ts';

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SCRIPT), '..');
const MODULES = join(ROOT, 'src/lib/bpy/python');
/** Where it is kept, from the project's folder */
const DIR = 'tmp/python-ahead';

/** bpy's modules by their paths, in the same order on any machine */
const modules = (): string[] =>
  readdirSync(MODULES, { recursive: true, encoding: 'utf8' })
    .map((p) => p.replaceAll('\\', '/'))
    .filter((p) => p.endsWith('.py'))
    .sort();

/**
 * Imports everything, then takes bpy's modules out of sys.modules again, into one the host puts them back from
 * (sandbox/bpy.ts): a Python that runs a script without bpy has none. What is left of the start is as in any Python: no
 * file of bpy's, one empty entry on sys.path
 */
const IMPORT = String.raw`
def _ahead(names, path):
    import gc, importlib, sys, types
    sys.path.insert(0, path)
    for name in names:
        importlib.import_module(name)
    sys.path.remove(path)
    sys.path.remove("")
    sys.path_importer_cache.clear()
    ours = {name.split(".")[0] for name in names}
    keep = types.ModuleType("_bpy_ahead")
    keep.modules = {n: sys.modules.pop(n) for n in list(sys.modules) if n.split(".")[0] in ours}
    sys.modules["_bpy_ahead"] = keep
    # What runs a script needs, and what scripts import most
    for name in STANDARD.split():
        importlib.import_module(name)
    importlib.invalidate_caches()
    # Seeded anew in each Python begun from here (sandbox/pyodide.ts)
    sys.modules["random"].seed(0)
    gc.collect()

STANDARD = "ast array base64 bisect collections colorsys contextlib copy csv dataclasses datetime enum functools glob hashlib heapq importlib.util io itertools json math operator os os.path pathlib random re runpy shutil signal statistics string struct sys tempfile textwrap time traceback types typing warnings zlib"
`;

/** Clears the room that was freed, up to where the memory in use ends: what lay there would only be downloaded */
function clearFreed(m: ReturnType<typeof internalsOf>): void {
  const end = m._malloc(1 << 20);
  const taken = [end];
  for (let size = 1 << 18; size >= 64; size >>= 2)
    for (let p = m._malloc(size); ; p = m._malloc(size)) {
      taken.push(p);
      if (!p || p > end) break;
      m.HEAPU8.fill(0, p, p + size);
    }
  for (const p of taken) m._free(p);
}

/** The snapshot, gzipped: the same bytes whenever it is made of the same, so that a browser that has it keeps it */
async function make(): Promise<Buffer> {
  const { loadPyodide } = await import('pyodide');
  // Nothing of the moment, and nothing by chance
  Date.now = () => Date.UTC(2026, 0, 1);
  performance.now = () => 1000;
  crypto.getRandomValues = (a) => (ArrayBuffer.isView(a) && new Uint8Array(a.buffer, a.byteOffset, a.byteLength).fill(0), a);
  const py = await loadPyodide({ _makeSnapshot: true, _sysExecutable: '/home/pyodide/this.program', env: { HOME: '/home/pyodide', PYTHONHASHSEED: '0' } });
  const fs = fsOf(py);
  const paths = modules();
  for (const p of paths) {
    fs.mkdirTree(`${BPY_PATH}/${p}`.replace(/\/[^/]*$/, ''));
    fs.writeFile(`${BPY_PATH}/${p}`, readFileSync(join(MODULES, p)));
  }
  const names = paths.map((p) => p.replace(/(\/__init__)?\.py$/, '').replaceAll('/', '.'));
  py.runPython(`${IMPORT}\n_ahead(${JSON.stringify(names)}, ${JSON.stringify(BPY_PATH)})\ndel _ahead, STANDARD`);
  clearFreed(internalsOf(py));
  return gzipSync(py.makeMemorySnapshot(), { level: 9 });
}

/** The files it is made of, from the project's folder */
export const madeOf = (): string[] => ['node_modules/pyodide/package.json', 'node_modules/pyodide/pyodide.asm.wasm', 'scripts/python-ahead.ts', 'src/lib/bpy/path.ts', ...modules().map((p) => `src/lib/bpy/python/${p}`)];

/** The path of the snapshot's file, from the project's folder: made when there is none of what it would be made of now */
export async function pythonAhead(): Promise<string> {
  const hash = createHash('sha256');
  for (const f of madeOf()) hash.update(`${f}\n`).update(readFileSync(join(ROOT, f)));
  const file = `${DIR}/bpy-${hash.digest('hex').slice(0, 16)}.bin`;
  if (!existsSync(join(ROOT, file))) {
    mkdirSync(join(ROOT, DIR), { recursive: true });
    // In a process of its own: it stops the clock
    const part = join(ROOT, `${file}.${process.pid}.part`);
    await promisify(execFile)(process.execPath, ['--no-warnings=ExperimentalWarning', SCRIPT, part]);
    for (const old of readdirSync(join(ROOT, DIR))) if (old.endsWith('.bin')) rmSync(join(ROOT, DIR, old));
    renameSync(part, join(ROOT, file));
  }
  return file;
}

const [, script, out] = process.argv;
if (script === SCRIPT && out) writeFileSync(out, await make());
