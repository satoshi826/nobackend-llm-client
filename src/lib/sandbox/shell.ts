// The app's side of the sandbox's shell: runs a command line in a sandbox worker on a tree of the files it reaches
// (sandbox/shell-host.ts), gives it a file's content when a command reads it, and gives back what the line printed and
// what it changed, checked: every change names a node of the tree or one made before it, and its paths are worked out
// here from the tree, not taken from the sandbox. Nothing is changed here: the caller checks and makes the changes.
import { isErrno, MAX_READ_BYTES, MAX_READ_FILES, parseFromWorker, parseVideoJob, parseWireChange, WRITE_MAX, type Gap, type PyodideAnswer, type CodeFile, type CodeScript, type GltfAnswer, type ReadAnswer, type RenderAnswer, type Shots, type Drawn, type SqliteAnswer, type ShellEntry, type ShellJob, type VideoJob, type WireChange, type BlendAnswer, type BlendMade, type BlendRequest } from '../../../sandbox/shell-protocol';
import { cleanHosts, dropSpares, RUN_TIMEOUT_MS, sandboxJob, stoppedOf, type SandboxReach, type Stopped } from './client';
import { pyodideFiles } from './python';
import { sqliteFiles } from './sqlite';
import { MAX_FILE_BYTES } from '../paths';
import { assertNever, isOneOf, isRecord, isStrings, listOf, messageOf } from '../parse';

export type { CodeFile, CodeLanguage, CodeScript, Gap, RunningTask, ShellEntry, ShellJob, VideoJob } from '../../../sandbox/shell-protocol';
export { CODE_COMMANDS, CODE_LANGUAGES, FPS_MAX, FRAMES_MAX, MAX_READ_BYTES, MAX_READ_FILES, PICTURE_MAX, PYODIDE_CDN, PYTHON_VERSION, VIDEO_SAMPLES } from '../../../sandbox/shell-protocol';

/** The time limit of a line that runs code (code: 'run'), Python's starting and its packages not counted */
export const CODE_RUN_MS = 120_000;
/** The longest a line may be asked to run */
export const LINE_MAX_MS = 600_000;
/** A line's time limit: the one asked for, else what a line that runs code gets, or one that does not */
export const limitOf = (code: ShellJob['code'], asked?: number) => asked ?? (code === 'run' ? CODE_RUN_MS : RUN_TIMEOUT_MS);
/** Where code the user runs runs: in a conversation (its working folder), or in a folder of the Files tab (null: none) */
export type RunPlace = { conv: string } | { folder: string | null };

/**
 * What a run changed, node by node (sandbox/shell-protocol.ts WireChange), with where each ends up (path) and, for a
 * move, where it was (from). Nodes made in the run have ids '+1', '+2' …, the tree's keep theirs
 */
export type ShellChange =
  | { op: 'mkdir'; id: string; parent: string; name: string; path: string }
  | { op: 'create'; id: string; parent: string; name: string; path: string; data: Uint8Array; url?: string }
  | { op: 'copy'; id: string; parent: string; name: string; path: string; of: string }
  | { op: 'move'; id: string; parent: string; name: string; path: string; from: string }
  | { op: 'write'; id: string; path: string; data: Uint8Array; url?: string }
  | { op: 'remove'; id: string; path: string };

export interface ShellRun {
  /** Its exit status (1 when it did not end by itself) */
  code: number;
  stdout: string;
  stderr: string;
  /** Where stdout or stderr, longer than the job's limits, was cut: `at` counts the characters kept before the gap */
  cut: Cuts;
  /** None when it failed; when it was stopped, those made until then */
  changes: ShellChange[];
  /** What its python3 and node commands, and bash's script files, were given to run (none when it was stopped or failed) */
  scripts: CodeScript[];
  /** A command of it reaches the web (curl): in a 'dry' job it reached nothing, and the line runs again for real; in a run, an answer came from there */
  reachesWeb?: true;
  /** The videos to make once its changes are made (none when it was stopped or failed), and the numbers of the tasks to stop */
  starts: VideoJob[];
  stops: number[];
  /** The ids of the tree's files whose content it was given */
  read: string[];
  /** It was stopped before it ended: stdout and stderr hold what it printed until then (none when the sandbox could not tell) */
  stopped?: Stopped;
  /** Its time limit */
  limitMs: number;
  /** The sandbox failed, or sent what it should not have */
  error?: string;
  /** Sites not allowed that its code asked for (on Ask) */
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
 * an Errno `code` when it cannot: ENOENT, EACCES …), asked as a command first reads the file. A line whose code runs
 * (job.code 'run') runs on the sandbox page of `reach`; limitMs: the time limit asked for it (limitOf); printed: told
 * the last lines it printed, as it runs; conversationId: the conversation it runs for, with which the requests its code
 * makes that are fetched again are logged
 */
