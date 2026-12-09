// The app's side of the sandbox's shell: runs a command line in a sandbox worker on a tree of the files it reaches
// (sandbox/shell-host.ts), gives it a file's content when a command reads it, and gives back what the line printed and
// what it changed, checked: every change names a node of the tree or one made before it, and its paths are worked out
// here from the tree, not taken from the sandbox. Nothing is changed here: the caller checks and makes the changes.
import { MAX_READ_BYTES, MAX_READ_FILES, WRITE_MAX, type Gap, type PyodideAnswer, type PythonScript, type ReadAnswer, type SqliteAnswer, type ShellEntry, type ShellJob, type WireChange } from '../../../sandbox/shell-protocol';
import { cleanHosts, dropSparesBut, RUN_TIMEOUT_MS, sandboxJob, stoppedOf, type SandboxReach, type Stopped } from './client';
import { pyodideFiles } from './python';
import { sqliteFiles } from './sqlite';

export type { Gap, PythonScript, ShellEntry, ShellJob } from '../../../sandbox/shell-protocol';
export { MAX_READ_BYTES, MAX_READ_FILES, PYODIDE_CDN, PYTHON_VERSION } from '../../../sandbox/shell-protocol';

/** The time limit of a line that runs Python (python: 'run'), its starting and its packages not counted */
export const PYTHON_RUN_MS = 60_000;
/** Python scripts one line may record, and their text together (a dry run's, for the approval card) */
const MAX_SCRIPTS = 100;
const MAX_SCRIPT_CHARS = 10 * 1024 * 1024;

/**
 * What a run changed, node by node (sandbox/shell-protocol.ts WireChange), with where each ends up (path) and, for a
 * move, where it was (from). Nodes made in the run have ids '+1', '+2' …, the tree's keep theirs
 */
export type ShellChange =
  | { op: 'mkdir'; id: string; parent: string; name: string; path: string }
  | { op: 'create'; id: string; parent: string; name: string; path: string; data: Uint8Array }
  | { op: 'copy'; id: string; parent: string; name: string; path: string; of: string }
  | { op: 'move'; id: string; parent: string; name: string; path: string; from: string }
  | { op: 'write'; id: string; path: string; data: Uint8Array }
  | { op: 'remove'; id: string; path: string };

export interface ShellRun {
  /** Its exit status (1 when it did not end by itself) */
  code: number;
  stdout: string;
  stderr: string;
  /** Where stdout or stderr, longer than the job's limits, was cut: `at` counts the characters kept before the gap */
  cut: Cuts;
  /** None when it was stopped or failed */
  changes: ShellChange[];
  /** What its python3 commands were given to run (none when it was stopped or failed) */
  python: PythonScript[];
  /** The ids of the tree's files whose content it was given */
  read: string[];
  /** It was stopped before it ended */
  stopped?: Stopped;
  /** Its time limit */
  limitMs: number;
  /** The sandbox failed, or sent what it should not have */
  error?: string;
  /** Sites not allowed that its Python asked for (on Ask) */
  blocked?: string[];
}

/** Where a line's outputs were cut */
export type Cuts = { stdout?: Gap; stderr?: Gap };

/** The worker's script, bundled with the shell (vite.config.ts): loaded when the shell first runs */
let source: Promise<string> | undefined;
function workerSource(): Promise<string> {
  source ??= import('../../../sandbox/shell-worker.ts?sandbox-worker').then((m) => m.default);
  // A failed load is tried again next time
  source.catch(() => (source = undefined));
  return source;
}

/**
 * Run a command line in the sandbox, on job.tree. read gives the content of one of its files (throwing an error with
 * an Errno `code` when it cannot: ENOENT, EACCES …), asked as a command first reads the file. A line whose python3 runs
 * (job.python 'run') runs on the sandbox page of `reach`, with PYTHON_RUN_MS
 */
export async function runShell(job: ShellJob, { read, signal, reach }: { read(entry: ShellEntry): Promise<Uint8Array>; signal?: AbortSignal; reach?: SandboxReach }): Promise<ShellRun> {
  const tree = new Tree(job.tree);
  const ch = new MessageChannel();
  const served = serveReads(ch.port1, tree, read, { pyodide: job.python === 'run' ? pyodideFiles : undefined, sqlite: sqliteFiles });
  const limitMs = job.python === 'run' ? PYTHON_RUN_MS : RUN_TIMEOUT_MS;
  if (job.python === 'run') dropSparesBut(reach ?? 'none');
  try {
    const r = await sandboxJob({ type: 'shell', source: await workerSource(), job }, { signal, transfer: [ch.port2], timeoutMs: limitMs, reach: job.python === 'run' ? reach : 'none' }, (d) => cleanResult(d, tree));
    return { ...r, read: [...served], limitMs };
  } finally {
    ch.port1.close();
  }
}

/**
 * Answer the worker's reads of the tree's files, within MAX_READ_FILES and MAX_READ_BYTES, and its asking for
 * Pyodide's files and SQLite's with `files`' (none: they are not for this line); returns the ids served
 */
