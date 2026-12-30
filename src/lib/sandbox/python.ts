// The shell's python3 in the sandbox runs the Python the user installed in this browser: asked on its first run, or
// from Settings → Running code. Installing keeps Pyodide's files, which the app ships (the package `pyodide`, hashed
// into assets/ by the build), in the database (the python table), each checked first against the sha256 pinned here;
// every Python after starts from those, never from the network or the Service Worker's cache. The packages its code
// imports are kept the same way the first time a Python loads them, without asking: the wheels the app ships
// (python-packages.ts), checked against their pinned sha256, and Pyodide's from its CDN (fetched by the sandbox, as its
// network allows), checked against the sha256 in Pyodide's lock file, itself pinned here. It is not backed up and does
// not make the data worth keeping (state/keep-data.ts): it can be installed again.
// The sandbox has no origin and the app's files are its own (CORP), so the app hands them over as Blobs, with the
// Python worker's script.
// The linter reads these as the modules themselves; with ?url each is its file's address
/* oxlint-disable import/default */
import mjsUrl from 'pyodide/pyodide.mjs?url';
import asmUrl from 'pyodide/pyodide.asm.mjs?url';
import wasmUrl from 'pyodide/pyodide.asm.wasm?url';
import stdlibUrl from 'pyodide/python_stdlib.zip?url';
import lockUrl from 'pyodide/pyodide-lock.json?url';
import manifoldMjsUrl from 'manifold-3d?url';
import manifoldWasmUrl from 'manifold-3d/manifold.wasm?url';
import fontUrl from './bpy-letters.json?url';
/* oxlint-enable import/default */
import { BPY_FILES, PYODIDE_FILES, PYODIDE_VERSION, type PyodideFiles } from '../../../sandbox/shell-protocol';
import { db, type PythonFileRecord } from '../db/schema';
import { isRecord } from '../parse';
import { dropSpares } from './client';
import { PYTHON_PACKAGES, withPythonPackages } from './python-packages';

/** A file of the app's, as a Blob of this type; onBytes is told of each part of it as it arrives */
export async function fetchBlob(url: string, type: string, init?: RequestInit, onBytes?: (n: number) => void): Promise<Blob> {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  if (!onBytes || !r.body) {
    const b = await r.blob();
    return b.type === type ? b : new Blob([b], { type });
  }
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const reader = r.body.getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    parts.push(part.value);
    onBytes(part.value.byteLength);
  }
  return new Blob(parts, { type });
}

/** Pyodide's own files: what installing Python keeps, each with its size and sha256 (a test checks them against the package) */
export const PYODIDE_CORE = [
  { name: 'pyodide.mjs', url: mjsUrl, type: 'text/javascript', bytes: 17_758, sha256: '1bb8cc14f9405aaa7cd4e00c12edd0a8539de9cc026618d6ee5a9663f367dc70' },
  { name: 'pyodide.asm.mjs', url: asmUrl, type: 'text/javascript', bytes: 1_250_259, sha256: '22514b8be6980e28a02c8b1d6387ce8dfe666fc4edf8d547cff5dce29ff4d972' },
  { name: 'pyodide.asm.wasm', url: wasmUrl, type: 'application/wasm', bytes: 9_597_892, sha256: 'e14d49ceca9b4a0e274ea918f3a898de2d3880b6e5573a6cfe1a2267ecc70329' },
  { name: 'python_stdlib.zip', url: stdlibUrl, type: 'application/zip', bytes: 2_545_550, sha256: '2bd3394a145bfbbe5bbc9d9d6ab9136abbb986c6fef6c142b3a2962227aa5c28' },
  { name: 'pyodide-lock.json', url: lockUrl, type: 'application/json', bytes: 119_077, sha256: '5dc2fc119108bc148c7457dc86e7675b5c87e1cafd420b9c34c1eaef7b36c010' }
] as const;
type CoreName = (typeof PYODIDE_CORE)[number]['name'];