export async function runShell(
  job: ShellJob,
  { read, printed, signal, reach, conversationId, limitMs: asked }: { read(entry: ShellEntry): Promise<Uint8Array>; printed?(last: string): void; signal?: AbortSignal; reach?: SandboxReach; conversationId?: string; limitMs?: number }
): Promise<ShellRun> {
  const tree = new Tree(job.tree);
  const ch = new MessageChannel();
  const limitMs = limitOf(job.code, asked);
  // What render draws has the line's time, and stops with the line
  let ends = Date.now() + limitMs;
  const over = new AbortController();
  const served = serveReads(ch.port1, tree, read, { pyodide: job.code === 'run' ? pyodideFiles : undefined, sqlite: sqliteFiles, gltf: gltfEngine, render: (shots) => drawShots(shots, () => ends - Date.now(), over.signal), blend: blendGlb, printed });
  if (job.code === 'run') dropSpares(reach ?? 'none');
  try {
    const r = await sandboxJob({ type: 'shell', source: await workerSource(), job: { ...job, limitMs } }, { signal, transfer: [ch.port2], timeoutMs: limitMs, later: (ms) => (ends += ms), reach: job.code === 'run' ? reach : 'none', conversationId }, (d) => cleanResult(d, tree));
    return { ...r, read: [...served], limitMs };
  } finally {
    over.abort();
    ch.port1.close();
  }
}

/** gltf-transform's module, loaded with what fetches it (carried.ts) when a line first runs it */
const gltfEngine = () => import('./carried').then((c) => c.gltfEngineFile());
/** A scene's shots drawn for the shell's render, by the 3D view, loaded only then; left(): the ms its line still has; over: the line has ended */
const drawShots = (shots: Shots, left: () => number, over: AbortSignal) => import('./view-3d.on-use').then((v) => v.shotPictures(shots, left, over));

/** The model made of a .blend for the shell's render, by its reader, loaded only then; or the files beside it to send first */
async function blendGlb({ file, beside }: BlendRequest['blend']): Promise<BlendMade> {
  const { blendModel, lostSaid, noModelSaid } = await import('./blend-view.on-use');
  const named: string[] = [];
  const made = await blendModel(new Blob([file.slice()]), async (path) => {
    named.push(path);
    const there = beside?.[path];
    return there && new Blob([there.slice()]);
  });
  if (!('glb' in made)) throw new Error(noModelSaid(made));
  return named.length && !beside ? { beside: named } : { glb: new Uint8Array(await made.glb.arrayBuffer()), lost: lostSaid(made.lost) };
}

/**
 * Answer the worker's reads of the tree's files, within MAX_READ_FILES and MAX_READ_BYTES, and its asking for
 * Pyodide's files, SQLite's and gltf-transform's module with `files`' (none: they are not for this line), and pass on
 * what it says the line printed so far; returns the ids served
 */
