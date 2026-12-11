// python3 (and python): the sandbox's command that runs Python, added to the shell's commands by its worker
// (shell-host.ts); the shell itself knows nothing of it. In a 'dry' job it runs nothing: it records what it would run
// (for the approval card) and exits 0. In a 'run' job it gives a fresh Pyodide, in a worker of its own that the sandbox
// page starts, copies of the files the line reaches (the first folders in full, then the others smallest first, within
// what one line may read), runs the code there, and makes what it changed in those files as the line's own changes.
// Starting Python and loading its packages have time limits of their own and do not count against the line's.
import type { Command, CommandContext, ShellStat } from '../src/lib/shell/types';
import { readAll, TooBig } from '../src/lib/shell/io';
import { errno, resolvePath, strerror } from '../src/lib/shell/args';
import { parsePythonArgs, PYTHON_USAGE, type PythonArgs } from './python-args';
import { parsePyResult, type PyResult, type PyRun } from './python-runner';
import { isRecord, isStrings } from '../src/lib/parse';
import { PY_ENV, PYTHON_VERSION, type PyodideFiles, type PythonScript } from './shell-protocol';

/** Starting Python (Pyodide's files from the app, and Pyodide itself), then loading the packages the code imports */
export const START_MS = 60_000;
export const PACKAGES_MS = 90_000;
/** Paths of what was left out that stderr names, at most */
const NAMED = 10;

/** A Python worker the page started, on the port given to it */
export interface PythonWorker {
  stop(): void;
  /** Settles when the page says the worker failed by itself, with why */
  failed: Promise<string>;
}

export interface PythonHost {
  mode: 'dry' | 'run';
  /** What a python3 command was given to run (every mode) */
  record(s: PythonScript): void;
  /** Pyodide's files, from the app */
  pyodide(): Promise<PyodideFiles>;
  /** Have the page start a Python worker with these files, talking over `port` */
  start(files: PyodideFiles, port: MessagePort): PythonWorker;
  /** Stop the line's time (on) and start it again (off) */
  hold(on: boolean): void;
  /** Folders whose files Python gets in full first (the working folder's, /tmp); the rest as they fit */
  first: string[];
}

const textOf = (b: Uint8Array) => {
  if (b.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return undefined;
  }
};
const isUnder = (path: string, dir: string) => path === dir || path.startsWith(dir === '/' ? '/' : `${dir}/`);

export function pythonCommands(host: PythonHost): Command[] {
  const run = (ctx: CommandContext) => python(ctx, host);
  const summary = 'run Python (Pyodide): the standard library, Pyodide’s packages, and openpyxl, xlsxwriter, python-docx, python-pptx, pypdf, seaborn and tabulate, loaded when imported';
  return [
    { name: 'python3', summary, usage: PYTHON_USAGE, run },
    { name: 'python', summary, usage: PYTHON_USAGE.replace('python3', 'python'), run }
  ];
}

async function python(ctx: CommandContext, host: PythonHost): Promise<number> {
  const a = parsePythonArgs(ctx.argv.slice(1));
  if (a.kind === 'version') return ctx.stdout.write(`Python ${PYTHON_VERSION}\n`).then(() => 0);
  if (a.kind === 'help') return ctx.stdout.write(`usage: ${PYTHON_USAGE}\n`).then(() => 0);
  if (a.kind === 'error') return ctx.stderr.write(`${ctx.argv[0]}: ${a.message}\n`).then(() => 2);
  let stdin: Uint8Array;
  try {
    stdin = await readAll(ctx.stdin, ctx.maxBuffer);
  } catch (e) {
    if (!(e instanceof TooBig)) throw e;
    await ctx.stderr.write(`${ctx.argv[0]}: its input is larger than the ${ctx.maxBuffer} bytes a command may read whole\n`);
    return 1;
  }
  const script = a.kind === 'file' ? resolvePath(ctx.cwd, a.path) : a.kind === 'module' ? await moduleFile(ctx, a.module) : undefined;
  const text = a.kind === 'code' ? a.code : a.kind === 'stdin' ? textOf(stdin) : script ? await ctx.fs.read(script).then(textOf, () => undefined) : undefined;
  host.record({ argv: ctx.argv, kind: a.kind, ...(script ? { path: script } : {}), ...(text !== undefined ? { text } : {}) });
  if (host.mode === 'dry') return 0;
  if (a.kind === 'file') {
    const st = script === undefined ? null : await ctx.fs.stat(script).catch(() => null);
    if (st?.kind !== 'file') {
      await ctx.stderr.write(`${ctx.argv[0]}: can't open file '${script}': [Errno ${st ? '21] Is a directory' : '2] No such file or directory'}\n`);
      return 2;
    }
  }
  return runIt(ctx, host, a, script, stdin);
}