export function serveReads(port: MessagePort, tree: Tree, read: (entry: ShellEntry) => Promise<Uint8Array>, files: { pyodide?: typeof pyodideFiles; sqlite?: typeof sqliteFiles } = {}): Set<string> {
  const served = new Set<string>();
  let bytes = 0;
  const tooMuch = `more than ${MAX_READ_FILES} files or ${MAX_READ_BYTES / 1024 / 1024} MB read by one command line`;
  port.onmessage = async (e) => {
    const d = e.data as { n?: unknown; id?: unknown; pyodide?: unknown; sqlite?: unknown };
    if (typeof d?.n !== 'number') return;
    const n = d.n;
    const failed = (err: unknown) => ({ n, error: String((err as Error)?.message ?? err) });
    if (d.pyodide === true) {
      const a: PyodideAnswer = files.pyodide ? await files.pyodide().then((p) => ({ n, pyodide: p }), failed) : { n, error: 'Python does not run in this line' };
      port.postMessage(a);
      return;
    }
    if (d.sqlite === true) {
      const a: SqliteAnswer = files.sqlite ? await files.sqlite().then((s) => ({ n, sqlite: s }), failed) : { n, error: 'SQLite is not here' };
      port.postMessage(a);
      return;
    }
    if (typeof d.id !== 'string') return;
    const answer = (a: ReadAnswer) => {
      port.postMessage(a);
    };
    const entry = tree.byId.get(d.id);
    if (entry?.kind !== 'file') return answer({ n: d.n, code: 'ENOENT' });
    if (served.size >= MAX_READ_FILES) return answer({ n: d.n, code: 'E2BIG', message: tooMuch });
    try {
      const data = await read(entry);
      if (!(data instanceof Uint8Array)) throw new Error('not bytes');
      if ((bytes += data.length) > MAX_READ_BYTES) return answer({ n: d.n, code: 'E2BIG', message: tooMuch });
      served.add(d.id);
      answer({ n: d.n, data });
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      answer({ n: d.n, code: typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? code : 'ENOENT' });
    }
  };
  return served;
}

/** The tree given to a run: its entries by id, and where each was (its folder's id and its name) */
export class Tree {
  readonly byId: Map<string, ShellEntry>;
  readonly place = new Map<string, { parent: string | null; name: string }>();
  /** The id of '/' */
  readonly root: string | undefined;
  constructor(entries: readonly ShellEntry[]) {
    this.byId = new Map(entries.map((e) => [e.id, e]));
    const idAt = new Map(entries.map((e) => [e.path, e.id]));
    this.root = idAt.get('/');
    for (const e of entries) {
      const i = e.path.lastIndexOf('/');
      this.place.set(e.id, e.path === '/' ? { parent: null, name: '' } : { parent: idAt.get(e.path.slice(0, i) || '/') ?? null, name: e.path.slice(i + 1) });
    }
  }
}

type Cleaned = Omit<ShellRun, 'read' | 'limitMs'>;
const nothing = { code: 1, stdout: '', stderr: '', cut: {}, changes: [], python: [] };
const unexpected = (what: string): Cleaned => ({ ...nothing, error: `The sandbox sent an unexpected result (${what}).` });

/** A run's answer as the sandbox sent it, in its own shape only */
export function cleanResult(d: Record<string, unknown>, tree: Tree): Cleaned {
  const stopped = stoppedOf(d);
  const blocked = cleanHosts(d.blocked);
  const sites = blocked.length ? { blocked } : {};
  if (stopped) return { ...nothing, stopped, ...sites };
  if (typeof d.error === 'string') return { ...nothing, error: d.error, ...sites };
  if (!Number.isInteger(d.code) || !(d.stdout instanceof Uint8Array) || !(d.stderr instanceof Uint8Array)) return unexpected('its output');
  const cut = d.cut as Partial<Record<string, unknown>> | undefined;
  const stdout = textAndGap(d.stdout, cut?.stdout);
  const stderr = textAndGap(d.stderr, cut?.stderr);
  if (!cut || typeof cut !== 'object' || !stdout || !stderr) return unexpected('its output');
  const changes = cleanChanges(d.changes, tree);
  if (typeof changes === 'string') return unexpected(changes);
  const python = cleanScripts(d.python);
  if (!python) return unexpected('its Python scripts');
  const cuts: Cuts = { ...(stdout.gap ? { stdout: stdout.gap } : {}), ...(stderr.gap ? { stderr: stderr.gap } : {}) };
  return { code: d.code as number, stdout: stdout.text, stderr: stderr.text, cut: cuts, changes, python, ...sites };
}

const count = (n: unknown, least: number) => Number.isInteger(n) && (n as number) >= least;
/** An output's text, and where it was cut with `at` in characters; undefined when the gap does not fit the output */
function textAndGap(bytes: Uint8Array, raw: unknown): { text: string; gap?: Gap } | undefined {
  const dec = new TextDecoder();
  if (raw === undefined) return { text: dec.decode(bytes) };
  const g = raw as Partial<Record<string, unknown>>;
  if (!count(g?.at, 0) || (g.at as number) > bytes.length || !count(g.bytes, 1) || !count(g.from, 1) || !count(g.to, g.from as number)) return undefined;
  const head = dec.decode(bytes.subarray(0, g.at as number));
  return { text: head + dec.decode(bytes.subarray(g.at as number)), gap: { at: head.length, bytes: g.bytes as number, from: g.from as number, to: g.to as number } };
}

