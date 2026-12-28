// Runs a bpy script in this bpy (Pyodide in Node) and in real Blender, each giving the glTF files it wrote
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { loadPyodide, type PyodideAPI } from 'pyodide';
import type { PyProxy } from 'pyodide/ffi';

const isPyProxy = (v: unknown): v is PyProxy & { set(k: string, v: unknown): void } => typeof v === 'object' && v !== null && 'destroy' in v;
import Manifold from 'manifold-3d';
import { encodeJpeg } from '../../sandbox/jpeg';
import { fieldsOf } from '../../src/lib/parse';
import { openBlend, saveBlend } from '../../src/lib/bpy/blend/index';
import type { Blend } from '../../src/lib/bpy/scene';
import inter from '../../src/lib/sandbox/bpy-letters.json?raw';
import { faults } from './blend-check';
import { BPY_PATH, installBpy, isManifoldLib, type BpyParts, type ManifoldLib } from '../../src/lib/bpy/index';

/** manifold-3d's module, set up */
export async function loadManifold(): Promise<ManifoldLib> {
  const m = await Manifold();
  m.setup();
  if (!isManifoldLib(m)) throw new Error('manifold-3d did not set up');
  return m;
}

/** Saves a .blend file, and fails where there is a fault in it that was not in the file it came from: Blender may crash on one */
const saveChecked: typeof saveBlend = (blend, o) => {
  const saved = saveBlend(blend, o);
  const raw = o.compress ? new Uint8Array(zstdDecompressSync(saved.bytes)) : saved.bytes;
  const had = o.origin ? faults(o.origin.bytes, o.origin.bytes, new Set()) : [];
  const wrong = faults(raw, o.origin?.bytes ?? raw, new Set()).filter((f) => !had.includes(f));
  if (wrong.length) throw new Error(`Faults in the .blend file: ${wrong.join('; ')}`);
  return saved;
};

/** What the app gives bpy (src/lib/sandbox/python.ts) */
export async function loadParts(): Promise<BpyParts> {
  return { manifold: await loadManifold(), font: inter, jpeg: encodeJpeg, blend: { openBlend, saveBlend: saveChecked } };
}

export const BLENDER = process.env.BLENDER ?? join(homedir(), 'Applications/Blender-5.3.0.app/Contents/MacOS/Blender');

const DIR = process.env.BPY_DIFF_DIR ?? join(import.meta.dirname, 'cases');
const ONLY = process.env.BPY_DIFF_ONLY ?? '';
/** The scripts of BPY_DIFF_DIR by their names (`01.py`), and whether BPY_DIFF_ONLY, a part of a name, asks for each */
export function scripts(dir = DIR, prefix = ''): { name: string; file: string; asked: boolean }[] {
  const files = readdirSync(dir, { withFileTypes: true, recursive: true }).filter((f) => f.isFile() && /^\d+\.py$/.test(f.name));
  return files.map((f) => join(f.parentPath, f.name)).sort().map((file) => {
    const name = prefix + relative(dir, file);
    return { name, file, asked: name.includes(ONLY) };
  });
}

const INTER = resolve('scripts/bpy-diff/inter.otf');
let py: PyodideAPI | undefined;
let parts: BpyParts | undefined;

export interface Run {
  /** The files the script wrote, by path */
  files: Map<string, Uint8Array>;
  error?: string;
  out: string;
}
/** What a script left in this bpy, besides */
export interface OurRun extends Run {
  blend: Blend;
}

