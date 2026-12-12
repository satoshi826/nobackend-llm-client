// node: the sandbox's command that runs JavaScript as Node runs it (node.js), added to the shell's commands by its
// worker (shell-host.ts) beside python3; the shell itself knows nothing of it. It runs as code-command.ts says, in a
// worker of its own that the sandbox page starts, counted in the line's time.
import type { Command, CommandContext } from '../src/lib/shell/types';
import { resolvePath } from '../src/lib/shell/args';
import { applyEdits, gather, printedSoFar, stdinOf, textOf, unlessStopped, type CodeHost } from './code-command';
import { runDiff } from './run-diff';
import type { NodeJob, NodeResult } from './shell-protocol';

export const NODE_USAGE = 'node [-e CODE | FILE | -] [ARG]...';
/** As node.js's process.version */
const NODE_VERSION = 'v20.0.0';

export interface NodeHost extends CodeHost {
  /** Have the page run the job in a worker of its own: its result; out is told each write it makes as it makes it */
  run(job: NodeJob, out: (stream: 'stdout' | 'stderr', text: string) => void): Promise<NodeResult>;
}

/** What a node command line runs, with process.argv's arguments (args) */
export type NodeArgs =
  | { kind: 'version' }
  | { kind: 'help' }
  | { kind: 'code'; code: string; args: string[] }
  | { kind: 'file'; path: string; args: string[] }
  | { kind: 'stdin'; args: string[] }
  /** Refused: the message for stderr (exit 9, as Node's) */
  | { kind: 'error'; message: string };

/** argv without its name (node's arguments): options first, then the script (- or none: stdin), then its arguments */
export function parseNodeArgs(argv: readonly string[]): NodeArgs {
  for (const [i, a] of argv.entries()) {
    if (a === '-v' || a === '--version') return { kind: 'version' };
    if (a === '-h' || a === '--help') return { kind: 'help' };
    if (a === '-e' || a === '--eval') {
      const code = argv[i + 1];
      return code === undefined ? { kind: 'error', message: `${a} requires an argument` } : { kind: 'code', code, args: argv.slice(i + 2) };
    }
    if (a.startsWith('--eval=')) return { kind: 'code', code: a.slice('--eval='.length), args: argv.slice(i + 1) };
    if (a === '--') {
      const [what, ...args] = argv.slice(i + 1);
      return what === undefined || what === '-' ? { kind: 'stdin', args } : { kind: 'file', path: what, args };
    }
    if (a === '-') return { kind: 'stdin', args: argv.slice(i + 1) };
    if (!a.startsWith('-')) return { kind: 'file', path: a, args: argv.slice(i + 1) };
    return { kind: 'error', message: `bad option: ${a}` };
  }
  return { kind: 'stdin', args: [] };
}

export function nodeCommand(host: NodeHost): Command {
  return {
    name: 'node',
    summary: 'run JavaScript as Node runs it: process, console, timers, fetch, and fs, path, util, url and module over these files; .js, .mjs and .json files by relative path, no npm packages',
    usage: NODE_USAGE,
    run: (ctx) => node(ctx, host)
  };
}

async function node(ctx: CommandContext, host: NodeHost): Promise<number> {
  const a = parseNodeArgs(ctx.argv.slice(1));
  if (a.kind === 'version') return ctx.stdout.write(`${NODE_VERSION}\n`).then(() => 0);
  if (a.kind === 'help') return ctx.stdout.write(`Usage: ${NODE_USAGE}\n`).then(() => 0);
  if (a.kind === 'error') return ctx.stderr.write(`${ctx.argv[0]}: ${a.message}\n`).then(() => 9);
  const stdin = await stdinOf(ctx);
  if (!stdin) return 1;
  const script = a.kind === 'file' ? resolvePath(ctx.cwd, a.path) : undefined;
  const text = a.kind === 'code' ? a.code : a.kind === 'stdin' ? textOf(stdin) : script ? await ctx.fs.read(script).then(textOf, () => undefined) : undefined;
  host.record({ argv: ctx.argv, kind: a.kind, ...(script ? { path: script } : {}), ...(text !== undefined ? { text } : {}) });
  if (host.mode === 'dry') return 0;
  if (script && (await ctx.fs.stat(script).catch(() => null))?.kind !== 'file') {
    await ctx.stderr.write(`Error: Cannot find module '${script}'\n`);
    return 1;
  }
  const given = await gather(ctx, host.first, script);
  if (!given) return 1;
  const printed = printedSoFar();
  const r = await unlessStopped(ctx.signal, host.run({
    ...(script ? { main: script } : { code: a.kind === 'code' ? a.code : new TextDecoder().decode(stdin) }),
    args: a.args,
    cwd: ctx.cwd,
    env: Object.fromEntries(ctx.env),
    stdin: a.kind === 'stdin' ? new Uint8Array() : stdin,
    files: given.files,
    dirs: given.dirs
  }, printed.add));
  // Stopped (the line's time is up, or the user stopped it): what it printed until then
  if (!r) {
    await printed.writeTo(ctx);
    return 143;
  }
  if ('error' in r) {
    await ctx.stderr.write(`${ctx.argv[0]}: ${r.error}\n`);
    return 1;
  }
  await ctx.stdout.write(r.stdout);
  await ctx.stderr.write(r.stderr);
  for (const [what, kept, chars] of [['stdout', r.stdout, r.stdoutChars] as const, ['stderr', r.stderr, r.stderrChars] as const])
    if (chars > kept.length) await ctx.stderr.write(`${ctx.argv[0]}: ${chars - kept.length} characters of its ${what} were left out in the middle, past the million it keeps\n`);
  // What it left: the files it was given but those gone, with those it wrote
  const files = new Map(Object.entries(given.files));
  for (const path of r.removed) files.delete(path);
  for (const [path, data] of Object.entries(r.written)) files.set(path, data);
  const edits = runDiff({ files: new Map(Object.entries(given.files)), dirs: new Set(given.dirs) }, { files, dirs: new Set(r.dirs.filter((d) => d !== '/')) });
  return applyEdits(ctx, edits, r.code);
}