/** What installing Python takes */
export const PYTHON_SIZE = PYODIDE_CORE.reduce((n, f) => n + f.bytes, 0);

/** The Python installed (the Pyodide the app ships): when, how much it takes, and its packages with what each takes */
export interface PythonInstall {
  at: number;
  bytes: number;
  packages: { name: string; version: string; bytes: number }[];
}

/** What python3 says when no Python is installed, after "Python did not start: " (sandbox/python-command.ts) */
export const NOT_INSTALLED = 'it is not installed in this browser. The user is asked to install it before a bash line that runs python3 (or in Settings → Running code)';

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
/** The Blob, when its sha256 is the one given; else it is refused */
async function checked(name: string, data: Blob, sha256: string): Promise<Blob> {
  if (hex(await crypto.subtle.digest('SHA-256', await data.arrayBuffer())) !== sha256) throw new Error(`${name} is not the file the app expects (its sha256 differs)`);
  return data;
}

/** Pyodide's own files kept, by name: none when Python is not installed (or another Pyodide than the app's is) */
async function core(): Promise<Map<CoreName, PythonFileRecord> | undefined> {
  const rows = await db().python.bulkGet(PYODIDE_CORE.map((f) => f.name));
  const out = new Map<CoreName, PythonFileRecord>();
  for (const [i, f] of PYODIDE_CORE.entries()) {
    const row = rows[i];
    if (row?.version !== PYODIDE_VERSION) return undefined;
    out.set(f.name, row);
  }
  return out;
}

/** The Python installed, or undefined when there is none */
export async function installedPython(): Promise<PythonInstall | undefined> {
  const own = await core();
  if (!own) return undefined;
  const packages = (await db().python.toArray()).flatMap((r) => (r.package ? [{ name: r.package, version: r.version, bytes: r.data.size }] : []));
  packages.sort((a, b) => a.name.localeCompare(b.name));
  const rows = [...own.values()];
  return { at: Math.min(...rows.map((r) => r.at)), bytes: rows.reduce((n, r) => n + r.data.size, 0), packages };
}

/**
 * Install Python: Pyodide's files, fetched from the app past the Service Worker's cache (they are kept here instead)
 * and checked, in place of whatever was kept before; onBytes is told of each part fetched, and signal stops it
 */
export async function installPython({ signal, onBytes }: { signal?: AbortSignal; onBytes?: (n: number) => void } = {}): Promise<void> {
  const files = await Promise.all(
    PYODIDE_CORE.map(async (f) => ({ name: f.name, data: await checked(f.name, await fetchBlob(f.url, f.type, { cache: 'no-store', signal }, onBytes), f.sha256), version: PYODIDE_VERSION, at: Date.now() }))
  );
  signal?.throwIfAborted();
  const d = db();
  await d.transaction('rw', d.python, async () => {
    await d.python.clear();
    await d.python.bulkPut(files);
  });
}

/** Remove Python and its packages: the next python3 asks to install it again */
export async function removePython(): Promise<void> {
  await db().python.clear();
  dropSpares();
}

/** How long the memory of a Python started ahead is waited for: one still on its way is not faster than starting Python */
const MEMORY_MS = 1000;
let memory: Promise<Blob | undefined> | undefined;
/** That memory (scripts/python-ahead.ts), which the Service Worker keeps once it was fetched; none when it takes long: a run after this one has it */
function pythonMemory(): Promise<Blob | undefined> {
  memory ??= import('./python-memory.on-use')
    .then(({ default: url }) => fetchBlob(url, 'application/gzip'))
    .catch(() => undefined)
    .finally(() => (memory = undefined));
  return Promise.race([memory, new Promise<undefined>((resolve) => setTimeout(resolve, MEMORY_MS))]);
}

let worker: Promise<string> | undefined;
/**
 * Pyodide's files for a Python worker, from those installed, with its script; refused when Python is not installed.
 * bpy: for blender, which takes less time to start with more
 */
