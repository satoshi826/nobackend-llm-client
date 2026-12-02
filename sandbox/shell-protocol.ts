// What the app and the sandbox's shell worker (shell-host.ts) say to each other. The app sends a job with the tree the
// shell reaches (paths, types, sizes: no contents) and a port of its own; the worker asks over that port for a file's
// content when a command reads it, and answers with what the line printed and what it changed.
import type { ShellLimits, ShellStat } from '../src/lib/shell/types';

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
}

/** Bytes the files a run makes or changes may hold together (as node.js's WRITE_MAX) */
export const WRITE_MAX = 50 * 1024 * 1024;

/** Worker → app over the job's port: the current content of the tree's file with this id */
export interface ReadRequest {
  n: number;
  id: string;
}
/** App → worker: the content, or why there is none (an Errno: ENOENT, E2BIG …, with the words for one coreutils has none for) */
export type ReadAnswer = { n: number; data: Uint8Array } | { n: number; code: string; message?: string };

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

/** Worker → sandbox page → app at the end of a run */
export type WireResult = { code: number; stdout: Uint8Array; stderr: Uint8Array; cut: boolean; changes: WireChange[] } | { error: string };
