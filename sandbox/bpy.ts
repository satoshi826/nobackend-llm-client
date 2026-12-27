// bpy for a Python (src/lib/bpy), with what it runs on, in a script of its own (?sandbox-part, vite.config.ts): a Python
// worker loads it when the code it runs imports bpy (python-worker.ts)
import type { PyodideAPI } from 'pyodide';
import { importBlob } from './import-blob';
import { encodeJpeg } from './jpeg';
import { BPY_CORE, BPY_FILES } from './shell-protocol';
import * as core from '../src/lib/bpy/blend/core';
import { BPY_PATH, installBpy, isBlendPart, isManifoldLib, type BlendPart, type BpyParts, type ManifoldLib } from '../src/lib/bpy/index';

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

/** What bpy uses, from the files the app ships for it; blend: also what reads and writes .blend files */
export async function bpyPartsFrom(file: (name: string) => Promise<Blob | undefined>, blend: boolean): Promise<BpyParts> {
  const [mjs, wasm, letters, forBlend] = await Promise.all([file(BPY_FILES.mjs), file(BPY_FILES.wasm), file(BPY_FILES.letters), blend ? file(BPY_FILES.blend) : undefined]);
  return { manifold: await loadManifold(mjs, wasm), font: await letters?.text(), jpeg: encodeJpeg, blend: await loadBlend(forBlend) };
}

/** Puts bpy, bmesh and mathutils in a Python: a fresh session, Blender's startup scene */
export function startBpy(py: PyodideAPI, parts: BpyParts): void {
  installBpy(py, parts);
  py.runPython(`import sys\nsys.path.insert(0, ${JSON.stringify(BPY_PATH)})`);
}