export async function pyodideFiles(bpy = false): Promise<PyodideFiles> {
  const own = await core();
  if (!own) throw new Error(NOT_INSTALLED);
  const ahead = bpy ? pythonMemory() : undefined;
  worker ??= import('../../../sandbox/python-worker.ts?sandbox-worker').then((m) => m.default);
  // A failed load is tried again next time
  worker.catch(() => (worker = undefined));
  const file = (name: CoreName) => {
    const row = own.get(name);
    if (!row) throw new Error(NOT_INSTALLED);
    return row.data;
  };
  return {
    worker: await worker,
    mjs: file('pyodide.mjs'),
    asm: file('pyodide.asm.mjs'),
    wasm: file('pyodide.asm.wasm'),
    stdlib: file('python_stdlib.zip'),
    lock: withPythonPackages(await file('pyodide-lock.json').text(), PYODIDE_FILES),
    memory: await ahead
  };
}

/** A package of Pyodide's lock file by its wheel's file name: its name, version and sha256 */
async function lockEntry(fileName: string): Promise<{ name: string; version: string; sha256: string } | undefined> {
  const lock: unknown = JSON.parse((await (await db().python.get('pyodide-lock.json'))?.data.text()) ?? '{}');
  const packages = isRecord(lock) && isRecord(lock.packages) ? Object.values(lock.packages) : [];
  for (const p of packages) {
    if (!isRecord(p) || p.file_name !== fileName) continue;
    const { name, version, sha256 } = p;
    return typeof name === 'string' && typeof version === 'string' && typeof sha256 === 'string' ? { name, version, sha256 } : undefined;
  }
  return undefined;
}

/** bpy's files: where the app has them, and their types */
const BPY = new Map<string, [url: string, type: string]>([
  [BPY_FILES.mjs, [manifoldMjsUrl, 'text/javascript']],
  [BPY_FILES.wasm, [manifoldWasmUrl, 'application/wasm']],
  [BPY_FILES.letters, [fontUrl, 'application/json']]
]);

/**
 * A file a Python loads as it runs, by its name: one of bpy's, or a package's wheel: the one kept, else one the app
 * ships (fetched, checked and kept); null for one of Pyodide's not kept yet, which the sandbox fetches from its CDN
 * (and hands back: keepPythonPackage)
 */
export async function pythonFile(name: string): Promise<Blob | null> {
  const bpy = BPY.get(name);
  if (bpy) return fetchBlob(...bpy);
  const script = name === BPY_FILES.bpy ? import('./bpy.on-use') : name === BPY_FILES.blend ? import('./bpy-blend.on-use') : undefined;
  if (script) return new Blob([(await script).default], { type: 'text/javascript' });
  const kept = await db().python.get(name);
  if (kept?.package) return kept.data;
  const shipped = PYTHON_PACKAGES.find((p) => p.file === name);
  if (!shipped) return null;
  const { default: urls } = await import('virtual:python-packages');
  const url = Object.hasOwn(urls, name) ? urls[name] : undefined;
  if (url === undefined) throw new Error(`${name} is not among the Python packages the app ships`);
  const data = await checked(name, await fetchBlob(url, 'application/zip', { cache: 'no-store' }), shipped.sha256);
  await keep({ name, data, package: shipped.name, version: shipped.version, at: Date.now() });
  return data;
}

/** Keep a wheel of Pyodide's packages the sandbox fetched from its CDN, when it is the one its lock file names */
export async function keepPythonPackage(name: string, data: Blob): Promise<void> {
  const entry = await lockEntry(name);
  if (!entry) throw new Error(`${name} is not among Pyodide's packages`);
  await keep({ name, data: await checked(name, data, entry.sha256), package: entry.name, version: entry.version, at: Date.now() });
}

/** Keep a package's wheel, while Python is installed (not into one removed meanwhile) */
async function keep(row: PythonFileRecord): Promise<void> {
  const d = db();
  await d.transaction('rw', d.python, async () => {
    if (await core()) await d.python.put(row);
  });
}
