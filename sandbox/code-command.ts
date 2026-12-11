// What the sandbox's commands that run code (python3: python-command.ts, node: node-command.ts) share: in a 'dry' job
// they record what they would run (for the approval card) and run nothing; in a 'run' job they give a worker of their
// own copies of the files the line reaches (the first folders in full, then the others smallest first, within what one
// line may read) and make what it changed in those files (run-diff.ts) as the line's own changes.
import type { CommandContext, ShellStat } from '../src/lib/shell/types';
import { readAll, TooBig } from '../src/lib/shell/io';
import { errno, strerror } from '../src/lib/shell/args';
import type { RunEdit } from './run-diff';
import type { CodeScript } from './shell-protocol';

/** Paths of what was left out that stderr names, at most */
const NAMED = 10;

export interface CodeHost {
  mode: 'dry' | 'run';
  /** What a command was given to run (every mode) */
  record(s: CodeScript): void;
  /** Folders whose files the run gets in full first (the working folder's, /tmp); the rest as they fit */
  first: string[];
}

/** A file's bytes as text, when they are text */
export const textOf = (b: Uint8Array) => {
  if (b.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return undefined;
  }
};
const isUnder = (path: string, dir: string) => path === dir || path.startsWith(dir === '/' ? '/' : `${dir}/`);

/** The command's standard input, whole; undefined (said on stderr) when it is larger than a command may read */
export async function stdinOf(ctx: CommandContext): Promise<Uint8Array | undefined> {
  try {
    return await readAll(ctx.stdin, ctx.maxBuffer);
  } catch (e) {
    if (!(e instanceof TooBig)) throw e;
    await ctx.stderr.write(`${ctx.argv[0]}: its input is larger than the ${ctx.maxBuffer} bytes a command may read whole\n`);
    return undefined;
  }
}

/** The files a run gets, every folder, and the top ones (whose changes are given back) */
export interface Given {
  files: Record<string, Uint8Array>;
  dirs: string[];
  roots: string[];
}

/**
 * The files a run gets: those under `first` (and the script) first, then the rest, each part smallest first, as many as
 * one line may read (the first read refused stops it: what is left is larger), what was left out named on stderr; or
 * undefined when a file could not be read (said on stderr)
 */
export async function gather(ctx: CommandContext, first: string[], script: string | undefined): Promise<Given | undefined> {
  const found: { path: string; stat: ShellStat }[] = [];
  const dirs: string[] = [];
  const walk = async (dir: string) => {
    dirs.push(dir);
    for (const e of await ctx.fs.readdir(dir)) {
      const path = dir === '/' ? `/${e.name}` : `${dir}/${e.name}`;
      if (e.stat.kind === 'dir') await walk(path);
      else found.push({ path, stat: e.stat });
    }
  };
  await walk('/');
  const rank = (path: string) => (path === script ? 0 : first.some((d) => isUnder(path, d)) ? 1 : 2);
  found.sort((x, y) => rank(x.path) - rank(y.path) || x.stat.size - y.stat.size || (x.path < y.path ? -1 : 1));
  const files: Record<string, Uint8Array> = {};
  const left: string[] = [];
  for (const f of found) {
    if (left.length) {
      left.push(f.path);
      continue;
    }
    try {
      files[f.path] = await ctx.fs.read(f.path);
    } catch (e) {
      if (errno(e) !== 'E2BIG') {
        await ctx.stderr.write(`${ctx.argv[0]}: ${f.path}: ${strerror(e)}\n`);
        return undefined;
      }
      left.push(f.path);
    }
  }
  if (left.length) await ctx.stderr.write(`${ctx.argv[0]}: not given to it, past what one command line may read: ${left.slice(0, NAMED).join(', ')}${left.length > NAMED ? ` and ${left.length - NAMED} more` : ''}\n`);
  return { files, dirs: dirs.filter((d) => d !== '/'), roots: dirs.filter((d) => d !== '/' && d.lastIndexOf('/') === 0) };
}

/** Make a run's edits on the shell's files, what could not be made said on stderr; its exit code with them */
export async function applyEdits(ctx: CommandContext, edits: RunEdit[], code: number): Promise<number> {
  let failed = false;
  for (const e of edits) {
    const path = e.op === 'rename' ? e.to : e.path;
    try {
      if (e.op === 'mkdir') {
        if (!(await ctx.fs.stat(e.path))) await ctx.fs.mkdir(e.path);
      } else if (e.op === 'rename') await ctx.fs.rename(e.from, e.to);
      else if (e.op === 'write') await ctx.fs.write(e.path, e.data);
      else await ctx.fs.remove(e.path);
    } catch (err) {
      // A folder that still holds files the run was not given stays
      if (e.op === 'rmdir' && errno(err) === 'ENOTEMPTY') continue;
      failed = true;
      await ctx.stderr.write(`${ctx.argv[0]}: ${path}: ${strerror(err)}\n`);
    }
  }
  return failed && !code ? 1 : code;
}
