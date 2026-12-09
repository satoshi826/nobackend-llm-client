// What the app and the sandbox's shell worker (shell-host.ts) say to each other. The app sends a job with the tree the
// shell reaches (paths, types, sizes: no contents) and a port of its own; the worker asks over that port for a file's
// content when a command reads it, and answers with what the line printed and what it changed.
import type { Gap, ShellLimits, ShellStat } from '../src/lib/shell/types';

export type { Gap };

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
  /**
   * What python3 does: 'dry' runs nothing (it records what it would run, and exits 0), 'run' runs it in a Python worker
   * the sandbox page starts, with Pyodide's files asked of the app (PyodideRequest); 'off': there is no python3
   */
  python: 'dry' | 'run' | 'off';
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
export type ReadAnswer = { n: number; data: Uint8Array } | { n: number; code: string; message?: string };

/** Worker → app over the job's port, when python3 first runs in a 'run' job: Pyodide's files */
export interface PyodideRequest {
  n: number;
  pyodide: true;
}
/** App → worker: the Python worker's script, Pyodide's own files, and its lock file's text; or why there are none */
export type PyodideAnswer = { n: number; pyodide: PyodideFiles } | { n: number; error: string };
export interface PyodideFiles {
  worker: string;
  mjs: Blob;
  asm: Blob;
  wasm: Blob;
  stdlib: Blob;
  lock: string;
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

/**
 * What a python3 command was given to run (recorded in a 'dry' job for the approval card): its arguments, what runs
 * (code given with -c, a script read from stdin, a file, or a module with -m), and the script's text, with its path
 * (absolute) when it is a file (a module's, when it is one of the folder it starts in). No text: a file that is not
 * there (yet) or not text, or a module of Python's own
 */
export interface PythonScript {
  argv: string[];
  kind: 'code' | 'stdin' | 'file' | 'module';
  path?: string;
  text?: string;
}

/**
 * What a run changed in the tree, from the tree given to the one it left (nothing under a scratch folder), by node: a
 * node of the tree keeps its id through moves and writes; one the run made has an id of its own ('+1', '+2' …), which
 * later changes take as a parent. Nodes made come after the folder they are in; removals come last, what is in a folder
 * before the folder.
 */
export type WireChange =
  | { op: 'mkdir'; id: string; parent: string; name: string }
  /** A new file with this content */
  | { op: 'create'; id: string; parent: string; name: string; data: Uint8Array }
  /** A new file with the content of the tree's file `of`, which the run did not change or necessarily read */
  | { op: 'copy'; id: string; parent: string; name: string; of: string }
  /** A node of the tree in another folder or under another name */
  | { op: 'move'; id: string; parent: string; name: string }
  /** A file of the tree with a new content */
  | { op: 'write'; id: string; data: Uint8Array }
  | { op: 'remove'; id: string };

/** Worker → sandbox page → app at the end of a run (blocked: added by the page, the sites its Python asked for that it may not reach) */
export type WireResult = { code: number; stdout: Uint8Array; stderr: Uint8Array; cut: { stdout?: Gap; stderr?: Gap }; changes: WireChange[]; python: PythonScript[] } | { error: string };

/**
 * Shell worker → sandbox page, while python3 runs: { pythonStart: { n, source, files }, port } gives the command a
 * Python worker (python-worker.ts, the script `source`) started with Pyodide's files and what the page's network
 * reaches (ahead, when one ran before), on the port the command talks to it over; { pythonStop: n } stops it; { hold: boolean } stops the line's time while Python starts
 * and loads packages, and starts it again. Page → shell worker: { pythonEnded: n, why } when it failed by itself
 */
export type PageRequest = { pythonStart: { n: number; source: string; files: Omit<PyodideFiles, 'worker'> } } | { pythonStop: number } | { hold: boolean };
