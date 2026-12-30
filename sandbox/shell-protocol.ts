// What the app and the sandbox's shell worker (shell-host.ts) say to each other. The app sends a job with the tree the
// shell reaches (paths, types, sizes: no contents) and a port of its own; the worker asks over that port for a file's
// content when a command reads it, and answers with what the line printed and what it changed.
import { isOneOf, isRecord, isStringMap, isStrings, listOf, stringsOf } from '../src/lib/parse';
import type { Errno, Gap, ShellLimits, ShellStat } from '../src/lib/shell/types';
import { parseUntilNear, type UntilNear } from './python-run';

export type { Gap };

/** Every Errno, so that one sent is checked against them all */
const ERRNOS: Record<Errno, true> = { ENOENT: true, EEXIST: true, EISDIR: true, ENOTDIR: true, ENOTEMPTY: true, EROFS: true, EACCES: true, ENOSPC: true, EFBIG: true, EINVAL: true, E2BIG: true };
export const isErrno = (v: unknown): v is Errno => typeof v === 'string' && Object.hasOwn(ERRNOS, v);

/** A file or folder the shell reaches: what ls and stat show of it, where it is, and the id the app knows it by */
export interface ShellEntry extends ShellStat {
  id: string;
  /** Absolute and normal ('/user/notes/a.md'; '/' for the top) */
  path: string;
}

export interface ShellJob {
  line: string;
  /** Where the line starts (absolute) */
  cwd: string;
  env: Record<string, string>;
  /** Its output goes straight to the caller, as to a terminal (ls lays names out in columns and adds its footnote) */
  tty: boolean;
  /** Every file and folder the shell reaches, '/' included, each folder before what is in it */
  tree: ShellEntry[];
  /** Folders that are memory for this run only ('/tmp'): what is made or moved there is not given back */
  scratch: string[];
  /** What "command not found" says of these names instead (the next step) */
  missing: Record<string, string>;
  limits: ShellLimits;
  /** The line is stopped after this, in ms (none: only by its signal) */
  limitMs?: number;
  /**
   * What the commands that run code (python3, node) do: 'dry' runs nothing (each records what it would run, and exits
   * 0), 'run' runs it in a worker the sandbox page starts (Python with Pyodide's files asked of the app: PyodideRequest)
   */
  code: 'dry' | 'run';
  /**
   * In a 'run' job whose code is asked about, the code its 'dry' job found and the user was shown (codeKey, fileKey): no
   * other runs (none: any does)
   */
  shown?: string[];
  /** The languages whose commands there are (none: no command runs code) */
  languages: CodeLanguage[];
  /** Whether curl is there (models may use the web) */
  curl: boolean;
  /** Whether the one the output is for sees images (render then says read_file shows its picture) */
  sees: boolean;
  /** The conversation's tasks a line started that have not ended (none: this line can start and stop none) */
  tasks?: RunningTask[];
}

/** A task as jobs lists it: its number in the conversation, how it is ('waiting', '40% after 3 min'), and the command that started it */
export interface RunningTask {
  n: number;
  state: string;
  title: string;
}

/** The languages the shell runs code in, and the command that runs each (Python also as python) */
export const CODE_LANGUAGES = ['javascript', 'python'] as const;
export type CodeLanguage = (typeof CODE_LANGUAGES)[number];
export const CODE_COMMANDS: Record<CodeLanguage, string> = { javascript: 'node', python: 'python3' };

const CODE_MODES = ['dry', 'run'] as const;
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseEntry(v: unknown): ShellEntry | undefined {
  if (!isRecord(v)) return undefined;
  const { id, path, kind, size, mtime, mode, owner, note } = v;
  if (typeof id !== 'string' || typeof path !== 'string' || (kind !== 'file' && kind !== 'dir') || !isNumber(size) || !isNumber(mtime) || !isNumber(mode) || typeof owner !== 'string') return undefined;
  if (note !== undefined && typeof note !== 'string') return undefined;
  return { id, path, kind, size, mtime, mode, owner, ...(note !== undefined && { note }) };
}

