// One python3 command in a Pyodide that has just started: the files the shell gave written at their paths, the
// packages the code imports loaded (through `packages`, which decides whether they can be), the code run as CPython
// runs a script (sys.argv, __main__, exit codes, a traceback without this runner's frame), and what it changed in those
// files given back as edits (run-diff.ts). Shared by the sandbox's Python worker and the tests, which run it on
// Node's Pyodide.
import type { PyodideAPI } from 'pyodide';
import { parseRunEdit, runDiff, type RunEdit } from './run-diff';
import { findImports, fsOf, globalFunction, runForStrings, toPyDict, type PyFs } from './pyodide';
import { isRecord, isStringMap, isStrings } from '../src/lib/parse';
import { PY_ENV, PYODIDE_FILES } from './shell-protocol';
import { BPY_PATH, installBpy, isManifoldLib, type BpyParts, type ManifoldLib } from '../src/lib/bpy/index';
import type { ManifoldFiles, PyodideFiles } from './shell-protocol';

const BPY_MODULES = new Set(['bpy', 'bmesh', 'mathutils', 'bpy_extras']);

/** What a python3 command runs, with what */
export interface PyRun {
  /** Code (given with -c, or the script stdin held), a file by its absolute path, or a module (-m) */
  main: { kind: 'code'; code: string; filename: '<string>' | '<stdin>' } | { kind: 'file'; path: string } | { kind: 'module'; module: string };
  /** sys.argv */
  argv: string[];
  /** Where it starts (absolute) */
  cwd: string;
  env: Record<string, string>;
  /** -I: the script's folder (or the working folder) is not put on sys.path */
  isolated: boolean;
  /** Its standard input, whole */
  stdin: Uint8Array;
  /** The files it is given, by absolute path, and every folder they are in (and others the shell has) */
  files: Record<string, Uint8Array>;
  dirs: string[];
  /** The top folders whose changes are given back ('/user', '/tmp' …) */
  roots: string[];
  /** Bytes of stdout and of stderr kept, each (the rest is dropped) */
  max: number;
}

export interface PyResult {
  code: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
  /** What it changed in the files it was given (and made beside them) */
  edits: RunEdit[];
}

function parseMain(v: unknown): PyRun['main'] | undefined {
  if (!isRecord(v)) return undefined;
  const { kind, code, filename, path, module } = v;
  if (kind === 'code') return typeof code === 'string' && (filename === '<string>' || filename === '<stdin>') ? { kind, code, filename } : undefined;
  if (kind === 'file') return typeof path === 'string' ? { kind, path } : undefined;
  return kind === 'module' && typeof module === 'string' ? { kind, module } : undefined;
}

/** A run as the Python worker takes it from the shell's python3, or undefined when it is not exactly one */
export function parsePyRun(v: unknown): PyRun | undefined {
  if (!isRecord(v)) return undefined;
  const main = parseMain(v.main);
  const { argv, cwd, env, isolated, stdin, files, dirs, roots, max } = v;
  if (!main || !isStrings(argv) || typeof cwd !== 'string' || !isStringMap(env) || typeof isolated !== 'boolean' || !(stdin instanceof Uint8Array)) return undefined;
  if (!isRecord(files) || !isStrings(dirs) || !isStrings(roots) || typeof max !== 'number') return undefined;
  const given: Record<string, Uint8Array> = {};
  for (const [path, d] of Object.entries(files)) {
    if (!(d instanceof Uint8Array)) return undefined;
    given[path] = d;
  }
  return { main, argv, cwd, env, isolated, stdin, files: given, dirs, roots, max };
}

/** A result as the shell's python3 takes it from the Python worker, or undefined when it is not exactly one */
export function parsePyResult(v: unknown): PyResult | undefined {
  if (!isRecord(v)) return undefined;
  const { code, stdout, stderr } = v;
  if (typeof code !== 'number' || !(stdout instanceof Uint8Array) || !(stderr instanceof Uint8Array) || !Array.isArray(v.edits)) return undefined;
  const edits: RunEdit[] = [];
  for (const e of v.edits) {
    const edit = parseRunEdit(e);
    if (!edit) return undefined;
    edits.push(edit);
  }
  return { code, stdout, stderr, edits };
}

/**
 * Loads the packages a run's code imports, or says why it cannot (as the line for stderr): Pyodide's package names,
 * none when the code needs none
 */
export type LoadPackages = (names: string[]) => Promise<string | undefined>;

