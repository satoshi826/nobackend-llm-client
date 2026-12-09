// Runs one command line of the shell (src/lib/shell) in the sandbox, on the tree the app gave (overlay.ts), reading
// files over the job's port as commands ask for them, and answers with what it printed and what it changed. The
// sandbox's own python3 (python-command.ts) joins the shell's commands here; it asks the app for Pyodide's files over
// the same port, and the sandbox page (`page`) to start its Python worker. So does sqlite3, for SQLite's files.
import { COMMANDS, FsError, makeShell, sqliteCommand, type Errno, type SqlEngine } from '../src/lib/shell';
import { OverlayFs } from './overlay';
import { pythonCommands, type PythonHost } from './python-command';
import { loadSqlite } from './sqlite-engine';
import type { PageRequest, PyodideAnswer, PyodideFiles, PythonScript, ReadAnswer, ReadRequest, ShellJob, SqliteAnswer, SqliteFiles, WireResult } from './shell-protocol';

/** The sandbox page, as the shell's worker reaches it: what it asks of it, and what the page tells it */
export interface PageLink {
  post(m: PageRequest, transfer?: Transferable[]): void;
  /** The page says a Python worker it started failed by itself */
  onEnded(f: (n: number, why: string) => void): void;
}

export async function runJob(job: ShellJob, port: MessagePort, page?: PageLink): Promise<WireResult> {
  const waiting = new Map<number, { resolve(data: unknown): void; reject(e: Error): void }>();
  let last = 0;
  port.onmessage = (e: MessageEvent<ReadAnswer | PyodideAnswer | SqliteAnswer>) => {
    const d = e.data;
    const w = waiting.get(d.n);
    waiting.delete(d.n);
    if ('data' in d) w?.resolve(d.data);
    else if ('pyodide' in d) w?.resolve(d.pyodide);
    else if ('sqlite' in d) w?.resolve(d.sqlite);
    else if ('error' in d) w?.reject(new Error(d.error));
    else w?.reject(new FsError(d.code as Errno, d.message));
  };
  const ask = <T>(m: Omit<ReadRequest, 'n'> | { pyodide: true } | { sqlite: true }) =>
    new Promise<T>((resolve, reject) => {
      waiting.set(++last, { resolve: resolve as (d: unknown) => void, reject });
      port.postMessage({ n: last, ...m });
    });
  try {
    const fs = new OverlayFs(job.tree, job.scratch, (id) => ask<Uint8Array>({ id }));
    const missing = new Map(Object.entries(job.missing));
    const python: PythonScript[] = [];
    let sql: Promise<SqlEngine> | undefined;
    const sqlite = sqliteCommand(() => (sql ??= ask<SqliteFiles>({ sqlite: true }).then(loadSqlite)));
    const commands = job.python === 'off' ? [...COMMANDS, sqlite] : [...COMMANDS, sqlite, ...pythonCommands(pythonHost(job.python, job.scratch, page, () => ask<PyodideFiles>({ pyodide: true }), python))];
    const shell = makeShell({ commands, missing: (name) => missing.get(name), limits: job.limits });
    const r = await shell.run(job.line, { fs, cwd: job.cwd, env: job.env, tty: job.tty, signal: new AbortController().signal });
    return { ...r, changes: fs.changes(), python };
  } catch (e) {
    return { error: String((e as Error)?.stack ?? e) };
  } finally {
    port.close();
  }
}

/** What python3 runs with in this job: records kept in `python`; Python workers started by the page */
function pythonHost(mode: PythonHost['mode'], scratch: string[], page: PageLink | undefined, pyodide: () => Promise<PyodideFiles>, python: PythonScript[]): PythonHost {
  const ended = new Map<number, (why: string) => void>();
  page?.onEnded((n, why) => ended.get(n)?.(why));
  let started = 0;
  let held = false;
  return {
    mode,
    record: (s) => python.push(s),
    pyodide,
    start({ worker: source, ...files }, port) {
      if (!page) throw new Error('Python cannot start here');
      const n = ++started;
      page.post({ pythonStart: { n, source, files } }, [port]);
      return {
        stop: () => page.post({ pythonStop: n }),
        failed: new Promise((resolve) => ended.set(n, resolve))
      };
    },
    hold(on) {
      if (on === held) return;
      held = on;
      page?.post({ hold: on });
    },
    // The working folder (the tree's /user) and the folders that are memory for this line
    first: ['/user', ...scratch]
  };
}
