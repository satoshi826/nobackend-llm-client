// What the app keeps in this browser for running code, as Settings → Running code lists it: Python (Pyodide and the
// packages its code imported, in the database: python.ts) and what the app carries (three.js, glTF-Transform, what draws pictures: under
// lib/, kept by the Service Worker once fetched: sw/sw.js). For each, how much is kept of the whole, fetching the rest
// now, and removing it: the next use fetches it again (and Python asks first, as on its first run). Loaded only while
// that list shows: its list of files is long.
import PARTS from 'virtual:carried-parts';
import { PYODIDE_VERSION } from '../../../sandbox/shell-protocol';
import { onTableWrite } from '../db/changes';
import { installedPython, installPython, PYTHON_SIZE, removePython } from './python';

/** How much of a part is kept, of the whole; for Python, also its packages */
export interface Kept {
  bytes: number;
  total: number;
  packages?: { name: string; version: string; bytes: number }[];
}

export interface DevicePart {
  id: string;
  name: string;
  /** None for what is the app's own */
  version?: string;
  kept: () => Promise<Kept>;
  /** Fetch and keep what is not kept yet, telling onBytes of what arrives; none where nothing would be kept */
  download?: (signal: AbortSignal, onBytes: (n: number) => void) => Promise<void>;
  remove: () => Promise<void>;
  /** Calls on when what is kept changes by other means than these (a run installing it), until the function it gives is called */
  changes?: (on: () => void) => () => void;
}

type Files = [path: string, bytes: number][];

const at = (path: string) => `${import.meta.env.BASE_URL}${path}`;
/** How many files are fetched at once */
const AT_ONCE = 6;

/** The paths (from the origin) the browser's caches hold, with each cache: the Service Worker's is the app's */
async function cached(): Promise<Map<string, Cache[]>> {
  const out = new Map<string, Cache[]>();
  if (typeof caches === 'undefined') return out;
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const req of await cache.keys()) {
      const path = new URL(req.url).pathname;
      out.set(path, [...(out.get(path) ?? []), cache]);
    }
  }
  return out;
}

/** How many bytes of these files are kept */
export async function keptBytes(files: Files): Promise<number> {
  const kept = await cached();
  return files.reduce((n, [path, bytes]) => n + (kept.has(at(path)) ? bytes : 0), 0);
}

/**
 * Fetch the files not kept yet, a few at a time, through the Service Worker, which keeps each (sw/sw.js, before it
 * answers); onBytes is told of each file's size once it has arrived
 */
export async function downloadFiles(files: Files, signal: AbortSignal, onBytes: (n: number) => void): Promise<void> {
  const kept = await cached();
  const queue = files.filter(([path]) => !kept.has(at(path)));
  const next = async (): Promise<void> => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      signal.throwIfAborted();
      const [path, bytes] = file;
      const r = await fetch(at(path), { signal });
      if (!r.ok || (r.headers.get('content-type') ?? '').includes('text/html')) throw new Error(`${path}: ${r.status}`);
      await r.arrayBuffer();
      onBytes(bytes);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, next));
}

/** Remove the files kept, from every cache that holds one */
export async function removeFiles(files: Files): Promise<void> {
  const kept = await cached();
  for (const [path] of files) for (const cache of kept.get(at(path)) ?? []) await cache.delete(at(path));
}

/** Every part, Python first; one carried can be fetched ahead only while the Service Worker would keep it */
export function deviceParts(): DevicePart[] {
  const keeps = typeof caches !== 'undefined' && !!navigator.serviceWorker?.controller;
  const python: DevicePart = {
    id: 'python',
    name: 'Python',
    version: `Pyodide ${PYODIDE_VERSION}`,
    kept: async () => {
      const p = await installedPython();
      if (!p) return { bytes: 0, total: PYTHON_SIZE };
      const bytes = p.packages.reduce((n, k) => n + k.bytes, p.bytes);
      return { bytes, total: bytes, packages: p.packages };
    },
    download: (signal, onBytes) => installPython({ signal, onBytes }),
    remove: removePython,
    changes: (on) => onTableWrite((table) => table === 'python' && on())
  };
  const carried = PARTS.map(({ id, name, version, files }): DevicePart => ({
    id,
    name,
    version,
    kept: async () => ({
      bytes: await keptBytes(files),
      total: files.reduce((n, [, b]) => n + b, 0)
    }),
    download: keeps ? (signal, onBytes) => downloadFiles(files, signal, onBytes) : undefined,
    remove: () => removeFiles(files)
  }));
  return [python, ...carried];
}