const KINDS = new Set(['code', 'stdin', 'file', 'module']);
/** The Python scripts a run recorded, in their own shape only, within MAX_SCRIPTS and MAX_SCRIPT_CHARS; else undefined */
function cleanScripts(raw: unknown): PythonScript[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_SCRIPTS) return undefined;
  let chars = 0;
  const out: PythonScript[] = [];
  for (const s of raw as Partial<Record<string, unknown>>[]) {
    if (!Array.isArray(s?.argv) || !s.argv.every((a) => typeof a === 'string') || !KINDS.has(s.kind as string) || (s.path !== undefined && !(typeof s.path === 'string' && s.path.startsWith('/'))) || (s.text !== undefined && typeof s.text !== 'string')) return undefined;
    chars += (s.text as string | undefined)?.length ?? 0;
    if (chars > MAX_SCRIPT_CHARS) return undefined;
    out.push({ argv: s.argv as string[], kind: s.kind as PythonScript['kind'], ...(s.path !== undefined ? { path: s.path as string } : {}), ...(s.text !== undefined ? { text: s.text as string } : {}) });
  }
  return out;
}

/**
 * Changes as the sandbox sent them, with their paths worked out from the tree: each names a node of the tree or one an
 * earlier change made, a folder as a parent, and each node at most once per kind of change; else what is wrong
 */
function cleanChanges(raw: unknown, tree: Tree): ShellChange[] | string {
  if (!Array.isArray(raw)) return 'no changes';
  /** Where nodes are after the run, where that differs from the tree */
  const now = new Map<string, { parent: string; name: string }>();
  const made = new Map<string, 'file' | 'dir'>();
  const seen = new Set<string>();
  let bytes = 0;
  const isDir = (id: unknown) => typeof id === 'string' && (made.get(id) ?? tree.byId.get(id)?.kind) === 'dir';
  const isName = (name: unknown) => typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !name.includes('/');
  const ofTree = (id: unknown, kind?: 'file') => typeof id === 'string' && tree.place.get(id)?.parent != null && (!kind || tree.byId.get(id)!.kind === kind);
  const valid: WireChange[] = [];
  for (const c of raw as Partial<Record<string, unknown>>[]) {
    const key = `${String(c?.op)} ${String(c?.id)}`;
    if (seen.has(key)) return `${key} twice`;
    seen.add(key);
    if (c?.op === 'mkdir' || c?.op === 'create' || c?.op === 'copy') {
      if (typeof c.id !== 'string' || !/^\+\d+$/.test(c.id) || made.has(c.id) || !isDir(c.parent) || !isName(c.name)) return key;
      if (c.op === 'create' && !(c.data instanceof Uint8Array)) return key;
      if (c.op === 'copy' && !ofTree(c.of, 'file')) return key;
      made.set(c.id, c.op === 'mkdir' ? 'dir' : 'file');
      now.set(c.id, { parent: c.parent as string, name: c.name as string });
    } else if (c?.op === 'move') {
      if (!ofTree(c.id) || !isDir(c.parent) || !isName(c.name)) return key;
      now.set(c.id as string, { parent: c.parent as string, name: c.name as string });
    } else if (c?.op === 'write') {
      if (!ofTree(c.id, 'file') || !(c.data instanceof Uint8Array)) return key;
    } else if (c?.op === 'remove') {
      if (!ofTree(c.id)) return key;
    } else return key;
    if (c.data instanceof Uint8Array && (bytes += c.data.length) > WRITE_MAX) return `more than ${WRITE_MAX} bytes written`;
    valid.push(c as WireChange);
  }
  const paths = new Map<string, string>(tree.root === undefined ? [] : [[tree.root, '/']]);
  /** Where a node is after the run (null: in a loop of folders, which no tree has) */
  const pathOf = (id: string, depth = 0): string | null => {
    const known = paths.get(id);
    if (known !== undefined) return known;
    const at = now.get(id) ?? tree.place.get(id);
    if (!at || at.parent === null || depth > tree.byId.size + made.size) return null;
    const dir = pathOf(at.parent, depth + 1);
    if (dir === null) return null;
    const p = dir === '/' ? `/${at.name}` : `${dir}/${at.name}`;
    paths.set(id, p);
    return p;
  };
  const out: ShellChange[] = [];
  for (const c of valid) {
    if (c.op === 'remove') {
      out.push({ ...c, path: tree.byId.get(c.id)!.path });
      continue;
    }
    const path = pathOf(c.id);
    if (path === null) return `${c.op} ${c.id} in a loop of folders`;
    out.push(c.op === 'move' ? { ...c, path, from: tree.byId.get(c.id)!.path } : { ...c, path });
  }
  return out;
}