/** A job as the shell's worker takes it, or undefined when it is not exactly one */
export function parseShellJob(v: unknown): ShellJob | undefined {
  if (!isRecord(v)) return undefined;
  const { line, cwd, env, tty, scratch, missing, limits, limitMs, code, shown, languages, curl, sees, tasks } = v;
  if (typeof line !== 'string' || typeof cwd !== 'string' || !isStringMap(env) || typeof tty !== 'boolean' || !isStrings(scratch) || !isStringMap(missing) || !isOneOf(CODE_MODES, code) || (shown !== undefined && !isStrings(shown)) || typeof curl !== 'boolean' || typeof sees !== 'boolean') return undefined;
  const langs = listOf(languages).filter((l) => isOneOf(CODE_LANGUAGES, l));
  if (!Array.isArray(languages) || langs.length !== languages.length) return undefined;
  if (!isRecord(limits) || !isNumber(limits.stdout) || !isNumber(limits.stderr) || !isNumber(limits.buffer) || !Array.isArray(v.tree)) return undefined;
  if (limitMs !== undefined && !isNumber(limitMs)) return undefined;
  const running = tasks === undefined ? undefined : listOf(tasks).flatMap((t) => (isRecord(t) && isNumber(t.n) && typeof t.state === 'string' && typeof t.title === 'string' ? [{ n: t.n, state: t.state, title: t.title }] : []));
  const tree: ShellEntry[] = [];
  for (const e of v.tree) {
    const entry = parseEntry(e);
    if (!entry) return undefined;
    tree.push(entry);
  }
  return { line, cwd, env, tty, tree, scratch, missing, limits: { stdout: limits.stdout, stderr: limits.stderr, buffer: limits.buffer }, ...(limitMs === undefined ? {} : { limitMs }), code, ...(shown ? { shown } : {}), languages: langs, curl, sees, ...(running ? { tasks: running } : {}) };
}

/** The Pyodide the app ships (package.json), where its packages come from, and its Python (pyodide-lock.json's info.python) */
export const PYODIDE_VERSION = '314.0.8';
export const PYODIDE_CDN = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
export const PYTHON_VERSION = '3.14.2';
/**
 * Where a Python worker's Pyodide finds the files the app hands it (python-worker.ts answers them, never the network):
 * its own, and the wheels of the packages the app ships, which their lock file entries name here
 */
export const PYODIDE_FILES = 'pyodide-files:/';
/**
 * What the app ships for bpy, as a Python asks for it when its code imports bpy: bpy itself (bpy.ts), Manifold's module
 * and its WebAssembly (the package manifold-3d), for the Boolean modifier, and the letters of text objects (src/lib/sandbox/bpy-letters.json);
 * and, when it names a .blend file, what reads and writes those (bpy-blend.ts)
 */
export const BPY_FILES = { bpy: 'bpy/bpy.js', mjs: 'bpy/manifold.js', wasm: 'bpy/manifold.wasm', letters: 'bpy/letters.json', blend: 'bpy/blend.js' } as const;
/** The global through which that last one takes the code it shares with bpy (vite.config.ts leaves it out of the script) */
export const BPY_CORE = 'BPY_CORE';
/**
 * The environment every python3 run starts with, under the shell's own variables. Matplotlib draws without a screen and
 * keeps its font cache out of the folders whose changes come back: the cache is not the user's file
 */
export const PY_ENV = { PYTHONDONTWRITEBYTECODE: '1', MPLBACKEND: 'Agg', MPLCONFIGDIR: '/home/pyodide/.config/matplotlib' };

/** Files one run may read, and their bytes together: past either, a read fails with E2BIG */
export const MAX_READ_FILES = 2000;
export const MAX_READ_BYTES = 100 * 1024 * 1024;

/** Bytes the files a run makes or changes may hold together (as node.js's WRITE_MAX) */
export const WRITE_MAX = 50 * 1024 * 1024;

