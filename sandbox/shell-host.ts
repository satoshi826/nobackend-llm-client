// Runs one command line of the shell (src/lib/shell) in the sandbox, on the tree the app gave (overlay.ts), reading
// files over the job's port as commands ask for them, and answers with what it printed and what it changed. The
// sandbox's own python3 (python-command.ts) joins the shell's commands here; it asks the app for Pyodide's files over
// the same port, and the sandbox page (`page`) to start its Python worker. So does sqlite3, for SQLite's files.
import { COMMANDS, FsError, makeShell, sqliteCommand, type SqlEngine } from '../src/lib/shell';
import { OverlayFs } from './overlay';
import { pythonCommands, type PythonHost } from './python-command';
import { loadSqlite } from './sqlite-engine';
import { parseHostAnswer, type PageRequest, type PyodideFiles, type PythonScript, type ReadRequest, type ShellJob, type SqliteFiles, type WireResult } from './shell-protocol';

/** The sandbox page, as the shell's worker reaches it: what it asks of it, and what the page tells it */
export interface PageLink {
  post(m: PageRequest, transfer?: Transferable[]): void;
  /** The page says a Python worker it started failed by itself */
  onEnded(f: (n: number, why: string) => void): void;
}

export async function runJob(job: ShellJob, port: MessagePort, page?: PageLink): Promise<WireResult> {
  /** What was asked, by number: each answer goes to the asking of its kind */
  type Waiting = { data?(d: Uint8Array): void; pyodide?(f: PyodideFiles): void; sqlite?(f: SqliteFiles): void; reject(e: Error): void };
  const waiting = new Map<number, Waiting>();
  let last = 0;
  port.onmessage = (e: MessageEvent) => {
    const d = parseHostAnswer(e.data);
    const w = d && waiting.get(d.n);
    if (!d || !w) return;
    waiting.delete(d.n);
    if ('data' in d) w.data?.(d.data);
    else if ('pyodide' in d) w.pyodide?.(d.pyodide);
    else if ('sqlite' in d) w.sqlite?.(d.sqlite);
    else if ('error' in d) w.reject(new Error(d.error));
    else w.reject(new FsError(d.code, d.message));
  };
  const ask = (m: Omit<ReadRequest, 'n'> | { pyodide: true } | { sqlite: true }, w: Waiting) => {
    waiting.set(++last, w);
    port.postMessage({ n: last, ...m });
  };
  const read = (id: string) => new Promise<Uint8Array>((data, reject) => ask({ id }, { data, reject }));
  const pyodide = () => new Promise<PyodideFiles>((pyodide, reject) => ask({ pyodide: true }, { pyodide, reject }));
  const sqliteFiles = () => new Promise<SqliteFiles>((sqlite, reject) => ask({ sqlite: true }, { sqlite, reject }));
  try {
    const fs = new OverlayFs(job.tree, job.scratch, read);
    const missing = new Map(Object.entries(job.missing));
    const python: PythonScript[] = [];
    let sql: Promise<SqlEngine> | undefined;
    const sqlite = sqliteCommand(() => (sql ??= sqliteFiles().then(loadSqlite)));
    const commands = job.python === 'off' ? [...COMMANDS, sqlite] : [...COMMANDS, sqlite, ...pythonCommands(pythonHost(job.python, job.scratch, page, pyodide, python))];
    const shell = makeShell({ commands, missing: (name) => missing.get(name), limits: job.limits });
    const r = await shell.run(job.line, { fs, cwd: job.cwd, env: job.env, tty: job.tty, signal: new AbortController().signal });
    return { ...r, changes: fs.changes(), python };
  } catch (e) {
    return { error: String(e instanceof Error ? (e.stack ?? e) : e) };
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
