// @vitest-environment node
// The runner on Node's Pyodide (the package the app ships), with the standard library only: no package is fetched
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadPyodide } from 'pyodide';
import { importAhead, importedFromPackages, packagesFor, runPython, type PyRun } from './python-runner';
import { PYODIDE_CDN, PYODIDE_VERSION, PYTHON_VERSION } from './shell-protocol';

const LOCK = JSON.parse(readFileSync('node_modules/pyodide/pyodide-lock.json', 'utf8'));
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

/** A run in /user/w with these files there, in a Pyodide started for it */
async function run(main: PyRun['main'], o: { files?: Record<string, string>; argv?: string[]; stdin?: string; asked?: string[][] } = {}) {
  const py = await loadPyodide();
  const files = Object.fromEntries(Object.entries(o.files ?? {}).map(([n, s]) => [`/user/w/${n}`, enc(s)]));
  const r = await runPython(
    py,
    { main, argv: o.argv ?? ['-c'], cwd: '/user/w', env: { HOME: '/home/pyodide' }, isolated: false, stdin: enc(o.stdin ?? ''), files, dirs: ['/user', '/user/w'], roots: ['/user'], max: 1 << 20 },
    LOCK,
    async (names) => {
      o.asked?.push(names);
      return names.length ? `python3: ${names.join(', ')} cannot be loaded in this test` : undefined;
    }
  );
  return { ...r, out: dec(r.stdout), err: dec(r.stderr) };
}
const code = (c: string): PyRun['main'] => ({ kind: 'code', code: c, filename: '<string>' });

describe('runPython', () => {
  it('runs code with its argv and stdin, and gives what it printed', async () => {
    const r = await run(code('import sys\nprint(sys.argv[1:], sys.stdin.read().split())'), { argv: ['-c', 'a', 'b'], stdin: '1 2\n3\n' });
    expect(r).toMatchObject({ code: 0, out: "['a', 'b'] ['1', '2', '3']\n", err: '', edits: [] });
  });

  it('exits as CPython does: SystemExit codes, and a traceback without the runner in it', async () => {
    expect((await run(code('import sys; sys.exit(3)'))).code).toBe(3);
    expect((await run(code('import sys; sys.exit(256 + 4)'))).code).toBe(4);
    expect(await run(code('raise SystemExit("bad input")'))).toMatchObject({ code: 1, err: 'bad input\n' });
    expect((await run(code('raise SystemExit'))).code).toBe(0);
    const r = await run(code('def f():\n    return 1 / 0\nf()'));
    expect(r.code).toBe(1);
    expect(r.err).toBe('Traceback (most recent call last):\n  File "<string>", line 3, in <module>\n  File "<string>", line 2, in f\nZeroDivisionError: division by zero\n');
  });

  it('runs a file as __main__, its folder on sys.path, and gives back what it changed', async () => {
    const r = await run(
      { kind: 'file', path: '/user/w/main.py' },
      {
        argv: ['/user/w/main.py', 'x'],
        files: {
          'main.py': 'import os, helper\nprint(__name__, helper.N)\nos.makedirs("out", exist_ok=True)\nopen("out/r.txt", "w").write("r")\nos.rename("data.csv", "out/data.csv")\nos.remove("gone.txt")\nopen("keep.txt", "a").write("+")\n',
          'helper.py': 'N = 2\n',
          'data.csv': 'a,b\n',
          'gone.txt': 'g',
          'keep.txt': 'k'
        }
      }
    );
    expect(r).toMatchObject({ code: 0, out: '__main__ 2\n', err: '' });
    expect(r.edits).toEqual([
      { op: 'mkdir', path: '/user/w/out' },
      { op: 'rename', from: '/user/w/data.csv', to: '/user/w/out/data.csv' },
      { op: 'write', path: '/user/w/out/r.txt', data: enc('r') },
      { op: 'write', path: '/user/w/keep.txt', data: enc('k+') },
      { op: 'remove', path: '/user/w/gone.txt' }
    ]);
  });

  it('runs a module of the standard library with -m', async () => {
    const r = await run({ kind: 'module', module: 'json.tool' }, { argv: ['-m', '--compact'], stdin: '{ "a": [1, 2] }' });
    expect(r).toMatchObject({ code: 0, out: '{"a":[1,2]}\n' });
    expect(await run({ kind: 'module', module: 'nosuch' }, { argv: ['-m'] })).toMatchObject({ code: 1, err: 'python3: No module named nosuch\n' });
  });

  it('asks for the packages the code and its local modules import, and fails with the answer when they cannot load', async () => {
    const asked: string[][] = [];
    const r = await run(code('import helper, json'), { files: { 'helper.py': 'import numpy.linalg\nfrom pandas import DataFrame\n' }, asked });
    expect(asked).toEqual([['numpy', 'pandas']]);
    expect(r).toMatchObject({ code: 1, out: '', err: 'python3: numpy, pandas cannot be loaded in this test\n', edits: [] });
  });
});