/** Worker → app over the job's port: the current content of the tree's file with this id */
export interface ReadRequest {
  n: number;
  id: string;
}
/** App → worker: the content, or why there is none (an Errno: ENOENT, E2BIG …, with the words for one coreutils has none for) */
export type ReadAnswer = { n: number; data: Uint8Array } | { n: number; code: Errno; message?: string };

/** Worker → app over the job's port, when python3 first runs in a 'run' job: Pyodide's files; bpy: for blender */
export interface PyodideRequest {
  n: number;
  pyodide: true;
  bpy?: true;
}
/**
 * App → worker: the Python worker's script, Pyodide's own files, and its lock file's text; or why there are none.
 * memory: that of a Python started ahead with bpy in it (scripts/python-ahead.ts), gzipped, to begin from
 */
export type PyodideAnswer = { n: number; pyodide: PyodideFiles } | { n: number; error: string };
export interface PyodideFiles {
  worker: string;
  mjs: Blob;
  asm: Blob;
  wasm: Blob;
  stdlib: Blob;
  lock: string;
  memory?: Blob;
}

/** Worker → app over the job's port, when sqlite3 first opens a database: SQLite's files */
export interface SqliteRequest {
  n: number;
  sqlite: true;
}
/** App → worker: SQLite's module and its WebAssembly (the package @sqlite.org/sqlite-wasm); or why there are none */
export type SqliteAnswer = { n: number; sqlite: SqliteFiles } | { n: number; error: string };
export interface SqliteFiles {
  mjs: Blob;
  wasm: Blob;
}

/** Worker → app over the job's port, when gltf-transform first runs: its module (sandbox/gltf-engine.ts, bundled) */
export interface GltfRequest {
  n: number;
  gltf: true;
}
export type GltfAnswer = { n: number; gltf: Blob } | { n: number; error: string };

/**
 * Worker → app over the job's port, when render runs: a scene (its path among `files`, which hold it and the files it
 * names) drawn through each of its cameras called in `shots` (none: its first), each `width` × `height` px
 */
export interface RenderRequest {
  n: number;
  render: Shots;
}
/**
 * Worker → app over the job's port, when render is given a .blend: the model made of it, with the pictures and fonts
 * beside it that an earlier answer named (`beside`, those that were there; none: not asked for yet)
 */
export interface BlendRequest {
  n: number;
  blend: { file: Uint8Array; beside?: Record<string, Uint8Array> };
}
/** The model as a .glb and what it is without, as text; or the names of the files beside it to send first */
export type BlendMade = { glb: Uint8Array; lost: string } | { beside: string[] };
export type BlendAnswer = ({ n: number } & BlendMade) | { n: number; error: string };
export interface Shots {
  path: string;
  files: Record<string, Uint8Array>;
  shots?: string[];
  width: number;
  height: number;
}
/** The longest side render draws, in px, and the most frames of a video, and of them a second, and samples a pixel */
export const PICTURE_MAX = 2048;
export const FRAMES_MAX = 3000;
export const FPS_MAX = 60;
export const SAMPLES_MAX = 1024;
/**
 * A video's samples a pixel, where nothing else is asked. Each frame has its noise taken out and is joined with the
 * three before and after it where they show the same surface in the same light (the path tracer's film). In a room lit
 * by a small lamp, through a camera that moves, what is left of the noise then changes a pixel by 1.8 of 255 from one
 * frame to the next, where each frame alone gives 2.4, and 1.9 with 64 samples, for four times the time
 */
export const VIDEO_SAMPLES = 16;
/**
 * A video a line starts with render --frames … &: the scene as it was then, through one of its cameras (its first
 * without `shot`), its frames `from` to `to` (frame n is n / fps seconds into its animation), each `width` × `height` px
 * with `samples` samples a pixel, into a new file at `out` (absolute)
 */
export interface VideoJob extends Pick<Shots, 'path' | 'files' | 'width' | 'height'> {
  /** The command, as typed but for its quoting */
  title: string;
  out: string;
  shot?: string;
  samples: number;
  from: number;
  to: number;
  fps: number;
  /** The clip played (all of them together without it) */
  clip?: string;
}