/** Runs a script as CPython does, in a fresh __main__; its exit code (SystemExit's, or 1 for an error, traced) */
const RUNNER = String.raw`
def _nbl_run(spec_json):
    import builtins, importlib.util, json, os, runpy, sys, traceback, types, warnings
    spec = json.loads(spec_json)
    os.environ.clear()
    os.environ.update(spec['env'])
    sys.dont_write_bytecode = True
    sys.argv = spec['argv']
    if not spec['isolated']:
        sys.path.insert(0, spec['path0'])
    # Pyodide's matplotlib warns of its own drawing on every savefig; the code that runs is not the cause
    warnings.filterwarnings('ignore', message=r'The [xy] parameter as float was deprecated in Matplotlib')
    main = types.ModuleType('__main__')
    main.__builtins__ = builtins
    sys.modules['__main__'] = main
    try:
        if spec['kind'] == 'module':
            if importlib.util.find_spec(spec['module']) is None:
                print('python3: No module named ' + spec['module'], file=sys.stderr)
                return 1
            runpy.run_module(spec['module'], run_name='__main__', alter_sys=True)
        else:
            if spec['kind'] == 'file':
                main.__file__ = spec['filename']
                with open(spec['filename'], 'rb') as f:
                    source = f.read()
            else:
                source = spec['code']
            exec(compile(source, spec['filename'], 'exec', dont_inherit=True), main.__dict__)
        return 0
    except SystemExit as e:
        if e.code is None:
            return 0
        if isinstance(e.code, int):
            return e.code & 255
        try:
            print(e.code, file=sys.stderr)
        except BaseException:
            pass
        return 1
    except BaseException as e:
        traceback.print_exception(type(e), e, e.__traceback__.tb_next if e.__traceback__ else None)
        return 1
    finally:
        for stream in (sys.stdout, sys.stderr):
            try:
                stream.flush()
            except BaseException:
                pass
`;

/** Bytes written to a stream, up to max (the rest dropped); each write is also told to `out` (a copy) */
function capture(max: number, out?: (b: Uint8Array) => void) {
  const chunks: Uint8Array[] = [];
  let kept = 0;
  return {
    write(b: Uint8Array) {
      // A view into the wasm memory: copied
      out?.(b.slice());
      if (kept < max) {
        const part = b.slice(0, max - kept);
        chunks.push(part);
        kept += part.length;
      }
      return b.length;
    },
    bytes() {
      const out = new Uint8Array(kept);
      let at = 0;
      for (const c of chunks) out.set(c, (at += c.length) - c.length);
      return out;
    }
  };
}

const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
/** A module's top-level package: the name up to its first dot */
function topOf(module: string): string {
  const dot = module.indexOf('.');
  return dot < 0 ? module : module.slice(0, dot);
}
const dec = new TextDecoder();

/**
 * The Python source a run starts with and the modules of its folder it imports (and theirs), as Pyodide's
 * find_imports reads them: the top-level names they import
 */
function importsOf(py: PyodideAPI, run: PyRun): string[] {
  const imports = findImports(py);
  const home = run.main.kind === 'file' ? parentOf(run.main.path) : run.cwd;
  const local = (name: string) => [`${home}/${name}.py`, `${home}/${name}/__init__.py`].find((p) => p in run.files);
  const mainPath = run.main.kind === 'file' ? run.main.path : run.main.kind === 'module' ? local(topOf(run.main.module)) : undefined;
  const sources = [run.main.kind === 'code' ? run.main.code : mainPath && run.files[mainPath] ? dec.decode(run.files[mainPath]) : ''];
  const names = new Set<string>(run.main.kind === 'module' ? [topOf(run.main.module)] : []);
  const seen = new Set<string>(mainPath ? [mainPath] : []);
  for (let source = sources.pop(); source !== undefined; source = sources.pop()) {
    let found: string[] = [];
    try {
      const list = imports(source);
      found = list.toJs();
      list.destroy();
    } catch {
      // Code that does not parse imports nothing it can be asked for: running it says what is wrong
    }
    for (const full of found) {
      const name = topOf(full);
      names.add(name);
      const path = local(name);
      if (path && !seen.has(path)) {
        seen.add(path);
        sources.push(dec.decode(run.files[path]));
      }
    }
  }
  return [...names].filter((n) => !local(n));
}

/** Pyodide's lock file, as far as the runner reads it: each package by its normalized name */
export interface Lock {
  packages: Record<string, { name: string; imports?: string[]; depends?: string[]; file_name?: string }>;
}

/** Pyodide's lock file (its text, which the app ships) as the runner reads it; a package not in that shape is left out */
export function parseLock(text: string): Lock {
  const v: unknown = JSON.parse(text);
  const packages: Lock['packages'] = {};
  if (isRecord(v) && isRecord(v.packages))
    for (const [key, p] of Object.entries(v.packages)) {
      if (!isRecord(p) || typeof p.name !== 'string') continue;
      const { name, imports, depends, file_name } = p;
      packages[key] = { name, ...(isStrings(imports) && { imports }), ...(isStrings(depends) && { depends }), ...(typeof file_name === 'string' && { file_name }) };
    }
  return { packages };
}