/** A module's file in the folder python3 starts in (-m NAME runs it), when it has one */
async function moduleFile(ctx: CommandContext, module: string): Promise<string | undefined> {
  const base = resolvePath(ctx.cwd, module.replace(/\./g, '/'));
  for (const p of [`${base}.py`, `${base}/__main__.py`]) if ((await ctx.fs.stat(p).catch(() => null))?.kind === 'file') return p;
  return undefined;
}

async function runIt(ctx: CommandContext, host: PythonHost, a: Extract<PythonArgs, { args: string[] }>, script: string | undefined, stdin: Uint8Array): Promise<number> {
  const name = ctx.argv[0];
  const given = await gather(ctx, host.first, script);
  if (typeof given === 'string') {
    await ctx.stderr.write(`${name}: ${given}\n`);
    return 1;
  }
  const env = Object.fromEntries(ctx.env);
  const run: PyRun = {
    main: a.kind === 'code' ? { kind: 'code', code: a.code, filename: '<string>' } : a.kind === 'stdin' ? { kind: 'code', code: new TextDecoder().decode(stdin), filename: '<stdin>' } : a.kind === 'file' ? { kind: 'file', path: resolvePath(ctx.cwd, a.path) } : { kind: 'module', module: a.module },
    argv: a.kind === 'code' ? ['-c', ...a.args] : a.kind === 'stdin' ? [ctx.argv.includes('-') ? '-' : '', ...a.args] : a.kind === 'file' ? [a.path, ...a.args] : ['-m', ...a.args],
    cwd: ctx.cwd,
    env: { ...PY_ENV, ...env },
    isolated: a.isolated,
    stdin: a.kind === 'stdin' ? new Uint8Array() : stdin,
    files: given.files,
    dirs: given.dirs,
    roots: given.roots,
    max: ctx.maxBuffer
  };
  if (given.left.length) await ctx.stderr.write(`${name}: not given to Python, past what one command line may read: ${given.left.slice(0, NAMED).join(', ')}${given.left.length > NAMED ? ` and ${given.left.length - NAMED} more` : ''}\n`);
  const r = await inWorker(host, run);
  if (typeof r === 'string') {
    await ctx.stderr.write(`${r}\n`);
    return 1;
  }
  await ctx.stdout.write(r.stdout);
  await ctx.stderr.write(r.stderr);
  const problems = await applyEdits(ctx, r.edits);
  for (const p of problems) await ctx.stderr.write(`${name}: ${p}\n`);
  return problems.length && !r.code ? 1 : r.code;
}

/**
 * The files Python gets: those under `first` (and the script) first, then the rest, each part smallest first, as many as
 * one line may read (the first read refused stops it: what is left is larger); every folder, and the top ones
 */