export function parseVideoJob(v: unknown): VideoJob | undefined {
  if (!isRecord(v)) return undefined;
  const scene = parseShots(v);
  const { title, out, shot, samples, from, to, fps, clip } = v;
  const whole = (n: unknown, least: number, most: number): n is number => typeof n === 'number' && Number.isInteger(n) && n >= least && n <= most;
  if (!scene || typeof title !== 'string' || typeof out !== 'string' || !whole(samples, 1, SAMPLES_MAX) || !isNumber(fps) || !(fps >= 1 && fps <= FPS_MAX)) return undefined;
  if (!whole(from, 0, 1e6) || !whole(to, from, from + FRAMES_MAX - 1) || !whole(scene.width, 16, PICTURE_MAX) || !whole(scene.height, 16, PICTURE_MAX)) return undefined;
  if ((shot !== undefined && typeof shot !== 'string') || (clip !== undefined && typeof clip !== 'string')) return undefined;
  const { path, files, width, height } = scene;
  return { path, files, width, height, title, out, samples, from, to, fps, ...(shot === undefined ? {} : { shot }), ...(clip === undefined ? {} : { clip }) };
}

/** The edges of a picture */
export const SIDES = ['left', 'right', 'top', 'bottom'] as const;
export type Side = (typeof SIDES)[number];
/** What the WebGL2 path tracer leaves out of a scene that has it */
export const LEFT_OUT = ['caustics', 'dispersion'] as const;
/**
 * How a shot was drawn: by the path tracer, with `samples` samples for each pixel `of` those the scene's render
 * settings ask for (fewer where the line's time allowed no more), `webgl2` where the WebGL2 one drew it, for want of
 * WebGPU: what it names of the scene is left out; or by three.js, and why ('' when it is not known)
 */
export type DrawnBy = { samples: number; of: number; webgl2?: (typeof LEFT_OUT)[number][] } | { rasterized: string };
/**
 * A shot drawn: its picture, a PNG, how it was drawn, and where the scene's objects fall outside it: the edges they go
 * past, or 'all' when none of them is in the picture (none: all are in it); and where nearly all of it is burnt out or
 * black, that, with the stops of exposure that would suit its light where the picture's light says them
 */
export type Drawn = { png: Blob; past?: Side[] | 'all'; burnt?: 'out' | 'black'; stops?: number } & DrawnBy;
/** App → worker: the shots drawn, in the order asked; or why they were not */
export type RenderAnswer = { n: number; drawn: Drawn[] } | { n: number; error: string };

/** A shot drawn, as it arrives with its picture, from the view and again from the app: a reason is kept to its first 200 characters */
export function parseDrawn(png: Blob, v: Record<string, unknown>): Drawn {
  const { samples, of, rasterized, webgl2 } = v;
  const count = (n: unknown) => (typeof n === 'number' && n >= 1 ? Math.floor(n) : undefined);
  const traced = count(samples);
  const by: DrawnBy = traced === undefined ? { rasterized: typeof rasterized === 'string' ? rasterized.slice(0, 200) : '' } : { samples: traced, of: Math.max(traced, count(of) ?? 0), ...(Array.isArray(webgl2) ? { webgl2: LEFT_OUT.filter((x) => webgl2.includes(x)) } : {}) };
  const past = parsePast(v.past);
  const burnt: Pick<Drawn, 'burnt' | 'stops'> | undefined = v.burnt === 'out' || v.burnt === 'black' ? { burnt: v.burnt, ...(typeof v.stops === 'number' && Number.isFinite(v.stops) && v.stops !== 0 && { stops: Math.max(-40, Math.min(40, v.stops)) }) } : undefined;
  return { png, ...by, ...(past ? { past } : {}), ...burnt };
}

/** Where a drawn scene's objects fall outside its picture, as it arrives: undefined when it says nothing valid */
export function parsePast(v: unknown): Drawn['past'] {
  if (v === 'all') return v;
  if (!Array.isArray(v)) return undefined;
  const sides = SIDES.filter((s) => v.includes(s));
  return sides.length ? sides : undefined;
}