/** Runs a script in this bpy: a fresh session and fresh modules each time */
export async function runOurs(script: string): Promise<OurRun> {
  // numpy, for the scripts that import it: kept here once downloaded
  py ??= await loadPyodide({ packageCacheDir: resolve('tmp/pyodide-packages') });
  parts ??= await loadParts();
  const p = py;
  let out = '';
  p.setStdout({ batched: (s) => (out += `${s}\n`) });
  p.setStderr({ batched: (s) => (out += `${s}\n`) });
  const session = installBpy(p, parts);
  p.runPython(`
import sys, shutil, os
for m in [m for m in sys.modules if m.split('.')[0] in ('bpy', 'bmesh', 'mathutils', 'bpy_extras', '_bpy_rt', '_bpy_elements', '_bpy_idprop', '_bpy_pack', '_bpy_core')]:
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
  // The machine's own fonts have the paths they have there, where it has them
  const fonts = [...script.matchAll(/"(\/System\/Library\/Fonts\/[^"\n]+)"/g)].map(([, path = '']): [string, string] => [path, path]).filter(([path]) => existsSync(path));
  if (script.includes('FONT_FILE')) fonts.push(['/fonts/inter.otf', INTER]);
  p.runPython("os.environ['FONT_FILE'] = '/fonts/inter.otf'");
  for (const [to, from] of fonts) p.runPython(`import base64
os.makedirs(os.path.dirname(${JSON.stringify(to)}), exist_ok=True)
open(${JSON.stringify(to)}, 'wb').write(base64.b64decode('${readFileSync(from, 'base64')}'))`);
  if (/^\s*(import|from) numpy/m.test(script)) await p.loadPackage('numpy', { messageCallback: () => undefined });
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
  return { files, error, out, blend: session.blend };
}

/** The .glb/.gltf paths a script names: where both runs are looked for */
export function written(script: string): string[] {
  return [...new Set([...script.matchAll(/["']([^"'\n]+\.(?:glb|gltf))["']/g)].map((m) => m[1] ?? ''))];
}

/** What a survey's script may do in Blender: no network, and files written only to the temporary folders */
const SANDBOX = '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/dev"))';

/** Runs a Python file in real Blender, headless, with nothing rendered. FONT_FILE names a font that a script can load, as in runOurs */
export function startBlender(file: string, args: string[] = [], env: Record<string, string> = {}) {
  const all = ['-b', '--factory-startup', '--python-exit-code', '1', '--python', file, ...(args.length ? ['--', ...args] : [])];
  const [cmd, given] = process.platform === 'darwin' ? ['/usr/bin/sandbox-exec', ['-p', SANDBOX, BLENDER, ...all]] : [BLENDER, all];
  return spawnSync(cmd, given, { encoding: 'utf8', timeout: 600_000, maxBuffer: 2 ** 28, env: { ...process.env, FONT_FILE: INTER, ...env } });
}

/** A folder for the files of one run in Blender */
export const ownFolder = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'bpy-diff-')));
/** A script with a folder in place of /tmp, where the cases write: two runs at once do not write over each other's files */
export const writingTo = (folder: string, script: string): string => script.replaceAll(/(?<!\w)\/tmp\//g, `${folder}/`);

const CACHE = 'tmp/bpy-diff/blender';

/**
 * Runs a script in real Blender; looks for the files at paths. Blender's side does not change between runs, so what it
 * gave is kept (BPY_DIFF_FRESH=1 runs it again). INTER names the font whose letters this bpy has, for the scripts with
 * text to load
 */
export function runBlender(paths: string[], file: string): Run {
  const script = readFileSync(file, 'utf8');
  const key = createHash('sha256').update(JSON.stringify([BLENDER, paths, script, ...(/INTER|FONT_FILE/.test(script) ? [readFileSync(INTER, 'base64')] : [])])).digest('hex').slice(0, 24);
  const kept = join(CACHE, `${key}.json`);
  if (!process.env.BPY_DIFF_FRESH && existsSync(kept)) {
    const run: unknown = JSON.parse(readFileSync(kept, 'utf8'));
    const { files, error, out } = fieldsOf(run);
    return { files: new Map(Object.entries(fieldsOf(files)).map(([p, b]) => [p, new Uint8Array(Buffer.from(String(b), 'base64'))])), error: typeof error === 'string' ? error : undefined, out: String(out) };
  }
  const folder = ownFolder();
  const own = join(folder, basename(file));
  writeFileSync(own, writingTo(folder, script));
  const places = paths.map((p): [string, string] => [p, writingTo(folder, p)]);
  for (const [, there] of places) rmSync(there, { force: true });
  const r = startBlender(own, [], { INTER });
  const files = new Map<string, Uint8Array>();
  for (const [p, there] of places) if (existsSync(there)) files.set(p, readFileSync(there));
  rmSync(folder, { recursive: true });
  const err = r.status === 0 ? undefined : (r.stderr + r.stdout).replaceAll(folder, '/tmp').split('\n').filter((l) => /^\w+(Error|Exception): /.test(l)).slice(-1)[0] ?? `exit ${r.status}`;
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(kept, JSON.stringify({ files: Object.fromEntries([...files].map(([p, b]) => [p, Buffer.from(b).toString('base64')])), error: err, out: r.stdout }));
  return { files, error: err, out: r.stdout };
}