export function serveReads(
  port: MessagePort,
  tree: Tree,
  read: (entry: ShellEntry) => Promise<Uint8Array>,
  files: { pyodide?: typeof pyodideFiles; sqlite?: typeof sqliteFiles; gltf?: typeof gltfEngine; render?: (shots: Shots) => Promise<Drawn[]>; blend?: typeof blendGlb; printed?: (last: string) => void } = {}
): Set<string> {
  const served = new Set<string>();
  let bytes = 0;
  const tooMuch = `more than ${MAX_READ_FILES} files or ${MAX_READ_BYTES / 1024 / 1024} MB read by one command line`;
  port.onmessage = async (e) => {
    const d = parseFromWorker(e.data);
    if (!d) return;
    if ('printed' in d) return files.printed?.(d.printed);
    const n = d.n;
    const failed = (err: unknown) => ({ n, error: messageOf(err) });
    if ('pyodide' in d) {
      const a: PyodideAnswer = files.pyodide ? await files.pyodide(d.bpy).then((p) => ({ n, pyodide: p }), failed) : { n, error: 'Python does not run in this line' };
      port.postMessage(a);
      return;
    }
    if ('sqlite' in d) {
      const a: SqliteAnswer = files.sqlite ? await files.sqlite().then((s) => ({ n, sqlite: s }), failed) : { n, error: 'SQLite is not here' };
      port.postMessage(a);
      return;
    }
    if ('gltf' in d) {
      const a: GltfAnswer = files.gltf ? await files.gltf().then((gltf) => ({ n, gltf }), failed) : { n, error: 'gltf-transform is not here' };
      port.postMessage(a);
      return;
    }
    if ('render' in d) {
      const a: RenderAnswer = files.render ? await files.render(d.render).then((drawn) => ({ n, drawn }), failed) : { n, error: 'render does not draw here' };
      port.postMessage(a);
      return;
    }
    if ('blend' in d) {
      const a: BlendAnswer = files.blend ? await files.blend(d.blend).then((made) => ({ n, ...made }), failed) : { n, error: 'a .blend is not read here' };
      port.postMessage(a);
      return;
    }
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
      const code = isRecord(err) ? err.code : undefined;
      answer(isErrno(code) ? { n: d.n, code, message: messageOf(err) } : { n: d.n, code: 'ENOENT' });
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
const nothing = { code: 1, stdout: '', stderr: '', cut: {}, changes: [], scripts: [], starts: [], stops: [] };
const unexpected = (what: string): Cleaned => ({ ...nothing, error: `The sandbox sent an unexpected result (${what}).` });

/**
 * A run's answer as the sandbox sent it, in its own shape only; one stopped keeps what it printed and changed until
 * then, if that came
 */
export function cleanResult(d: Record<string, unknown>, tree: Tree): Cleaned {
  const stopped = stoppedOf(d);
  const blocked = cleanHosts(d.blocked);
  const sites = { ...(blocked.length ? { blocked } : {}), ...(d.reachesWeb === true ? { reachesWeb: true as const } : {}) };
  if (stopped) {
    const changes = cleanChanges(d.changes, tree);
    return { ...nothing, ...outputOf(d), ...(typeof changes === 'string' ? {} : { changes }), stopped, ...sites };
  }
  if (typeof d.error === 'string') return { ...nothing, error: d.error, ...sites };
  const out = outputOf(d);
  if (!out) return unexpected('its output');
  const changes = cleanChanges(d.changes, tree);
  if (typeof changes === 'string') return unexpected(changes);
  const scripts = cleanScripts(d.scripts);
  if (!scripts) return unexpected('the code it ran');
  const starts = listOf(d.starts).flatMap((v) => parseVideoJob(v) ?? []);
  const stops = listOf(d.stops).filter((n) => isCount(n, 1));
  if (starts.length !== listOf(d.starts).length) return unexpected('what it starts');
  return { ...out, changes, scripts, starts, stops, ...sites };
}

/** A run's exit code and what it printed, where they were cut; undefined when they are not there in their shape */
function outputOf(d: Record<string, unknown>): Pick<Cleaned, 'code' | 'stdout' | 'stderr' | 'cut'> | undefined {
  const { code, cut } = d;
  if (typeof code !== 'number' || !Number.isInteger(code) || !(d.stdout instanceof Uint8Array) || !(d.stderr instanceof Uint8Array) || !isRecord(cut)) return undefined;
  const stdout = textAndGap(d.stdout, cut.stdout);
  const stderr = textAndGap(d.stderr, cut.stderr);
  if (!stdout || !stderr) return undefined;
  const cuts: Cuts = { ...(stdout.gap ? { stdout: stdout.gap } : {}), ...(stderr.gap ? { stderr: stderr.gap } : {}) };
  return { code, stdout: stdout.text, stderr: stderr.text, cut: cuts };
}

const isCount = (n: unknown, least: number): n is number => typeof n === 'number' && Number.isInteger(n) && n >= least;
/** An output's text, and where it was cut with `at` in characters; undefined when the gap does not fit the output */
function textAndGap(bytes: Uint8Array, raw: unknown): { text: string; gap?: Gap } | undefined {
  const dec = new TextDecoder();
  if (raw === undefined) return { text: dec.decode(bytes) };
  if (!isRecord(raw)) return undefined;
  const { at, bytes: cut, from, to } = raw;
  if (!isCount(at, 0) || at > bytes.length || !isCount(cut, 1) || !isCount(from, 1) || !isCount(to, from)) return undefined;
  const head = dec.decode(bytes.subarray(0, at));
  return { text: head + dec.decode(bytes.subarray(at)), gap: { at: head.length, bytes: cut, from, to } };
}

const KINDS = ['code', 'stdin', 'file', 'module', 'shell'] as const;
/** The files a script imports, in their own shape only (none: []); else undefined */
function cleanFiles(raw: unknown): CodeFile[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return undefined;
  const out: CodeFile[] = [];
  for (const f of raw) {
    if (!isRecord(f) || typeof f.path !== 'string' || !f.path.startsWith('/') || (f.text !== undefined && typeof f.text !== 'string')) return undefined;
    out.push({ path: f.path, ...(f.text === undefined ? {} : { text: f.text }) });
  }
  return out;
}

/** The scripts a run recorded, in their own shape only; else undefined */
function cleanScripts(raw: unknown): CodeScript[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CodeScript[] = [];
  for (const s of raw) {
    if (!isRecord(s)) return undefined;
    const { argv, kind, path, text, importsMore, changed } = s;
    const imports = cleanFiles(s.imports);
    if (!isStrings(argv) || !isOneOf(KINDS, kind) || (path !== undefined && !(typeof path === 'string' && path.startsWith('/'))) || (text !== undefined && typeof text !== 'string') || !imports || (changed !== undefined && !isStrings(changed))) return undefined;
    out.push({ argv, kind, ...(path !== undefined ? { path } : {}), ...(text !== undefined ? { text } : {}), ...(imports.length ? { imports } : {}), ...(importsMore === true ? { importsMore } : {}), ...(changed ? { changed } : {}) });
  }
  return out;
}

/**
 * Changes as the sandbox sent them, with their paths worked out from the tree: each names a node of the tree or one an
 * earlier change made, a folder as a parent, and each node at most once per kind of change; else what is wrong
 */
function cleanChanges(list: unknown, tree: Tree): ShellChange[] | string {
  if (!Array.isArray(list)) return 'no changes';
  /** Where nodes are after the run, where that differs from the tree */
  const now = new Map<string, { parent: string; name: string }>();
  const made = new Map<string, 'file' | 'dir'>();
  const seen = new Set<string>();
  let bytes = 0;
  const isDir = (id: string) => (made.get(id) ?? tree.byId.get(id)?.kind) === 'dir';
  const isName = (name: string) => name !== '' && name !== '.' && name !== '..' && !name.includes('/');
  const ofTree = (id: string, kind?: 'file') => tree.place.get(id)?.parent != null && (!kind || tree.byId.get(id)?.kind === kind);
  const valid: WireChange[] = [];
  for (const raw of list) {
    const key = isRecord(raw) ? `${String(raw.op)} ${String(raw.id)}` : 'undefined undefined';
    if (seen.has(key)) return `${key} twice`;
    seen.add(key);
    const c = parseWireChange(raw);
    if (!c) return key;
    switch (c.op) {
      case 'mkdir':
      case 'create':
      case 'copy':
        if (!/^\+\d+$/.test(c.id) || made.has(c.id) || !isDir(c.parent) || !isName(c.name)) return key;
        if (c.op === 'copy' && !ofTree(c.of, 'file')) return key;
        made.set(c.id, c.op === 'mkdir' ? 'dir' : 'file');
        now.set(c.id, { parent: c.parent, name: c.name });
        break;
      case 'move':
        if (!ofTree(c.id) || !isDir(c.parent) || !isName(c.name)) return key;
        now.set(c.id, { parent: c.parent, name: c.name });
        break;
      case 'write':
        if (!ofTree(c.id, 'file')) return key;
        break;
      case 'remove':
        if (!ofTree(c.id)) return key;
        break;
      default:
        assertNever(c);
    }
    if ('data' in c && (c.data.length > MAX_FILE_BYTES || (bytes += c.data.length) > WRITE_MAX)) return `more than ${MAX_FILE_BYTES} bytes in a file, or ${WRITE_MAX} in all`;
    valid.push(c);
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
    // Where a node of the tree was (one removed or moved is one: checked above)
    const was = tree.byId.get(c.id)?.path;
    if (c.op === 'remove') {
      if (was === undefined) return `${c.op} ${c.id}`;
      out.push({ ...c, path: was });
      continue;
    }
    const path = pathOf(c.id);
    if (path === null) return `${c.op} ${c.id} in a loop of folders`;
    if (c.op !== 'move') out.push({ ...c, path });
    else if (was === undefined) return `${c.op} ${c.id}`;
    else out.push({ ...c, path, from: was });
  }
  return out;
}