/** The most characters of them that are sent */
export const PRINTED_MAX = 2000;
/** Worker → app: the last lines the line printed so far (progress.ts); it is not answered */
export interface Printed {
  printed: string;
}

/** What the worker sends the app over the job's port, as the app takes it: undefined when it is not one */
export function parseFromWorker(v: unknown): ReadRequest | PyodideRequest | SqliteRequest | GltfRequest | RenderRequest | BlendRequest | Printed | undefined {
  if (!isRecord(v)) return undefined;
  if (typeof v.printed === 'string') return { printed: v.printed.slice(-PRINTED_MAX) };
  if (typeof v.n !== 'number') return undefined;
  const { n, id, pyodide, sqlite, gltf, render, blend } = v;
  if (pyodide === true) return { n, pyodide, ...(v.bpy === true ? { bpy: true } : {}) };
  if (sqlite === true) return { n, sqlite };
  if (gltf === true) return { n, gltf };
  if (isRecord(render)) {
    const shots = parseShots(render);
    return shots && { n, render: shots };
  }
  if (isRecord(blend)) return blend.file instanceof Uint8Array ? { n, blend: { file: blend.file, ...(isRecord(blend.beside) ? { beside: bytesOf(blend.beside) } : {}) } } : undefined;
  return typeof id === 'string' ? { n, id } : undefined;
}

const bytesOf = (files: Record<string, unknown>): Record<string, Uint8Array> => Object.fromEntries(Object.entries(files).flatMap(([k, b]): [string, Uint8Array][] => (b instanceof Uint8Array ? [[k, b]] : [])));

function parseShots(v: Record<string, unknown>): Shots | undefined {
  const { path, files, shots, width, height } = v;
  if (typeof path !== 'string' || !isRecord(files) || typeof width !== 'number' || typeof height !== 'number') return undefined;
  // The cameras' names, when it names any: all of them names
  const names = shots === undefined ? undefined : stringsOf(shots);
  if (names && (!names.length || names.length !== listOf(shots).length)) return undefined;
  return { path, files: bytesOf(files), width, height, ...(names ? { shots: names } : {}) };
}

/** Pyodide's own files, as a Python worker is given them */
export function parsePyodideFiles(v: unknown): Omit<PyodideFiles, 'worker'> | undefined {
  if (!isRecord(v)) return undefined;
  const { mjs, asm, wasm, stdlib, lock, memory } = v;
  return mjs instanceof Blob && asm instanceof Blob && wasm instanceof Blob && stdlib instanceof Blob && typeof lock === 'string' ? { mjs, asm, wasm, stdlib, lock, ...(memory instanceof Blob ? { memory } : {}) } : undefined;
}

/** The app's answer to what the worker asked, as the worker takes it: undefined when it is not one */
export function parseHostAnswer(v: unknown): ReadAnswer | PyodideAnswer | SqliteAnswer | GltfAnswer | RenderAnswer | BlendAnswer | undefined {
  if (!isRecord(v) || typeof v.n !== 'number') return undefined;
  const { n, data, code, message, pyodide, sqlite, gltf, drawn, glb, lost, beside, error } = v;
  if (gltf instanceof Blob) return { n, gltf };
  if (glb instanceof Uint8Array) return { n, glb, lost: typeof lost === 'string' ? lost : '' };
  if (Array.isArray(beside)) return { n, beside: stringsOf(beside) };
  if (Array.isArray(drawn)) {
    const shots = drawn.flatMap((d: unknown) => (isRecord(d) && d.png instanceof Blob ? [parseDrawn(d.png, d)] : []));
    return shots.length === drawn.length ? { n, drawn: shots } : undefined;
  }
  if (data instanceof Uint8Array) return { n, data };
  if (isErrno(code)) return message === undefined ? { n, code } : typeof message === 'string' ? { n, code, message } : undefined;
  if (typeof error === 'string') return { n, error };
  if (isRecord(pyodide) && typeof pyodide.worker === 'string') {
    const files = parsePyodideFiles(pyodide);
    return files && { n, pyodide: { worker: pyodide.worker, ...files } };
  }
  if (isRecord(sqlite) && sqlite.mjs instanceof Blob && sqlite.wasm instanceof Blob) return { n, sqlite: { mjs: sqlite.mjs, wasm: sqlite.wasm } };
  return undefined;
}