describe('packagesFor', () => {
  it("names Pyodide's packages by what they are imported as, and none for the standard library", () => {
    expect(packagesFor(LOCK, ['PIL', 'json', 'matplotlib', 'sklearn'])).toEqual(['Pillow', 'matplotlib', 'scikit-learn']);
  });
});

describe('importing ahead', () => {
  // A lock file whose one package gives modules of the standard library, "loaded" by setting it as Pyodide does
  const FAKE = { packages: { fake: { name: 'fake', imports: ['csv', 'difflib'] } } };
  const load = (py: Awaited<ReturnType<typeof loadPyodide>>, asked: string[][]) => async (names: string[]) => {
    asked.push(names);
    for (const n of names) (py.loadedPackages as Record<string, string>)[n] = 'test';
  };
  const has = (py: Awaited<ReturnType<typeof loadPyodide>>, name: string) => py.runPython(`__import__('sys').modules.get(${JSON.stringify(name)}) is not None`, { globals: py.toPy({}) });

  it("loads the packages of the names given and imports those modules, only of the lock file's packages", async () => {
    const py = await loadPyodide();
    const asked: string[][] = [];
    await importAhead(py, FAKE, ['csv', 'difflib', 'fractions', 'no such', 'csv.nosuch'], load(py, asked));
    expect(asked).toEqual([['fake']]);
    expect([has(py, 'csv'), has(py, 'difflib'), has(py, 'fractions')]).toEqual([true, true, false]);
    expect(py.runPython('__import__("os").environ["MPLBACKEND"]', { globals: py.toPy({}) })).toBe('Agg');
  });

  it('asks for nothing when no name is of a package', async () => {
    const py = await loadPyodide();
    const asked: string[][] = [];
    await importAhead(py, FAKE, ['fractions', 'os.path'], load(py, asked));
    expect(asked).toEqual([]);
  });

  it("names the modules a run imported from the loaded packages, in the order it imported them", async () => {
    const py = await loadPyodide();
    expect(importedFromPackages(py, FAKE)).toEqual([]);
    (py.loadedPackages as Record<string, string>).fake = 'test';
    py.runPython('import difflib, csv', { globals: py.toPy({}) });
    expect(importedFromPackages(py, FAKE)).toEqual(['difflib', 'csv']);
  });
});

describe('the versions the app names', () => {
  it("are those of the Pyodide it ships: the package's, and its lock file's Python", () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(pkg.dependencies.pyodide).toBe(PYODIDE_VERSION);
    expect(JSON.parse(readFileSync('node_modules/pyodide/package.json', 'utf8')).version).toBe(PYODIDE_VERSION);
    expect(LOCK.info.python).toBe(PYTHON_VERSION);
    expect(PYODIDE_CDN).toBe(`https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`);
  });
});
