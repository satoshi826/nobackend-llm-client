// The Python the user installs: Pyodide's files, checked against the sha256 the app pins and kept in the database, and
// the packages a Python loads, kept as they come
import inter from './bpy-letters.json?raw';
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/schema';
import { fieldsOf } from '../parse';
import { BPY_FILES, PYODIDE_VERSION } from '../../../sandbox/shell-protocol';
import { installedPython, installPython, keepPythonPackage, PYODIDE_CORE, pyodideFiles, PYTHON_SIZE, pythonFile, removePython } from './python';

vi.mock('../../../sandbox/python-worker.ts?sandbox-worker', () => ({ default: 'the worker' }));
vi.mock('../../../sandbox/bpy.ts?sandbox-part', () => ({ default: 'bpy' }));

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const disk = (name: string) => readFileSync(`node_modules/pyodide/${name}`);

/** What the app serves of its files: Pyodide's, as the package has them, but as a test changes them */
let served = (_name: string, bytes: Buffer): Uint8Array => bytes;
beforeEach(async () => {
  served = (_name, bytes) => bytes;
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = String(input);
    const f = PYODIDE_CORE.find((x) => x.url === url);
    if (f) return new Response(new Uint8Array(served(f.name, disk(f.name))));
    // What the app ships for bpy: Manifold's files and the letters of text
    if (url.includes('/bpy-letters.json')) return new Response(inter);
    return url.includes('/manifold-3d/') ? new Response(new Uint8Array(readFileSync(`node_modules/manifold-3d/${url.slice(url.lastIndexOf('/') + 1)}`))) : new Response(null, { status: 404 });
  });
  await db().python.clear();
});

/** A wheel of a package Pyodide's lock file names: the lock kept is made to name it with this sha256 */
async function lockNaming(file: string, bytes: Uint8Array) {
  const lock = { packages: { tiny: { name: 'tiny', version: '1.0', file_name: file, sha256: sha256(bytes) } } };
  await db().python.update('pyodide-lock.json', { data: new Blob([JSON.stringify(lock)]) });
}

describe('Python', () => {
  it('pins the files of the Pyodide the app ships', () => {
    for (const f of PYODIDE_CORE) {
      const b = disk(f.name);
      expect({ name: f.name, bytes: b.length, sha256: sha256(b) }).toEqual({ name: f.name, bytes: f.bytes, sha256: f.sha256 });
    }
    expect(fieldsOf(JSON.parse(disk('package.json').toString())).version).toBe(PYODIDE_VERSION);
  });

  it("is installed from the app's files, which a Python then starts from; removed, python3 is refused again", async () => {
    expect(await installedPython()).toBeUndefined();
    await expect(pyodideFiles()).rejects.toThrow('it is not installed in this browser');
    await installPython();
    expect(await installedPython()).toMatchObject({ bytes: PYTHON_SIZE, packages: [] });
    const files = await pyodideFiles();
    expect(files.worker).toBe('the worker');
    expect(files.wasm.size).toBe(disk('pyodide.asm.wasm').length);
    // With the wheels the app ships among its packages
    expect(files.lock).toContain('"file_name":"pyodide-files:/openpyxl-');
    await removePython();
    expect(await installedPython()).toBeUndefined();
    expect(await db().python.count()).toBe(0);
    await expect(pyodideFiles()).rejects.toThrow('it is not installed in this browser');
  });

  it('refuses a file that is not the one the app pins, and keeps none', async () => {
    served = (name, bytes) => (name === 'pyodide.asm.wasm' ? Buffer.concat([bytes, Buffer.from([0])]) : bytes);
    await expect(installPython()).rejects.toThrow('pyodide.asm.wasm is not the file the app expects (its sha256 differs)');
    expect(await db().python.count()).toBe(0);
  });

  it('gives a Python the files of bpy as it asks for them: its script, Manifold and the letters of text', async () => {
    expect(await (await pythonFile(BPY_FILES.bpy))?.text()).toBe('bpy');
    expect((await pythonFile(BPY_FILES.wasm))?.size).toBe(readFileSync('node_modules/manifold-3d/manifold.wasm').length);
    expect((await pythonFile(BPY_FILES.mjs))?.type).toBe('text/javascript');
    expect(await (await pythonFile(BPY_FILES.letters))?.text()).toBe(inter);
  });

  it("keeps a package's wheel the sandbox fetched when the lock file names it so, lists it, and gives it to the next Python", async () => {
    await installPython();
    const wheel = new TextEncoder().encode('a wheel');
    await lockNaming('tiny-1.0-py3-none-any.whl', wheel);
    // Not kept yet: the sandbox fetches it from Pyodide's CDN
    expect(await pythonFile('tiny-1.0-py3-none-any.whl')).toBeNull();
    await expect(keepPythonPackage('tiny-1.0-py3-none-any.whl', new Blob(['another wheel']))).rejects.toThrow('tiny-1.0-py3-none-any.whl is not the file the app expects');
    await expect(keepPythonPackage('other-1.0-py3-none-any.whl', new Blob([wheel]))).rejects.toThrow("other-1.0-py3-none-any.whl is not among Pyodide's packages");
    expect((await installedPython())?.packages).toEqual([]);
    await keepPythonPackage('tiny-1.0-py3-none-any.whl', new Blob([wheel]));
    expect((await installedPython())?.packages).toEqual([{ name: 'tiny', version: '1.0', bytes: wheel.length }]);
    expect(await (await pythonFile('tiny-1.0-py3-none-any.whl'))?.text()).toBe('a wheel');
    // Removed with Python
    await removePython();
    expect(await pythonFile('tiny-1.0-py3-none-any.whl')).toBeNull();
  });
});