/**
 * What a python3 or node command, or bash with a script file ('shell'), was given to run (recorded in a 'dry' job for
 * the approval card): its arguments (argv[0] names the command), what runs (code given with -c or -e, a script read from
 * stdin, a file, or a Python module with -m), and the script's text, with its path (absolute) when it is a file (a module's, when it is one of the
 * folder it starts in). No text: a file that is not there (yet) or not text, or a module of Python's own.
 * In a 'dry' job, imports: the files of code it brings in by importing them; importsMore: it may bring in others,
 * named only as it runs. In a 'run' job, changed: the paths of those that are not as the user was shown them, for
 * which it did not run
 */
export interface CodeScript {
  argv: string[];
  kind: 'code' | 'stdin' | 'file' | 'module' | 'shell';
  path?: string;
  text?: string;
  imports?: CodeFile[];
  importsMore?: true;
  changed?: string[];
}
/** A file of code, by its path (absolute), with its text (none: it is not text) */
export interface CodeFile {
  path: string;
  text?: string;
}
/** What tells code that was shown from other code: its program and text, or, of a module of Python's own, how it was called; undefined where there was no text to show */
export const codeKey = (s: CodeScript): string | undefined => {
  const what = s.text ?? (s.kind === 'module' && s.path === undefined ? s.argv : undefined);
  return what === undefined ? undefined : JSON.stringify([s.argv[0], what]);
};
/** What tells a file code imports as it was shown from another content of it; undefined where there was no text to show */
export const fileKey = (f: CodeFile): string | undefined => (f.text === undefined ? undefined : JSON.stringify([f.path, f.text]));

/**
 * What a node job runs: a script by its path, code given inline (module: as an ES module or not, --input-type; by its
 * syntax when not given), or test files
 */
export type NodeMain = { main: string } | { code: string; module?: boolean } | { tests: string[] };
/**
 * What node runs (node.js's nodeScript takes it, the page adding its network): the script's path, the code itself (run
 * as `node -e` runs it) or the test files `node --test` runs, its arguments, where it starts, its environment and
 * standard input, and the files and folders it starts with, by absolute path
 */
export type NodeJob = NodeMain & {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin: Uint8Array;
  files: Record<string, Uint8Array>;
  dirs: string[];
};

/**
 * What node's run gives back: its exit code, what it printed (its first and its last half million characters of each,
 * the *Chars saying how many there were), the files it wrote that are still there (a text or its bytes), the files it
 * was given that are gone, and every folder at its end; or why it did not end (its worker failed)
 */
export type NodeResult =
  | { code: number; stdout: string; stderr: string; stdoutChars: number; stderrChars: number; written: Record<string, Uint8Array>; removed: string[]; dirs: string[] }
  | { error: string };

const enc = new TextEncoder();
/** A run's result as the page passes it on from node's worker, in its own shape only */
export function parseNodeResult(v: unknown): NodeResult | undefined {
  if (!isRecord(v)) return undefined;
  if (typeof v.error === 'string') return { error: v.error };
  const { code, stdout, stderr, stdoutChars, stderrChars, written, removed, dirs } = v;
  if (typeof code !== 'number' || !Number.isInteger(code) || typeof stdout !== 'string' || typeof stderr !== 'string' || !isRecord(written) || !isStrings(removed) || !isStrings(dirs)) return undefined;
  if (!isNumber(stdoutChars) || !isNumber(stderrChars)) return undefined;
  const files: Record<string, Uint8Array> = {};
  for (const [path, data] of Object.entries(written)) {
    if (typeof data === 'string') files[path] = enc.encode(data);
    else if (data instanceof Uint8Array) files[path] = data;
    else return undefined;
  }
  return { code, stdout, stderr, stdoutChars, stderrChars, written: files, removed, dirs };
}

