// python3 (and python): the sandbox's command that runs Python, added to the shell's commands by its worker
// (shell-host.ts) beside node; the shell itself knows nothing of it. It runs as code-command.ts says, in a fresh
// Pyodide, in a worker of its own that the sandbox page starts. Starting Python and loading its packages have time
// limits of their own and do not count against the line's.
import type { Command, CommandContext } from '../src/lib/shell/types';
import { resolvePath } from '../src/lib/shell/args';
import { awakeClock } from './clock.js';
import { applyEdits, printedSoFar, shownText, stdinOf, toRun, type CodeHost, type Given } from './code-command';
import { parsePythonArgs, PYTHON_USAGE, type PythonArgs } from './python-args';
import { parsePyResult, type PyResult, type PyRun, type UntilNear } from './python-run';
import { isRecord, isStrings } from '../src/lib/parse';
import { PY_ENV, PYTHON_VERSION, type PyodideFiles } from './shell-protocol';

/** Starting Python (Pyodide's files from the app, and Pyodide itself), then loading the packages the code imports */
export const START_MS = 60_000;
export const PACKAGES_MS = 90_000;

/** A Python worker the page started, on the port given to it */
export interface PythonWorker {
  stop(): void;
  /** Settles when the page says the worker failed by itself, with why */
  failed: Promise<string>;
}

export interface PythonHost extends CodeHost {
  /** Pyodide's files, from the app; bpy: for a run that is sure to import it */
  pyodide(bpy?: boolean): Promise<PyodideFiles>;
  /** Have the page start a Python worker with these files, talking over `port` */
  start(files: PyodideFiles, port: MessagePort): PythonWorker;
  /** Stop the line's time: how long until it is nearly up */
  hold(): Promise<UntilNear | undefined>;
  /** Start it again */
  release(): void;
}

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
  const stdin = await stdinOf(ctx);
  if (!stdin) return 1;
  const script = a.kind === 'file' ? resolvePath(ctx.cwd, a.path) : a.kind === 'module' ? await moduleFile(ctx, a.module) : undefined;
  const given = await toRun(ctx, host, [{ argv: ctx.argv, kind: a.kind, ...(script ? { path: script } : a.kind === 'code' ? { text: a.code } : a.kind === 'stdin' ? shownText(stdin) : {}) }]);
  if (typeof given === 'number') return given;
  if (a.kind === 'file') {
    const st = script === undefined ? null : await ctx.fs.stat(script).catch(() => null);
    if (st?.kind !== 'file') {
      await ctx.stderr.write(`${ctx.argv[0]}: can't open file '${script}': [Errno ${st ? '21] Is a directory' : '2] No such file or directory'}\n`);
      return 2;
    }
  }
  return runIt(ctx, host, a, given, stdin);
}

/** A module's file in the folder python3 starts in (-m NAME runs it), when it has one */
async function moduleFile(ctx: CommandContext, module: string): Promise<string | undefined> {
  const base = resolvePath(ctx.cwd, module.replace(/\./g, '/'));
  for (const p of [`${base}.py`, `${base}/__main__.py`]) if ((await ctx.fs.stat(p).catch(() => null))?.kind === 'file') return p;
  return undefined;
}

async function runIt(ctx: CommandContext, host: PythonHost, a: Extract<PythonArgs, { args: string[] }>, given: Given, stdin: Uint8Array): Promise<number> {
  const env = Object.fromEntries(ctx.env);
  const run: PyRun = {
    main: a.kind === 'code' ? { kind: 'code', code: a.code, filename: '<string>' } : a.kind === 'stdin' ? { kind: 'code', code: new TextDecoder().decode(stdin), filename: '<stdin>' } : a.kind === 'file' ? { kind: 'file', path: resolvePath(ctx.cwd, a.path) } : { kind: 'module', module: a.module },
    argv: a.kind === 'code' ? ['-c', ...a.args] : a.kind === 'stdin' ? [ctx.argv.includes('-') ? '-' : '', ...a.args] : a.kind === 'file' ? [a.path, ...a.args] : ['-m', ...a.args],
    cwd: ctx.cwd,
    env: { ...PY_ENV, ...env },
    isolated: a.isolated,
    stdin: a.kind === 'stdin' ? new Uint8Array() : stdin,
    ...given,
    max: ctx.maxBuffer
  };
  return runInPython(ctx, host, run);
}

