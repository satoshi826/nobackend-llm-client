// @vitest-environment node
// The runner on Node's Pyodide (the package the app ships), with the standard library and the Python packages the app
// ships (their wheels from tmp/python-packages, taken from PyPI the first time): none of Pyodide's CDN is fetched
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadPyodide } from 'pyodide';
import memoryUrl from 'virtual:python-memory';
import { freshPython } from '../src/test-python';
import { PYTHON_PACKAGES_DIR, pythonWheels } from '../scripts/python-packages';
import { withPythonPackages } from '../src/lib/sandbox/python-packages';
import { fieldsOf } from '../src/lib/parse';
import { beginsFromMemory, seedAnew, toPyDict } from './pyodide';
import { importAhead, importedFromPackages, packagesFor, parseLock, runPython } from './python-runner';
import { parsePyRun, type PyRun } from './python-run';
import { PYODIDE_CDN, PYODIDE_VERSION, PYTHON_VERSION } from './shell-protocol';
import type { PyodideAPI } from 'pyodide';
import type * as BpyScript from './bpy';
import { startBpy } from './bpy';
import { isBlendPart } from '../src/lib/bpy/index';
import { driver } from './blender-command';
import { runJob, type PageLink } from './shell-host';
import type { PageNews, ShellEntry } from './shell-protocol';

/** The scripts of bpy as the app hands them over, loaded as modules */
const script = async (js: string): Promise<unknown> => await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
const isBpy = (m: unknown): m is typeof BpyScript => typeof m === 'object' && m !== null && 'startBpy' in m && 'shareCore' in m;
const [bpyPart, blendPart] = [(await import('./bpy.ts?sandbox-part')).default, (await import('./bpy-blend.ts?sandbox-part')).default];
const LOCK_TEXT = readFileSync('node_modules/pyodide/pyodide-lock.json', 'utf8');
const LOCK = parseLock(LOCK_TEXT);
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

/**
 * A run in /user/w with these files there, in a Pyodide started for it: with `shipped`, the Python packages the app
 * ships load (from their wheels on disk) and nothing else does
 */
