// What the shell's python3 (python-command.ts) and the Python worker (python-worker.ts) say to each other: a run and its
// result. Apart from what runs it (python-runner.ts), which the shell's worker does without
import { parseRunEdit, type RunEdit } from './run-diff';
import { isRecord, isStringMap, isStrings } from '../src/lib/parse';

/** What a python3 command runs, with what */
export interface PyRun {
  /** Code (given with -c, or the script stdin held), a file by its absolute path, or a module (-m) */
  main: { kind: 'code'; code: string; filename: '<string>' | '<stdin>' } | { kind: 'file'; path: string } | { kind: 'module'; module: string };
  /** What the code runs in its turn (blender's scripts), whose imports are loaded with its own: files by their absolute paths, and code */
  runs?: { paths: string[]; codes: string[] };
  /** sys.argv */
  argv: string[];
  /** Where it starts (absolute) */
  cwd: string;
  env: Record<string, string>;
  /** -I: the script's folder (or the working folder) is not put on sys.path */
  isolated: boolean;
  /** Its standard input, whole */
  stdin: Uint8Array;
  /** The files it is given, by absolute path, and every folder they are in (and others the shell has) */
  files: Record<string, Uint8Array>;
  dirs: string[];
  /** The top folders whose changes are given back ('/user', '/tmp' …) */
  roots: string[];
  /** Bytes of stdout and of stderr kept, each (the rest is dropped) */
  max: number;
  /** When it is interrupted, the line's time being nearly up (none: never) */
  left?: UntilNear;
}

/**
 * How long until a line's time is nearly up: this many ms at the earliest, as what does not count is known only to the
 * sandbox page, and from then on when `url`, an empty script, no longer loads
 */
export interface UntilNear {
  ms: number;
  url: string;
}

export function parseUntilNear(v: unknown): UntilNear | undefined {
  return isRecord(v) && typeof v.ms === 'number' && typeof v.url === 'string' ? { ms: v.ms, url: v.url } : undefined;
}

export interface PyResult {
  code: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
  /** What it changed in the files it was given (and made beside them) */
  edits: RunEdit[];
}

function parseMain(v: unknown): PyRun['main'] | undefined {
  if (!isRecord(v)) return undefined;
  const { kind, code, filename, path, module } = v;
  if (kind === 'code') return typeof code === 'string' && (filename === '<string>' || filename === '<stdin>') ? { kind, code, filename } : undefined;
  if (kind === 'file') return typeof path === 'string' ? { kind, path } : undefined;
  return kind === 'module' && typeof module === 'string' ? { kind, module } : undefined;
}

function parseRuns(v: unknown): Pick<PyRun, 'runs'> | undefined {
  return isRecord(v) && isStrings(v.paths) && isStrings(v.codes) ? { runs: { paths: v.paths, codes: v.codes } } : undefined;
}

/** A run as the Python worker takes it from the shell's python3, or undefined when it is not exactly one */
export function parsePyRun(v: unknown): PyRun | undefined {
  if (!isRecord(v)) return undefined;
  const main = parseMain(v.main);
  const { runs, argv, cwd, env, isolated, stdin, files, dirs, roots, max, left } = v;
  if (!main || !isStrings(argv) || typeof cwd !== 'string' || !isStringMap(env) || typeof isolated !== 'boolean' || !(stdin instanceof Uint8Array)) return undefined;
  const own = runs === undefined ? {} : parseRuns(runs);
  if (!own) return undefined;
  if (!isRecord(files) || !isStrings(dirs) || !isStrings(roots) || typeof max !== 'number') return undefined;
  const near = parseUntilNear(left);
  if (left !== undefined && !near) return undefined;
  const given: Record<string, Uint8Array> = {};
  for (const [path, d] of Object.entries(files)) {
    if (!(d instanceof Uint8Array)) return undefined;
    given[path] = d;
  }
  return { main, ...own, argv, cwd, env, isolated, stdin, files: given, dirs, roots, max, ...(near && { left: near }) };
}

/** A result as the shell's python3 takes it from the Python worker, or undefined when it is not exactly one */
export function parsePyResult(v: unknown): PyResult | undefined {
  if (!isRecord(v)) return undefined;
  const { code, stdout, stderr } = v;
  if (typeof code !== 'number' || !(stdout instanceof Uint8Array) || !(stderr instanceof Uint8Array) || !Array.isArray(v.edits)) return undefined;
  const edits: RunEdit[] = [];
  for (const e of v.edits) {
    const edit = parseRunEdit(e);
    if (!edit) return undefined;
    edits.push(edit);
  }
  return { code, stdout, stderr, edits };
}