/** Runs a PyRun in a Python worker and gives the shell what it printed and changed; its exit code */
export async function runInPython(ctx: CommandContext, host: PythonHost, run: PyRun): Promise<number> {
  const printed = printedSoFar(host);
  let at: string | undefined;
  const r = await inWorker(host, run, ctx.signal, printed.add, (what) => (at = what));
  // Stopped (the line's time is up, or the user stopped it): what it printed until then, and what bpy was at
  if (r === undefined) {
    if (at !== undefined) printed.add('stderr', `${ctx.argv[0]}: stopped in ${at}\n`);
    await printed.writeTo(ctx);
    return 143;
  }
  if (typeof r === 'string') {
    await ctx.stderr.write(`${r}\n`);
    return 1;
  }
  await ctx.stdout.write(r.stdout);
  await ctx.stderr.write(r.stderr);
  return applyEdits(ctx, r.edits, r.code);
}

/**
 * What the Python worker tells the command over its port: started, loading packages, running, each write it makes,
 * what of bpy's it is at that may take long, then its result or why there is none
 */
type FromPython = { started: true } | { packages: string[] } | { running: true } | { out: { stream: 'stdout' | 'stderr'; bytes: Uint8Array } } | { doing: string | undefined } | { result: PyResult } | { failed: string };

function parseFromPython(v: unknown): FromPython | undefined {
  if (!isRecord(v)) return undefined;
  const { started, packages, running, failed, out, doing } = v;
  if (started === true) return { started };
  if (isRecord(out)) return (out.stream === 'stdout' || out.stream === 'stderr') && out.bytes instanceof Uint8Array ? { out: { stream: out.stream, bytes: out.bytes } } : undefined;
  if (isStrings(packages)) return { packages };
  if (running === true) return { running };
  if (typeof failed === 'string') return { failed };
  if ('doing' in v) return doing === undefined || typeof doing === 'string' ? { doing } : undefined;
  const result = parsePyResult(v.result);
  return result && { result };
}

/**
 * Run it in a Python worker the page starts: its result, why there is none (a line for stderr), or undefined when the
 * line is stopped first (signal); out is told each write it makes, at what of bpy's it is at
 */
async function inWorker(host: PythonHost, run: PyRun, signal: AbortSignal, out: (stream: 'stdout' | 'stderr', b: Uint8Array) => void, at: (what: string | undefined) => void): Promise<PyResult | string | undefined> {
  const ch = new MessageChannel();
  let worker: PythonWorker | undefined;
  const clock = awakeClock();
  let limited = () => {};
  let held = true;
  const left = host.hold();
  try {
    return await new Promise<PyResult | string | undefined>((resolve) => {
      let done = false;
      const end = (r: PyResult | string | undefined) => {
        done = true;
        signal.removeEventListener('abort', stopped);
        resolve(r);
      };
      const stopped = () => end(undefined);
      if (signal.aborted) return stopped();
      signal.addEventListener('abort', stopped, { once: true });
      const limit = (ms: number, why: string) => {
        limited();
        limited = clock.after(ms, () => end(`python3: ${why}`));
      };
      limit(START_MS, `Python did not start within ${START_MS / 1000} s`);
      ch.port1.onmessage = (e: MessageEvent) => {
        const d = parseFromPython(e.data);
        if (!d) return;
        if ('out' in d) out(d.out.stream, d.out.bytes);
        else if ('doing' in d) at(d.doing);
        else if ('started' in d) limited();
        else if ('packages' in d) limit(PACKAGES_MS, `Pyodide's packages (${d.packages.join(', ')}) did not load within ${PACKAGES_MS / 1000} s`);
        else if ('running' in d) {
          limited();
          held = false;
          host.release();
        } else if ('result' in d) end(d.result);
        else end(d.failed);
      };
      Promise.all([host.pyodide(), left]).then(
        ([files, left]) => {
          if (done) return;
          worker = host.start(files, ch.port2);
          void worker.failed.then((why) => end(`python3: ${why}`));
          ch.port1.postMessage({ run: { ...run, left } });
        },
        (err: unknown) => end(`python3: Python did not start: ${err instanceof Error ? err.message : String(err)}`)
      );
    });
  } finally {
    clock.stop();
    worker?.stop();
    ch.port1.close();
    if (held) host.release();
  }
}