/** Pyodide's packages these imports need (by its package names), from its lock file */
export function packagesFor(lock: Lock, imports: string[]): string[] {
  const byImport = new Map<string, string>();
  for (const p of Object.values(lock.packages)) for (const i of p.imports ?? []) byImport.set(i, p.name);
  return [...new Set(imports.flatMap((i) => byImport.get(i) ?? []))].sort();
}

/**
 * Of these packages and all they depend on, those whose wheel comes from Pyodide's CDN: all but the ones the app ships,
 * whose lock file entries name them among the files it hands over (PYODIDE_FILES)
 */
export function fromCdn(lock: Lock, names: string[]): string[] {
  const seen = new Set<string>();
  const visit = (name: string) => {
    const key = name.toLowerCase().replace(/[-_.]+/g, '-');
    if (seen.has(key)) return;
    seen.add(key);
    for (const d of lock.packages[key]?.depends ?? []) visit(d);
  };
  names.forEach(visit);
  return [...seen].flatMap((k) => (lock.packages[k]?.file_name?.startsWith(PYODIDE_FILES) ? [] : [lock.packages[k]?.name ?? k])).sort();
}

/** A module's dotted name, and how many are imported ahead at most */
const MODULE_NAME = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/;
const AHEAD_MAX = 5000;

/** The top-level names Pyodide's packages loaded in this Python give */
function loadedImports(py: PyodideAPI, lock: Lock): Set<string> {
  return new Set(Object.values(lock.packages).flatMap((p) => (p.name in py.loadedPackages ? (p.imports ?? []) : [])));
}

/** The modules this Python imported from Pyodide's packages, in the order it imported them */
export function importedFromPackages(py: PyodideAPI, lock: Lock): string[] {
  const tops = loadedImports(py, lock);
  if (!tops.size) return [];
  const g = toPyDict(py, {});
  const list = runForStrings(py, 'list(__import__("sys").modules)', g);
  const names = list.toJs();
  list.destroy();
  g.destroy();
  return names.filter((n) => MODULE_NAME.test(n) && tops.has(topOf(n))).slice(0, AHEAD_MAX);
}

/** Imports each module not imported yet, with what a run's environment says to its packages; one that fails is skipped */
const IMPORT_AHEAD = String.raw`
import importlib, os, sys
os.environ.update(env)
sys.dont_write_bytecode = True
for name in names:
    if name not in sys.modules:
        try:
            importlib.import_module(name)
        except BaseException:
            pass
`;

/**
 * Loads and imports, in a Python that has run nothing, the modules a Python before it imported from Pyodide's packages
 * (names it was told, so only those of the packages in the lock file): the next command finds them imported. Throws
 * what `load` throws
 */
export async function importAhead(py: PyodideAPI, lock: Lock, names: string[], load: (packages: string[]) => Promise<void>): Promise<void> {
  const wanted = names.filter((n) => MODULE_NAME.test(n)).slice(0, AHEAD_MAX);
  const packages = packagesFor(lock, [...new Set(wanted.map((n) => topOf(n)))]);
  if (!packages.length) return;
  await load(packages);
  const tops = loadedImports(py, lock);
  const g = toPyDict(py, { names: wanted.filter((n) => tops.has(topOf(n))), env: PY_ENV });
  try {
    py.runPython(IMPORT_AHEAD, { globals: g });
  } finally {
    g.destroy();
  }
}

/**
 * The modules whose code sends requests with urllib.request (pandas reads an address with it), which has no way out of
 * Pyodide (no sockets) until pyodide-http's patch sends them as synchronous XMLHttpRequests, as requests sends its own
 */
const URLLIB_USERS = new Set(['urllib', 'pandas']);

/**
 * Run a python3 command in a Pyodide started for it alone; out is told each write to stdout or stderr as Python makes
 * it (line by line: Pyodide's streams are line-buffered). web: the network reaches somewhere, so urllib is patched to
 * reach it when the code uses it
 */
/**
 * Manifold from the files the app hands over: its module imported from its Blob, its WebAssembly given as bytes. One
 * that does not load leaves bpy without it: its Boolean modifier then says so
 */