async function gather(ctx: CommandContext, first: string[], script: string | undefined) {
  const found: { path: string; stat: ShellStat }[] = [];
  const dirs: string[] = [];
  const walk = async (dir: string) => {
    dirs.push(dir);
    for (const e of await ctx.fs.readdir(dir)) {
      const path = dir === '/' ? `/${e.name}` : `${dir}/${e.name}`;
      if (e.stat.kind === 'dir') await walk(path);
      else found.push({ path, stat: e.stat });
    }
  };
  await walk('/');
  const rank = (path: string) => (path === script ? 0 : first.some((d) => isUnder(path, d)) ? 1 : 2);
  found.sort((x, y) => rank(x.path) - rank(y.path) || x.stat.size - y.stat.size || (x.path < y.path ? -1 : 1));
  const files: Record<string, Uint8Array> = {};
  const left: string[] = [];
  for (const f of found) {
    if (left.length) {
      left.push(f.path);
      continue;
    }
    try {
      files[f.path] = await ctx.fs.read(f.path);
    } catch (e) {
      if (errno(e) !== 'E2BIG') return `${f.path}: ${strerror(e)}`;
      left.push(f.path);
    }
  }
  return { files, left, dirs: dirs.filter((d) => d !== '/'), roots: dirs.filter((d) => d !== '/' && d.lastIndexOf('/') === 0) };
}

/** What the Python worker tells the command over its port: started, loading packages, running, then its result or why there is none */
type FromPython = { started: true } | { packages: string[] } | { running: true } | { result: PyResult } | { failed: string };

function parseFromPython(v: unknown): FromPython | undefined {
  if (!isRecord(v)) return undefined;
  const { started, packages, running, failed } = v;
  if (started === true) return { started };
  if (isStrings(packages)) return { packages };
  if (running === true) return { running };
  if (typeof failed === 'string') return { failed };
  const result = parsePyResult(v.result);
  return result && { result };
}

/** Run it in a Python worker the page starts: its result, or why there is none (a line for stderr) */
async function inWorker(host: PythonHost, run: PyRun): Promise<PyResult | string> {
  const ch = new MessageChannel();
  let worker: PythonWorker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let held = true;
  host.hold(true);
  try {
    return await new Promise<PyResult | string>((resolve) => {
      let done = false;
      const end = (r: PyResult | string) => {
        done = true;
        resolve(r);
      };
      const limit = (ms: number, why: string) => {
        clearTimeout(timer);
        timer = setTimeout(() => end(`python3: ${why}`), ms);
      };
      limit(START_MS, `Python did not start within ${START_MS / 1000} s`);
      ch.port1.onmessage = (e: MessageEvent) => {
        const d = parseFromPython(e.data);
        if (!d) return;
        if ('started' in d) clearTimeout(timer);
        else if ('packages' in d) limit(PACKAGES_MS, `Pyodide's packages (${d.packages.join(', ')}) did not load within ${PACKAGES_MS / 1000} s`);
        else if ('running' in d) {
          clearTimeout(timer);
          host.hold((held = false));
        } else if ('result' in d) end(d.result);
        else end(d.failed);
      };
      host.pyodide().then(
        (files) => {
          if (done) return;
          worker = host.start(files, ch.port2);
          void worker.failed.then((why) => end(`python3: ${why}`));
          ch.port1.postMessage({ run });
        },
        (err: unknown) => end(`python3: Pyodide's files could not be loaded: ${err instanceof Error ? err.message : String(err)}`)
      );
    });
  } finally {
    clearTimeout(timer);
    worker?.stop();
    ch.port1.close();
    if (held) host.hold(false);
  }
}

/** Make Python's edits on the shell's files: what could not be made, as lines for stderr */
async function applyEdits(ctx: CommandContext, edits: PyResult['edits']): Promise<string[]> {
  const problems: string[] = [];
  for (const e of edits) {
    const path = e.op === 'rename' ? e.to : e.path;
    try {
      if (e.op === 'mkdir') {
        if (!(await ctx.fs.stat(e.path))) await ctx.fs.mkdir(e.path);
      } else if (e.op === 'rename') await ctx.fs.rename(e.from, e.to);
      else if (e.op === 'write') await ctx.fs.write(e.path, e.data);
      else await ctx.fs.remove(e.path);
    } catch (err) {
      // A folder that still holds files Python was not given stays
      if (e.op === 'rmdir' && errno(err) === 'ENOTEMPTY') continue;
      problems.push(`${path}: ${strerror(err)}`);
    }
  }
  return problems;
}