async function run(main: PyRun['main'], o: { files?: Record<string, string | Uint8Array>; argv?: string[]; stdin?: string; asked?: string[][]; shipped?: boolean; py?: PyodideAPI; web?: boolean; bpy?: Parameters<typeof runPython>[6]; left?: { ms: number; loads(): boolean } } = {}) {
  const lockText = o.shipped ? (await pythonWheels(), withPythonPackages(LOCK_TEXT, `${resolve(PYTHON_PACKAGES_DIR)}/`)) : LOCK_TEXT;
  const lock = parseLock(lockText);
  const py = o.py ?? (await freshPython(o.shipped ? lockText : undefined));
  const files = Object.fromEntries(Object.entries(o.files ?? {}).map(([n, s]) => [`/user/w/${n}`, typeof s === 'string' ? enc(s) : s]));
  const r = await runPython(
    py,
    { main, argv: o.argv ?? ['-c'], cwd: '/user/w', env: { HOME: '/home/pyodide' }, isolated: false, stdin: enc(o.stdin ?? ''), files, dirs: ['/user', '/user/w'], roots: ['/user'], max: 1 << 20, ...(o.left && { left: { ms: o.left.ms, url: 'blob:near' } }) },
    lock,
    async (names) => {
      o.asked?.push(names);
      if (o.shipped && names.every((n) => lock.packages[n]?.file_name?.startsWith('/'))) return void (await py.loadPackage(names, { messageCallback: () => {} }));
      return names.length ? `python3: ${names.join(', ')} cannot be loaded in this test` : undefined;
    },
    undefined,
    o.web,
    o.bpy ?? (async (python) => startBpy(python, {})),
    o.left?.loads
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

  it("interrupts a script shortly before the line's time is up, where it is, and keeps what it did", async () => {
    const r = await run(code('open("a.txt", "w").write("a")\ndef f():\n    while True:\n        try:\n            sum(range(100))\n        except Exception:\n            pass\nprint("on")\nf()'), { left: { ms: 200, loads: () => false } });
    expect(r).toMatchObject({ code: 124, out: 'on\n', edits: [{ op: 'write', path: '/user/w/a.txt' }] });
    expect(r.err).toMatch(/^Traceback \(most recent call last\):\n {2}File "<string>", line 9, in <module>\n {2}File "<string>", line [4-7], in f\nKeyboardInterrupt\npython3: the line's time is nearly up, so the script was interrupted there; what it printed and changed until then is kept\n$/);
    expect(await run(code('print("in time")'), { left: { ms: 60_000, loads: () => false } })).toMatchObject({ code: 0, out: 'in time\n', err: '' });
  });

  it("goes by the page's count of the time, not the worker's clock: a script goes on after its app was suspended", async () => {
    let asked = 0;
    const loop = 'import time\nend = time.monotonic() + 0.7\nwhile time.monotonic() < end: pass\nprint("done")';
    expect(await run(code(loop), { left: { ms: 0, loads: () => !!++asked } })).toMatchObject({ code: 0, out: 'done\n', err: '' });
    expect(asked).toBeGreaterThan(1);
    expect(asked).toBeLessThan(5);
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

  it('asks for pyodide-http, to send urllib\'s requests, when the code uses urllib (or pandas) and the network reaches somewhere', async () => {
    const asked: string[][] = [];
    await run(code('from urllib.request import urlopen'), { asked, web: true });
    await run(code('import pandas'), { asked, web: true });
    await run(code('import urllib.request'), { asked });
    await run(code('import json'), { asked, web: true });
    expect(asked).toEqual([['pyodide-http'], ['pandas', 'pyodide-http'], [], []]);
  });
});

// A PDF of one page that says "Hello PDF", written with the standard library
const PDF = String.raw`
content = b"BT /F1 12 Tf 10 50 Td (Hello PDF) Tj ET"
objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
out, at = b"%PDF-1.4\n", []
for i, o in enumerate(objs):
    at.append(len(out))
    out += b"%d 0 obj\n" % (i + 1) + o + b"\nendobj\n"
xref = len(out)
out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % a for a in at)
out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
open("hello.pdf", "wb").write(out)
`;

describe('the Python packages the app ships', () => {
  it('load when imported: openpyxl writes an .xlsx and reads it back, as it reads one XlsxWriter wrote', async () => {
    const asked: string[][] = [];
    const r = await run(
      code(`import openpyxl, xlsxwriter
wb = openpyxl.Workbook(); wb.active.append(["a", 1]); wb.save("a.xlsx")
book = xlsxwriter.Workbook("b.xlsx"); book.add_worksheet().write_row(0, 0, ["b", 2]); book.close()
print([[c.value for c in openpyxl.load_workbook(f).active[1]] for f in ("a.xlsx", "b.xlsx")])`),
      { shipped: true, asked }
    );
    expect(asked).toEqual([['openpyxl', 'xlsxwriter']]);
    expect(r).toMatchObject({ code: 0, out: "[['a', 1], ['b', 2]]\n", err: '' });
    expect(r.edits.map((e) => e.op === 'write' && e.path)).toEqual(['/user/w/a.xlsx', '/user/w/b.xlsx']);
  });

  it('pypdf reads the text of a PDF, and tabulate lays out a table', async () => {
    const r = await run(code(`${PDF}\nimport pypdf, tabulate\nprint(pypdf.PdfReader("hello.pdf").pages[0].extract_text())\nprint(tabulate.tabulate([["a", 1]], headers=["k", "v"]))`), { shipped: true });
    expect(r).toMatchObject({ code: 0, out: 'Hello PDF\nk      v\n---  ---\na      1\n', err: '' });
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
    for (const n of names) py.loadedPackages[n] = 'test';
  };
  const has = (py: Awaited<ReturnType<typeof loadPyodide>>, name: string): unknown => py.runPython(`__import__('sys').modules.get(${JSON.stringify(name)}) is not None`, { globals: toPyDict(py, {}) });

  it("loads the packages of the names given and imports those modules, only of the lock file's packages", async () => {
    const py = await loadPyodide();
    const asked: string[][] = [];
    await importAhead(py, FAKE, ['csv', 'difflib', 'fractions', 'no such', 'csv.nosuch'], load(py, asked));
    expect(asked).toEqual([['fake']]);
    expect([has(py, 'csv'), has(py, 'difflib'), has(py, 'fractions')]).toEqual([true, true, false]);
    expect(py.runPython('__import__("os").environ["MPLBACKEND"]', { globals: toPyDict(py, {}) })).toBe('Agg');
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
    py.loadedPackages.fake = 'test';
    py.runPython('import difflib, csv', { globals: toPyDict(py, {}) });
    expect(importedFromPackages(py, FAKE)).toEqual(['difflib', 'csv']);
  });
});

describe('the versions the app names', () => {
  it("are those of the Pyodide it ships: the package's, and its lock file's Python", () => {
    const json = (path: string) => fieldsOf(JSON.parse(readFileSync(path, 'utf8')));
    expect(fieldsOf(json('package.json').dependencies).pyodide).toBe(PYODIDE_VERSION);
    expect(json('node_modules/pyodide/package.json').version).toBe(PYODIDE_VERSION);
    expect(fieldsOf(json('node_modules/pyodide/pyodide-lock.json').info).python).toBe(PYTHON_VERSION);
    expect(PYODIDE_CDN).toBe(`https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`);
  });
});

describe('bpy in python3 and blender', () => {
  it('python3 imports bpy, with Blender’s startup scene', async () => {
    const r = await run(code('import bpy\nprint(sorted(o.name for o in bpy.data.objects), bpy.app.version)'));
    expect(r).toMatchObject({ code: 0, out: "['Camera', 'Cube', 'Light'] (5, 3, 0)\n" });
  });

  it('blender opens a file, runs a script on it, saves it, and says when changes are not saved', async () => {
    const make = await run(code(driver([{ kind: 'expr', value: 'import bpy\nbpy.data.objects["Cube"].location.x = 2\nbpy.ops.wm.save_as_mainfile(filepath="/user/w/s.gltf")' }], undefined, ['blender'])));
    expect(make.code).toBe(0);
    const saved = make.edits.find((e) => e.op === 'write' && e.path === '/user/w/s.gltf');
    const bin = make.edits.find((e) => e.op === 'write' && e.path === '/user/w/s.bin');
    expect(saved && bin).toBeTruthy();
    const files = Object.fromEntries([saved, bin].map((e) => [String(e && 'path' in e ? e.path.replace('/user/w/', '') : ''), e && 'data' in e ? dec(e.data) : '']));
    const again = await run(code(driver([{ kind: 'open', value: '/user/w/s.gltf' }, { kind: 'file', value: '/user/w/x.py' }], 7, ['blender'])), { files: { ...files, 'x.py': 'import bpy\nprint(bpy.data.objects["Cube"].location.x)\nbpy.data.objects["Cube"].location.y = 1\n' } });
    expect(again.code).toBe(0);
    expect(again.out).toContain('2.0\n');
    expect(again.err).toBe('blender: the changes are not saved; bpy.ops.wm.save_mainfile() saves them to /user/w/s.gltf\n');
    // An export after the last change has it all; one before it does not, nor does one beside the file that is open
    const change = 'import bpy\nbpy.data.objects["Cube"].location.y = 1\n';
    const exported = (path: string) => `bpy.ops.export_scene.gltf(filepath="${path}")\nprint(len(bpy.context.object.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices))\n`;
    const said = async (value: string, open = false) => (await run(code(driver([...(open ? [{ kind: 'open', value: '/user/w/s.gltf' } as const] : []), { kind: 'expr', value }], 7, ['blender'])), { files })).err;
    expect(await said(change + exported('/user/w/m.glb'))).toBe('');
    expect(await said(change + exported('/user/w/m.glb') + change)).toContain('the changes are not saved');
    expect(await said(change + exported('/user/w/m.glb'), true)).toContain('the changes are not saved');
    const failing = await run(code(driver([{ kind: 'expr', value: 'raise ValueError("no")' }], 7, ['blender'])));
    expect(failing.code).toBe(7);
    expect(failing.err).toContain('ValueError: no');
    const refused = async (then: string) => (await said(`import bpy\nm = bpy.context.object.modifiers.new("D", "VERTEX_WEIGHT_EDIT")\nm.vertex_group = bpy.context.object.vertex_groups.new(name="G").name\nm.falloff_type = "RANDOM"\n${then}`)).match(/Traceback|VertexWeightEditModifier.falloff_type/g);
    expect(await refused('')).toEqual(['VertexWeightEditModifier.falloff_type']);
    expect(await refused('bpy.ops.object.modifier_apply(modifier="D")')).toEqual(['Traceback', 'VertexWeightEditModifier.falloff_type']);
  });

  it('a run that names a .blend file gets what reads and writes them, and only that', async () => {
    const asked: boolean[] = [];
    const own = await script(bpyPart);
    if (!isBpy(own)) throw new Error('not the script of bpy');
    const bpy = async (py: PyodideAPI, blend: boolean) => {
      asked.push(blend);
      own.shareCore();
      const part = blend && (await script(blendPart));
      own.startBpy(py, isBlendPart(part) ? { blend: part } : {});
    };
    const save = 'import bpy\nbpy.data.objects["Cube"].location.x = 2\nbpy.ops.wm.save_as_mainfile(filepath="s.blend")';
    const made = await run(code(driver([{ kind: 'expr', value: save }], 7, ['blender'])), { bpy });
    expect(made).toMatchObject({ code: 0, err: '' });
    const [edit] = made.edits;
    if (edit?.op !== 'write') throw new Error('nothing written');
    expect(edit).toMatchObject({ path: '/user/w/s.blend' });
    expect(edit.data.slice(0, 4)).toEqual(Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd));
    const files = { 's.blend': edit.data };
    const again = await run(code(driver([{ kind: 'open', value: '/user/w/s.blend' }, { kind: 'expr', value: 'import bpy\nprint(bpy.data.objects["Cube"].location.x)\nbpy.ops.wm.save_mainfile(compress=False)' }], 7, ['blender'])), { bpy, files });
    expect(again).toMatchObject({ code: 0, err: '' });
    expect(again.out).toContain("Read blend: '/user/w/s.blend'\n2.0\n");
    const [saved] = again.edits;
    expect(saved?.op === 'write' && dec(saved.data.slice(0, 7))).toBe('BLENDER');
    const hidden = await run(code('import bpy, os\nbpy.ops.wm.open_mainfile(filepath=os.listdir()[0])'), { bpy, files });
    expect(hidden.err).toMatch(/Write the file's name in the script/);
    expect(asked).toEqual([true, true, false]);
  });

  it('runs the same in a Python begun from the memory of one started ahead, which shows no bpy to a script without it', async () => {
    expect(beginsFromMemory()).toBe(true);
    const memory = new Uint8Array(gunzipSync(readFileSync(`.${memoryUrl}`)));
    const settings = { env: { HOME: '/home/pyodide' }, _sysExecutable: '/home/pyodide/this.program' };
    const begun = async () => {
      const py = await loadPyodide({ ...settings, _loadSnapshot: memory });
      seedAnew(py);
      return py;
    };
    const script = `import bpy, bmesh, sys
from mathutils import Vector, bvhtree, geometry, kdtree, noise
me = bpy.data.objects["Cube"].data
bm = bmesh.new()
bm.from_mesh(me)
bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=2)
for v in bm.verts:
    v.co += v.normal * noise.fractal(v.co, 1.0, 2.0, 3)
tree, near = bvhtree.BVHTree.FromBMesh(bm), kdtree.KDTree(len(bm.verts))
for v in bm.verts:
    near.insert(v.co, v.index)
near.balance()
bm.to_mesh(me)
print(tree.ray_cast(Vector((0, 0, 9)), Vector((0, 0, -1))), near.find((1, 2, 3)), noise.noise((0.3, 0.2, 0.1)), noise.random())
print([round(x, 5) for v in me.vertices for x in v.co], sys.path[1:], sys.executable, sorted(n for n in sys.modules if "bpy" in n))
bpy.ops.export_scene.gltf(filepath="/user/w/a.glb")
raise ValueError("no")`;
    const main = code(driver([{ kind: 'file', value: '/user/w/x.py' }], undefined, ['blender']));
    const [one, other] = [await run(main, { files: { 'x.py': script }, py: await loadPyodide(settings) }), await run(main, { files: { 'x.py': script }, py: await begun() })];
    expect(one.edits).toMatchObject([{ op: 'write', path: '/user/w/a.glb' }]);
    const known = (r: typeof one) => ({ ...r, out: r.out.replace(/\['_bpy_core'.*/, ''), stdout: 0 });
    expect(known(other)).toEqual(known(one));

    const plain = 'import random, sys\nprint([n for n in sys.modules if n.startswith(("bpy", "bmesh", "mathutils"))], sys.path)\ntry:\n    __import__("bpy")\nexcept ImportError as e:\n    print(e)';
    expect((await run(code(plain), { py: await begun() })).out).toBe((await run(code(plain), { py: await loadPyodide(settings) })).out);
    const drawn = async () => (await run(code('import random\nprint(random.random())'), { py: await begun() })).out;
    expect(await drawn()).not.toBe(await drawn());
  });

  it('blender loads the packages its scripts import, and those of the modules beside them', async () => {
    const at = (path: string, text?: string): ShellEntry => ({ id: path, path, kind: text === undefined ? 'dir' : 'file', size: text?.length ?? 0, mtime: 0, mode: 0o755, owner: 'user' });
    const files: Record<string, string> = { '/user/w/make/x.py': 'import bpy, helper\n', '/user/w/make/helper.py': 'import numpy as np\n' };
    const ch = new MessageChannel();
    ch.port1.onmessage = (e: MessageEvent<{ n: number; id?: string }>) => {
      ch.port1.postMessage({ n: e.data.n, ...(e.data.id ? { data: enc(files[e.data.id] ?? '') } : { pyodide: { worker: '', mjs: new Blob(), asm: new Blob(), wasm: new Blob(), stdlib: new Blob(), lock: '{}' } }) });
    };
    const asked: string[][] = [];
    let news: (m: PageNews) => void = () => {};
    const page: PageLink = {
      post(m, transfer) {
        if ('hold' in m && m.hold) news({ left: { ms: 60_000, url: 'blob:near' } });
        const port = transfer?.[0];
        if (!('pythonStart' in m) || !(port instanceof MessagePort)) return;
        port.onmessage = async (e: MessageEvent<{ run: unknown }>) => {
          const given = parsePyRun(e.data.run);
          if (!given) throw new Error('not a run');
          const result = await runPython(await freshPython(), given, parseLock(LOCK_TEXT), async (names) => (asked.push(names), 'no packages in this test'));
          port.postMessage({ result });
        };
      },
      onNews(f) {
        news = f;
      }
    };
    const job = { cwd: '/user/w', env: {}, tty: true, tree: [at('/'), at('/user'), at('/user/w'), at('/user/w/make'), ...Object.entries(files).map(([path, text]) => at(path, text))], scratch: [], missing: {}, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 }, code: 'run' as const, languages: ['python' as const], curl: false, sees: false };
    await runJob({ ...job, line: 'blender -b --python make/x.py --python-expr "import pandas"' }, ch.port2, page);
    ch.port1.close();
    expect(asked).toEqual([['numpy', 'pandas']]);
  });

  it('blender says what to do with changes not saved: nothing that puts a half-made scene, or another one, over scene.gltf', async () => {
    const change = 'import bpy\nbpy.data.objects["Cube"].location.y = 1\n';
    const last = async (value: string, files = {}) => (await run(code(driver([{ kind: 'expr', value }], undefined, ['blender'])), { files })).err.trimEnd().split('\n').at(-1);
    const save = 'save_as_mainfile(filepath="scene.gltf")';
    expect(await last(change)).toBe(`blender: the changes are not saved; bpy.ops.wm.${save} saves them`);
    expect(await last(`${change}raise ValueError("no")`)).toBe('blender: the changes are not saved, as the script stopped partway: correct it and run it again');
    const beside = await last(change, { 'scene.gltf': '{}' });
    expect(beside).toMatch(/no file was open: to change scene\.gltf, name it \(blender -b scene\.gltf --python \.\.\.\)/);
    expect(beside).not.toContain(save);
  });
});
