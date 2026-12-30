// bpy for a Python (src/lib/bpy), with what it runs on, in a script of its own (?sandbox-part, vite.config.ts): a Python
// worker loads it when the code it runs imports bpy (python-worker.ts)
import type { PyodideAPI } from 'pyodide';
import { importBlob } from './import-blob';
import { encodeJpeg } from './jpeg';
import { crc32, deflate, inflate } from './png';
import { unzstd } from './zstd';
import { packZstd } from './zstd-pack';
import { BPY_CORE, BPY_FILES } from './shell-protocol';
import * as core from '../src/lib/bpy/blend/core';
import { BPY_PATH, installBpy, isBlendPart, isManifoldLib, edited, exported, shown, givenParts, type BlendPart, type BpyParts, type Edited, type ManifoldLib, type NotShown, type Shown } from '../src/lib/bpy/index';

/**
 * Manifold from the files the app hands over: its module imported from its Blob, its WebAssembly given as bytes. One
 * that does not load leaves bpy without it: its Boolean modifier then says so
 */
async function loadManifold(mjs: Blob | undefined, wasm: Blob | undefined): Promise<ManifoldLib | undefined> {
  if (!mjs || !wasm) return undefined;
  try {
    const { default: init } = await importBlob(mjs);
    if (typeof init !== 'function') return undefined;
    // oxlint-disable-next-line typescript/no-unsafe-call -- checked to be a function just above
    const m: unknown = await init({ wasmBinary: new Uint8Array(await wasm.arrayBuffer()), locateFile: (name: string) => name });
    // Its classes are there once it is set up
    if (typeof m !== 'object' || m === null || !('setup' in m) || typeof m.setup !== 'function') return undefined;
    // oxlint-disable-next-line typescript/no-unsafe-call -- checked to be a function just above
    m.setup();
    return isManifoldLib(m) ? m : undefined;
  } catch {
    return undefined;
  }
}

/** Gives the part for .blend files, imported next, the classes of the bpy in this script (vite.config.ts leaves them out of it) */
export const shareCore = (): void => {
  Object.assign(globalThis, { [BPY_CORE]: core });
};

/** What reads and writes .blend files: a module of its own. One that does not load leaves bpy without it: it says so */
async function loadBlend(js: Blob | undefined): Promise<BlendPart | undefined> {
  if (!js) return undefined;
  shareCore();
  try {
    const m = await importBlob(js);
    return isBlendPart(m) ? m : undefined;
  } catch {
    return undefined;
  }
}

type Shipped = (name: string) => Promise<Blob | undefined>;
const manifoldFrom = async (file: Shipped) => loadManifold(...(await Promise.all([file(BPY_FILES.mjs), file(BPY_FILES.wasm)])));
const otherParts = async (file: Shipped, blend: boolean) => {
  const [letters, forBlend] = await Promise.all([file(BPY_FILES.letters), blend ? file(BPY_FILES.blend) : undefined]);
  return { font: await letters?.text(), jpeg: encodeJpeg, blend: await loadBlend(forBlend) };
};
/** What bpy uses, from the files the app ships for it; blend: also what reads and writes .blend files */
export async function bpyPartsFrom(file: Shipped, blend: boolean): Promise<BpyParts> {
  const [manifold, others] = await Promise.all([manifoldFrom(file), otherParts(file, blend)]);
  return { manifold, ...others };
}

/** Where bpy's modules are already in it, as one begun from a memory has them (scripts/python-ahead.ts), they are taken from there */
const START = `import sys
sys.path.insert(0, ${JSON.stringify(BPY_PATH)})
_ahead = sys.modules.pop("_bpy_ahead", None)
if _ahead:
    sys.modules.update(_ahead.modules)
    sys.modules["_bpy_rt"].begin()
del _ahead
`;
/** Puts bpy, bmesh and mathutils in a Python: a fresh session, Blender's startup scene */
export function startBpy(py: PyodideAPI, parts: BpyParts): void {
  installBpy(py, parts);
  py.runPython(START);
}

type Beside = (names: string[]) => Promise<Map<string, Uint8Array>>;

const PACKING = { deflate, inflate, crc32, pack: packZstd, unpack: unzstd };
/** What reads and writes .blend files, for a bpy without a Python, and what loads Manifold into it */
async function bareBlend(file: Shipped): Promise<{ part: BlendPart; manifold: () => Promise<void> }> {
  const { blend: part, ...others } = await otherParts(file, true);
  if (!part) throw new Error('what reads .blend files did not load');
  givenParts(others, PACKING);
  return { part, manifold: async () => givenParts({ manifold: await manifoldFrom(file), ...others }, PACKING) };
}

/**
 * A .blend file as the model that shows it, without a Python (blend-view.js). file: gives what the app ships for bpy;
 * beside: those of the pictures and fonts that lie beside the file, by the names it has for them; first: is given the
 * model before the pictures of its materials are drawn
 */
export async function showBlend(blend: Blob, file: Shipped, beside: Beside, first: (glb: Uint8Array) => void): Promise<Shown | NotShown> {
  const old = await gzipped(blend);
  if (old) return old;
  const { part, manifold } = await bareBlend(file);
  return shown(part, new Uint8Array(await blend.arrayBuffer()), beside, first, manifold);
}

/** A .blend file as a .glb for another program (src/lib/bpy/shown.ts exported) */
export async function exportBlend(blend: Blob, file: Shipped, beside: Beside): Promise<Uint8Array | NotShown> {
  const old = await gzipped(blend);
  if (old) return old;
  const { part, manifold } = await bareBlend(file);
  return exported(part, new Uint8Array(await blend.arrayBuffer()), beside, manifold);
}

/** A .blend file with what was changed in its model: that model's GLB before and after */
export async function editBlend(blend: Blob, file: Shipped, beside: Beside, was: Blob, now: Blob): Promise<Edited> {
  const { part } = await bareBlend(file);
  return edited(part, new Uint8Array(await blend.arrayBuffer()), beside, new Uint8Array(await was.arrayBuffer()), new Uint8Array(await now.arrayBuffer()));
}

/** Blender before 3.0 packed its files with gzip: which one, where it says so */
async function gzipped(blend: Blob): Promise<NotShown | undefined> {
  const [a, b] = new Uint8Array(await blend.slice(0, 2).arrayBuffer());
  if (a !== 0x1f || b !== 0x8b) return undefined;
  const reader = blend.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const first = await reader.read().catch(() => undefined);
  void reader.cancel().catch(() => {});
  const version = /^BLENDER[-_][vV](\d)(\d\d)/.exec(new TextDecoder().decode(first?.value?.subarray(0, 12)));
  return version ? { why: 'old', version: `${version[1]}.${Number(version[2])}` } : { why: 'broken', detail: 'it is packed with gzip, and holds no .blend file' };
}
