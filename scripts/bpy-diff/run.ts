// Runs a bpy script in this bpy (Pyodide in Node) and in real Blender, each giving the glTF files it wrote
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadPyodide, type PyodideAPI } from 'pyodide';
import type { PyProxy } from 'pyodide/ffi';

const isPyProxy = (v: unknown): v is PyProxy & { set(k: string, v: unknown): void } => typeof v === 'object' && v !== null && 'destroy' in v;
import Manifold from 'manifold-3d';
import { BPY_PATH, installBpy, isManifoldLib, type ManifoldLib } from '../../src/lib/bpy/index';

/** manifold-3d's module, set up */
export async function loadManifold(): Promise<ManifoldLib> {
  const m = await Manifold();
  m.setup();
  if (!isManifoldLib(m)) throw new Error('manifold-3d did not set up');
  return m;
}

export const BLENDER = process.env.BLENDER ?? join(homedir(), 'Applications/Blender-5.3.0.app/Contents/MacOS/Blender');

let py: PyodideAPI | undefined;
let manifold: ManifoldLib | undefined;

export interface Run {
  /** The files the script wrote, by path */
  files: Map<string, Uint8Array>;
  error?: string;
  out: string;
}

/** Runs a script in this bpy: a fresh session and fresh modules each time */
export async function runOurs(script: string): Promise<Run> {
  py ??= await loadPyodide();
  manifold ??= await loadManifold();
  const p = py;
  let out = '';
  p.setStdout({ batched: (s) => (out += `${s}\n`) });
  p.setStderr({ batched: (s) => (out += `${s}\n`) });
  installBpy(p, manifold);
  p.runPython(`
import sys, shutil, os
for m in [m for m in sys.modules if m.split('.')[0] in ('bpy', 'bmesh', 'mathutils', '_bpy_rt', '_bpy_core')]:
    del sys.modules[m]
if '${BPY_PATH}' not in sys.path:
    sys.path.insert(0, '${BPY_PATH}')
def _glb_files():
    out = []
    for top in ('/private', '/tmp', '/home', '/Users'):
        for d, _, fs in os.walk(top):
            out += [os.path.join(d, f) for f in fs if f.endswith(('.glb', '.gltf', '.bin'))]
    return out
for f in _glb_files():
    os.remove(f)
`);
  // Scripts write where they were written to write: under the real paths, kept in Pyodide's memory
  const files = new Map<string, Uint8Array>();
  let error: string | undefined;
  try {
    const g: unknown = p.runPython('dict()');
    if (!isPyProxy(g)) throw new Error('no dict');
    g.set('__name__', '__main__');
    await p.runPythonAsync(script, { globals: g });
    g.destroy();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    error = msg.split('\n').filter((l) => l.trim()).slice(-1)[0] ?? msg;
  }
  const listed: unknown = p.runPython('import json\njson.dumps(_glb_files())');
  const paths: unknown = typeof listed === 'string' ? JSON.parse(listed) : [];
  for (const path of Array.isArray(paths) ? paths : []) {
    const fs: unknown = Reflect.get(p, 'FS');
    const read: unknown = typeof fs === 'object' && fs !== null ? Reflect.get(fs, 'readFile') : undefined;
    const bytes: unknown = typeof read === 'function' ? Reflect.apply(read, fs, [path]) : undefined;
    if (typeof path === 'string' && bytes instanceof Uint8Array) files.set(path, bytes);
  }
  return { files, error, out };
}

/** The .glb/.gltf paths a script names: where both runs are looked for */
export function written(script: string): string[] {
  return [...new Set([...script.matchAll(/["']([^"'\n]+\.(?:glb|gltf))["']/g)].map((m) => m[1] ?? ''))];
}

/** Runs a script in real Blender, headless, with nothing rendered; looks for the files at paths */
export function runBlender(paths: string[], file: string): Run {
  for (const p of paths) rmSync(p, { force: true });
  const r = spawnSync(BLENDER, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', file], { encoding: 'utf8', timeout: 600_000 });
  const files = new Map<string, Uint8Array>();
  for (const p of paths) if (existsSync(p)) files.set(p, readFileSync(p));
  const err = r.status === 0 ? undefined : (r.stderr + r.stdout).split('\n').filter((l) => /^\w+(Error|Exception): /.test(l)).slice(-1)[0] ?? `exit ${r.status}`;
  return { files, error: err, out: r.stdout };
}