export async function loadManifold({ mjs, wasm }: ManifoldFiles): Promise<ManifoldLib | undefined> {
  const url = URL.createObjectURL(mjs);
  try {
    // oxlint-disable-next-line typescript/no-unsafe-assignment, typescript/no-unsafe-member-access -- a module imported by address is any
    const init: (o: object) => Promise<unknown> = (await import(/* @vite-ignore */ url)).default;
    const m: unknown = await init({ wasmBinary: new Uint8Array(await wasm.arrayBuffer()), locateFile: (name: string) => name });
    // Its classes are there once it is set up
    if (typeof m !== 'object' || m === null || !('setup' in m) || typeof m.setup !== 'function') return undefined;
    // oxlint-disable-next-line typescript/no-unsafe-call -- checked to be a function just above
    m.setup();
    return isManifoldLib(m) ? m : undefined;
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** What bpy uses, from these files, loaded on the first call and kept for the next */
export function bpyPartsOnce({ manifold, font }: Pick<PyodideFiles, 'manifold' | 'font'>): () => Promise<BpyParts> {
  let parts: Promise<BpyParts> | undefined;
  return () => (parts ??= Promise.all([loadManifold(manifold), font.text()]).then(([m, f]) => ({ manifold: m, font: f })));
}

/** bpyParts: what bpy uses, asked for only when the code imports bpy */
export async function runPython(py: PyodideAPI, run: PyRun, lock: Lock, packages: LoadPackages, out?: (stream: 'stdout' | 'stderr', b: Uint8Array) => void, web = false, bpyParts?: () => Promise<BpyParts>): Promise<PyResult> {
  const FS = fsOf(py);
  for (const d of [...run.dirs].sort()) FS.mkdirTree(d);
  for (const [path, data] of Object.entries(run.files)) {
    FS.mkdirTree(parentOf(path));
    FS.writeFile(path, data);
  }
  FS.mkdirTree(run.cwd);
  FS.chdir(run.cwd);
  const stdout = capture(run.max, out && ((b) => out('stdout', b)));
  const stderr = capture(run.max, out && ((b) => out('stderr', b)));
  py.setStdout({ write: (b: Uint8Array) => stdout.write(b), isatty: false });
  py.setStderr({ write: (b: Uint8Array) => stderr.write(b), isatty: false });
  let at = 0;
  py.setStdin({
    read(buf: Uint8Array) {
      const n = Math.min(buf.length, run.stdin.length - at);
      buf.set(run.stdin.subarray(at, at + n));
      at += n;
      return n;
    },
    isatty: false
  });
  const imports = importsOf(py, run);
  const patch = web && imports.some((i) => URLLIB_USERS.has(i));
  const fail = await packages([...packagesFor(lock, imports), ...(patch ? ['pyodide-http'] : [])].filter((n) => !(n in py.loadedPackages)));
  if (fail !== undefined) return { code: 1, stdout: new Uint8Array(), stderr: new TextEncoder().encode(`${fail}\n`), edits: [] };
  if (patch) py.runPython('import pyodide_http\npyodide_http.patch_urllib()');
  // bpy, bmesh and mathutils (src/lib/bpy) when the code imports them: a fresh session, Blender's startup scene
  if (imports.some((i) => BPY_MODULES.has(i))) {
    installBpy(py, (await bpyParts?.()) ?? {});
    py.runPython(`import sys\nsys.path.insert(0, ${JSON.stringify(BPY_PATH)})`);
  }
  py.runPython(RUNNER);
  const runner = globalFunction(py, '_nbl_run');
  const filename = run.main.kind === 'file' ? run.main.path : run.main.kind === 'code' ? run.main.filename : '';
  const path0 = run.main.kind === 'file' ? parentOf(run.main.path) : run.main.kind === 'module' ? run.cwd : '';
  const code = runner(JSON.stringify({ ...run.main, filename, argv: run.argv, env: run.env, isolated: run.isolated, path0 }));
  runner.destroy();
  return { code, stdout: stdout.bytes(), stderr: stderr.bytes(), edits: runDiff({ files: new Map(Object.entries(run.files)), dirs: new Set(run.dirs) }, walk(FS, run.roots)) };
}

/** The files and folders under these folders of Pyodide's filesystem (links not followed) */
function walk(FS: PyFs, roots: string[]) {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const visit = (dir: string) => {
    dirs.add(dir);
    for (const name of FS.readdir(dir)) {
      if (name === '.' || name === '..') continue;
      const path = dir === '/' ? `/${name}` : `${dir}/${name}`;
      const st = FS.lstat(path);
      if (FS.isDir(st.mode)) visit(path);
      else if (FS.isFile(st.mode)) files.set(path, FS.readFile(path));
    }
  };
  for (const r of roots) if (FS.analyzePath(r).exists) visit(r);
  return { files, dirs };
}
