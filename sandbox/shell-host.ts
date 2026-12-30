// Runs one command line of the shell (src/lib/shell) in the sandbox, on the tree the app gave (overlay.ts), reading
// files over the job's port as commands ask for them, and answers with what it printed and what it changed. The
// sandbox's own commands that run code join the shell's commands here: python3 (python-command.ts), which asks the app
// for Pyodide's files over the same port and the sandbox page (`page`) to start its Python worker, and node
// (node-command.ts), whose run the page makes in a worker of its own, and whose --check the page parses; and curl
// (curl-command.ts), over the network the page gives this worker. So do sqlite3, for SQLite's files,
// gltf-transform (gltf-command.ts), for its module, render (render-command.ts), which the app draws, and rsvg-convert
// (rsvg-command.ts), which the page draws.
import { COMMANDS, FsError, makeShell, sleepCommand, sqliteCommand, type SqlEngine } from '../src/lib/shell';
import { OverlayFs, same } from './overlay';
import type { CodeHost } from './code-command';
import { curlCommand } from './curl-command';
import { gltfCommand, loadGltfEngine, type GltfEngine } from './gltf-command';
import { renderCommand } from './render-command';
import { progress } from './progress';
import { taskCommands } from './task-commands';
import { rsvgCommand } from './rsvg-command';
import { nodeCommand } from './node-command';
import { pythonCommands, type PythonHost } from './python-command';
import type { UntilNear } from './python-run';
import { blenderCommand } from './blender-command';
import { loadSqlite } from './sqlite-engine';
import {
  codeKey, fileKey,
  parseHostAnswer,
  type CodeLanguage,
  type CodeScript,
  type BlendMade, type BlendRequest, type Drawn,
  type NodeJob,
  type NodeResult,
  type PageNews,
  type PageRequest,
  type Parsed,
  type ParseScript,
  type Printed,
  type PyodideFiles,
  type PyodideRequest,
  type ReadRequest,
  type RenderRequest,
  type Shots,
  type ShellJob,
  type SqliteFiles,
  type VideoJob,
  type WireResult
} from './shell-protocol';

/** The sandbox page, as the shell's worker reaches it: what it asks of it, and what the page tells it */
export interface PageLink {
  post(m: PageRequest, transfer?: Transferable[]): void;
  /** What became of the workers the page started for the job */
  onNews(f: (m: PageNews) => void): void;
  /**
   * Requests as the page's network lets them through (sandbox/net.js): one that fails says why, a site refused is told
   * to the page, and a GET the site refused is fetched again through the app where the build has a relay
   */
  fetch?: typeof fetch;
}

/** signal: the line is stopped, and ends with what it printed until then (exit status 143) */
export async function runJob(job: ShellJob, port: MessagePort, page?: PageLink, signal = new AbortController().signal): Promise<WireResult> {
  /** What was asked, by number: each answer goes to the asking of its kind */
  type Waiting = { data?(d: Uint8Array): void; pyodide?(f: PyodideFiles): void; sqlite?(f: SqliteFiles): void; gltf?(f: Blob): void; drawn?(d: Drawn[]): void; blend?(d: BlendMade): void; reject(e: Error): void };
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
    else if ('gltf' in d) w.gltf?.(d.gltf);
    else if ('drawn' in d) w.drawn?.(d.drawn);
    else if ('glb' in d || 'beside' in d) w.blend?.(d);
    else if ('error' in d) w.reject(new Error(d.error));
    else w.reject(new FsError(d.code, d.message));
  };
  const ask = (m: Omit<ReadRequest, 'n'> | Omit<PyodideRequest, 'n'> | { sqlite: true } | { gltf: true } | Omit<RenderRequest, 'n'> | Omit<BlendRequest, 'n'>, w: Waiting) => {
    waiting.set(++last, w);
    port.postMessage({ n: last, ...m });
  };
  const read = (id: string) => new Promise<Uint8Array>((data, reject) => ask({ id }, { data, reject }));
  const pyodide = (bpy = false) => new Promise<PyodideFiles>((pyodide, reject) => ask({ pyodide: true, ...(bpy ? { bpy } : {}) }, { pyodide, reject }));
  const sqliteFiles = () => new Promise<SqliteFiles>((sqlite, reject) => ask({ sqlite: true }, { sqlite, reject }));
  const gltfFile = () => new Promise<Blob>((gltf, reject) => ask({ gltf: true }, { gltf, reject }));
  // The line's time stops while the app draws: a slow device takes longer for a picture than a line has
  const held = async <T>(run: Promise<T>): Promise<T> => {
    page?.post({ hold: true });
    try {
      return await run;
    } finally {
      page?.post({ hold: false });
    }
  };
  const draw = (shots: Shots) => held(new Promise<Drawn[]>((drawn, reject) => ask({ render: shots }, { drawn, reject })));
  const blend = (b: BlendRequest['blend']) => held(new Promise<BlendMade>((blend, reject) => ask({ blend: b }, { blend, reject })));
  const shown = progress((printed) => {
    port.postMessage({ printed } satisfies Printed);
  });
  try {
    const fs = new OverlayFs(job.tree, job.scratch, read);
    const missing = new Map(Object.entries(job.missing));
    const scripts: CodeScript[] = [];
    let sql: Promise<SqlEngine> | undefined;
    const sqlite = sqliteCommand(() => (sql ??= sqliteFiles().then(loadSqlite)));
    let gltfEngine: Promise<GltfEngine> | undefined;
    const gltf = gltfCommand(() => (gltfEngine ??= gltfFile().then(loadGltfEngine)));
    const code = job.languages.length ? codeCommands(job.languages, { mode: job.code, record: (s) => scripts.push(s), mayRun: (s) => !job.shown || job.shown.some((k) => k === codeKey(s)), mayLoad: (f) => !job.shown || job.shown.some((k) => k === fileKey(f)), printed: shown.code, first: ['/user', ...job.scratch] }, page, pyodide) : [];
    let reachesWeb = false;
    /** What curl's answers gave, by the address each came from: a file with that content is marked as the web's */
    const brought: { url: string; data: Uint8Array }[] = [];
    const curl = job.curl ? [curlCommand({ mode: job.code, reached: () => (reachesWeb = true), brought: (url, data) => data.length && brought.push({ url, data }), ...(page?.fetch ? { fetch: page.fetch } : {}) })] : [];
    // A line that only looks for the code it would run is run again with it: its waits are for then
    const again = job.code === 'dry' && [...code, ...curl].some((c) => new RegExp(`(?:^|[\\n;&|(]|\\b(?:do|then|else|time(?:\\s+-p)?)\\s)\\s*${c.name}\\b`).test(job.line));
    const sleep = sleepCommand({ limitMs: job.limitMs, waits: !again });
    const starts: VideoJob[] = [];
    const stops: number[] = [];
    const tasks = job.tasks ? taskCommands(job.tasks, starts, (n) => stops.push(n)) : [];
    const shell = makeShell({ commands: [...COMMANDS, sleep, sqlite, gltf, renderCommand({ draw, blend }, job.sees, job.tasks && ((v) => starts.push(v))), ...tasks, rsvgCommand(page && ((p) => page.post({ svg: true }, [p])), job.sees), ...code, ...curl], missing: (name) => missing.get(name), limits: job.limits });
    /** A script file runs as its lines typed here would, and is shown with what they ask for */
    const onScript = (argv: string[], path: string, text: string) => {
      if (!scripts.some((s) => s.kind === 'shell' && s.path === path && s.text === text)) scripts.push({ argv, kind: 'shell', path, text });
    };
    const r = await shell.run(job.line, { fs, cwd: job.cwd, env: job.env, tty: job.tty, signal, onScript, onPrint: shown.line });
    const changes = fs.changes().map((c) => {
      const url = c.op === 'create' || c.op === 'write' ? brought.find((b) => same(b.data, c.data))?.url : undefined;
      return url === undefined ? c : { ...c, url };
    });
    return { ...r, changes, scripts, starts, stops, ...(reachesWeb ? { reachesWeb: true as const } : {}) };
  } catch (e) {
    return { error: String(e instanceof Error ? (e.stack ?? e) : e) };
  } finally {
    shown.stop();
    port.close();
  }
}