/**
 * What a run changed in the tree, from the tree given to the one it left (nothing under a scratch folder), by node: a
 * node of the tree keeps its id through moves and writes; one the run made has an id of its own ('+1', '+2' …), which
 * later changes take as a parent. Nodes made come after the folder they are in; removals come last, what is in a folder
 * before the folder.
 */
export type WireChange =
  | { op: 'mkdir'; id: string; parent: string; name: string }
  /** A new file with this content. url: it is what curl brought from there */
  | { op: 'create'; id: string; parent: string; name: string; data: Uint8Array; url?: string }
  /** A new file with the content of the tree's file `of`, which the run did not change or necessarily read */
  | { op: 'copy'; id: string; parent: string; name: string; of: string }
  /** A node of the tree in another folder or under another name */
  | { op: 'move'; id: string; parent: string; name: string }
  /** A file of the tree with a new content (url: as for create) */
  | { op: 'write'; id: string; data: Uint8Array; url?: string }
  | { op: 'remove'; id: string };

/** A change as the app takes it from the worker, in its shape only (whether it fits the tree is the app's to check) */
export function parseWireChange(v: unknown): WireChange | undefined {
  if (!isRecord(v) || typeof v.id !== 'string') return undefined;
  const { op, id, parent, name, data, of } = v;
  const from = typeof v.url === 'string' ? { url: v.url } : {};
  const placed = typeof parent === 'string' && typeof name === 'string';
  switch (op) {
    case 'mkdir':
    case 'move':
      return placed ? { op, id, parent, name } : undefined;
    case 'create':
      return placed && data instanceof Uint8Array ? { op, id, parent, name, data, ...from } : undefined;
    case 'copy':
      return placed && typeof of === 'string' ? { op, id, parent, name, of } : undefined;
    case 'write':
      return data instanceof Uint8Array ? { op, id, data, ...from } : undefined;
    case 'remove':
      return { op, id };
  }
  return undefined;
}

/**
 * Worker → sandbox page → app at the end of a run (blocked: added by the page, the sites its code asked for that it may
 * not reach). reachesWeb: a command of the line reaches the web: a 'dry' line (curl's) runs again for real, a run got an answer from there
 * (curl; for python3 and node the page says so, and which files hold an answer: webAnswers in sandbox/net.js). starts and stops:
 * the videos the line starts, and the numbers of the tasks it stops, once its changes are made
 */
export type WireResult = { code: number; stdout: Uint8Array; stderr: Uint8Array; cut: { stdout?: Gap; stderr?: Gap }; changes: WireChange[]; scripts: CodeScript[]; reachesWeb?: true; starts: VideoJob[]; stops: number[] } | { error: string };

/** A script to parse without running it (node --check; the app's check of a file a model writes): its text, and how it is loaded */
export interface ParseScript {
  code: string;
  /** A classic script of a page, an ES module, or a CommonJS module as Node wraps it */
  kind: 'script' | 'module' | 'commonjs';
}
/** What parsing a script found: null when it parsed, else the error and where it is in the script (1-based; no column in WebKit) */
export type Parsed = { message: string; line: number; col?: number } | null;

/** What the sandbox page found of the scripts, in its own shape only; undefined when it is not a list */
export function parseParsed(v: unknown): Parsed[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.map((p: unknown): Parsed => {
    if (!isRecord(p)) return null;
    const { message, line, col } = p;
    return typeof message === 'string' && typeof line === 'number' && Number.isInteger(line) ? { message: message.slice(0, 300), line, ...(typeof col === 'number' && Number.isInteger(col) ? { col } : {}) } : null;
  });
}