/**
 * The commands of these languages in this job, python3 and node (code: what they record, and the folders whose files
 * they get first, the working folder (the tree's /user) and the folders that are memory for this line), with the
 * workers the page starts for them
 */
function codeCommands(languages: CodeLanguage[], code: CodeHost, page: PageLink | undefined, pyodide: PythonHost['pyodide']) {
  const pythonEnded = new Map<number, (why: string) => void>();
  const nodeEnded = new Map<number, (r: NodeResult) => void>();
  const nodeOut = new Map<number, (stream: 'stdout' | 'stderr', text: string) => void>();
  const parsed = new Map<number, (r: Parsed[] | undefined) => void>();
  const toldLeft: ((left: UntilNear | undefined) => void)[] = [];
  page?.onNews((m) => {
    if ('pythonEnded' in m) pythonEnded.get(m.pythonEnded)?.(m.why);
    else if ('nodeOut' in m) nodeOut.get(m.nodeOut)?.(m.stream, m.text);
    else if ('parsed' in m) parsed.get(m.parsed)?.(m.result);
    else if ('left' in m) for (const f of toldLeft.splice(0)) f(m.left);
    else nodeEnded.get(m.nodeEnded)?.(m.result);
  });
  let started = 0;
  const python: PythonHost = {
    ...code,
    pyodide,
    start({ worker: source, ...files }, port) {
      if (!page) throw new Error('Python cannot start here');
      const n = ++started;
      page.post({ pythonStart: { n, source, files } }, [port]);
      return {
        stop: () => page.post({ pythonStop: n }),
        failed: new Promise((resolve) => pythonEnded.set(n, resolve))
      };
    },
    hold: () =>
      new Promise((resolve) => {
        if (!page) return resolve(undefined);
        toldLeft.push(resolve);
        page.post({ hold: true });
      }),
    release: () => page?.post({ hold: false })
  };
  const run = (job: NodeJob, out: (stream: 'stdout' | 'stderr', text: string) => void): Promise<NodeResult> => {
    if (!page) return Promise.resolve({ error: 'JavaScript cannot run here' });
    const n = ++started;
    nodeOut.set(n, out);
    page.post({ nodeStart: { n, job } });
    return new Promise((resolve) => nodeEnded.set(n, resolve));
  };
  const parse = (scripts: ParseScript[]): Promise<Parsed[] | undefined> => {
    if (!page) return Promise.resolve(undefined);
    const n = ++started;
    page.post({ parse: { n, scripts } });
    return new Promise((resolve) =>
      parsed.set(n, (r) => {
        parsed.delete(n);
        resolve(r?.length === scripts.length ? r : undefined);
      })
    );
  };
  return [...(languages.includes('python') ? [...pythonCommands(python), blenderCommand(python)] : []), ...(languages.includes('javascript') ? [nodeCommand({ ...code, run, parse })] : [])];
}