/**
 * Shell worker → sandbox page, while python3 runs: { pythonStart: { n, source, files }, port } gives the command a
 * Python worker (python-worker.ts, the script `source`) started with Pyodide's files and what the page's network
 * reaches (ahead, when one ran before), on the port the command talks to it over; { pythonStop: n } stops it;
 * { hold: boolean } stops the line's time while Python starts and loads packages, or render draws, which { left }
 * answers with how long until it is nearly up (UntilNear), and starts it again. While node runs:
 * { nodeStart: { n, job } } runs the job in a worker of its own (node.js's nodeScript, with the page's network).
 * Page → shell worker: { pythonEnded: n, why } when a Python worker failed by itself; { nodeOut: n, out: [stream,
 * text] } for each write a node run makes as it makes it; { nodeEnded: n, result } when a node run ended (NodeResult).
 * For node --check: { parse: { n, scripts } } has the page parse scripts, answered with { parsed: n, result } (Parsed
 * of each). For rsvg-convert: { svg: true } with a port, over which the page gives its module and then draws
 * (svg-engine.ts). For curl: { refetch: { n, url } } has the app fetch again a GET the site refused (the shell worker's
 * fetch is sandbox/net.js's, which the page puts before its script), answered with { refetched: RefetchAnswer };
 * { blocked: url } tells of an address the network refused
 */
export type PageRequest =
  | { pythonStart: { n: number; source: string; files: Omit<PyodideFiles, 'worker'> } }
  | { pythonStop: number }
  | { hold: boolean }
  | { nodeStart: { n: number; job: NodeJob } }
  | { parse: { n: number; scripts: ParseScript[] } }
  | { svg: true }
  | { refetch: { n: number; url: string } }
  | { blocked: string };

/** What came of a GET fetched again through the app: its answer, refused (not fetched again), or why it failed */
export type RefetchAnswer = { n: number; url: string; mime: string; data: ArrayBuffer } | { n: number; refused: true } | { n: number; error: string };

function parseRefetchAnswer(v: unknown): RefetchAnswer | undefined {
  if (!isRecord(v) || typeof v.n !== 'number') return undefined;
  const { n, url, mime, data, refused, error } = v;
  if (refused === true) return { n, refused };
  if (typeof error === 'string') return { n, error };
  return typeof url === 'string' && typeof mime === 'string' && data instanceof ArrayBuffer ? { n, url, mime, data } : undefined;
}

/** What the page tells the shell's worker of the workers it started for the job, and of the scripts it parsed */
export type PageNews = { pythonEnded: number; why: string } | { nodeOut: number; stream: 'stdout' | 'stderr'; text: string } | { nodeEnded: number; result: NodeResult } | { parsed: number; result: Parsed[] | undefined } | { left: UntilNear };

/**
 * Sandbox page → shell worker: the job and its port, then what became of the workers it started for it, and { stop }
 * when the line is stopped (its time is up, or the user stopped it): it ends with what it printed until then
 */
export type ToShellWorker = { job: ShellJob; port: MessagePort } | PageNews | { refetched: RefetchAnswer } | { stop: true };

export function parseToShellWorker(v: unknown): ToShellWorker | undefined {
  if (!isRecord(v)) return undefined;
  const { pythonEnded, why, nodeOut, out, nodeEnded, parsed, left, port } = v;
  if (v.stop === true) return { stop: true };
  if (typeof pythonEnded === 'number') return typeof why === 'string' ? { pythonEnded, why } : undefined;
  if (typeof nodeOut === 'number') {
    const pair: unknown[] = Array.isArray(out) ? out : [];
    const [stream, text] = pair;
    return (stream === 'stdout' || stream === 'stderr') && typeof text === 'string' ? { nodeOut, stream, text } : undefined;
  }
  if (typeof nodeEnded === 'number') return { nodeEnded, result: parseNodeResult(v.result) ?? { error: 'the sandbox sent an unexpected result' } };
  if (typeof parsed === 'number') return { parsed, result: parseParsed(v.result) };
  const near = parseUntilNear(left);
  if (near) return { left: near };
  if ('refetched' in v) {
    const refetched = parseRefetchAnswer(v.refetched);
    return refetched && { refetched };
  }
  const job = parseShellJob(v.job);
  return job && port instanceof MessagePort ? { job, port } : undefined;
}
