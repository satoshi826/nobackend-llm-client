// node: the sandbox's command that runs JavaScript as Node runs it (node.js), added to the shell's commands by its
// worker (shell-host.ts) beside python3; the shell itself knows nothing of it. It runs as code-command.ts says, in a
// worker of its own that the sandbox page starts, counted in the line's time. node --test runs test files as Node's
// test runner does (node-test.js); node --check parses a script on the sandbox page, running nothing, so it runs in
// every mode and records nothing.
import type { Command, CommandContext } from '../src/lib/shell/types';
import { resolvePath } from '../src/lib/shell/args';
import { applyEdits, gather, printedSoFar, stdinOf, textOf, unlessStopped, type CodeHost } from './code-command';
import { runDiff } from './run-diff';
import type { NodeJob, NodeMain, NodeResult, Parsed, ParseScript } from './shell-protocol';

export const NODE_USAGE = 'node [-e CODE | -c | --test [PATTERN]... | FILE | -] [ARG]...';
/** As node.js's process.version */
const NODE_VERSION = 'v20.11.0';

export interface NodeHost extends CodeHost {
  /** Have the page run the job in a worker of its own: its result; out is told each write it makes as it makes it */
  run(job: NodeJob, out: (stream: 'stdout' | 'stderr', text: string) => void): Promise<NodeResult>;
  /** Have the page parse scripts, running nothing: what it found of each, or undefined when it could not */
  parse(scripts: ParseScript[]): Promise<Parsed[] | undefined>;
}

/** What a node command line runs, with process.argv's arguments (args) */
export type NodeArgs =
  | { kind: 'version' }
  | { kind: 'help' }
  | { kind: 'code'; code: string; args: string[]; module?: boolean }
  | { kind: 'file'; path: string; args: string[] }
  | { kind: 'stdin'; args: string[]; module?: boolean }
  /** node --check: the file to parse, or none (stdin) */
  | { kind: 'check'; path?: string }
  /** node --test: the patterns of the test files (none: Node's own) */
  | { kind: 'test'; patterns: string[] }
  /** Refused: the message for stderr (exit 9, as Node's) */
  | { kind: 'error'; message: string };

/** argv without its name (node's arguments): options first, then the script (- or none: stdin), then its arguments */
export function parseNodeArgs(argv: readonly string[]): NodeArgs {
  let check = false;
  let test = false;
  const patterns: string[] = [];
  const both = (a: string, b: string): NodeArgs => ({ kind: 'error', message: `either ${a} or ${b} can be used, not both` });
  /** --input-type: how code given inline or on stdin runs */
  let module: boolean | undefined;
  const typed = () => (module === undefined ? {} : { module });
  const script = (what: string | undefined, args: string[]): NodeArgs => {
    if (check) return what === undefined || what === '-' ? { kind: 'check' } : { kind: 'check', path: what };
    if (what === undefined || what === '-') return { kind: 'stdin', args, ...typed() };
    return module === undefined ? { kind: 'file', path: what, args } : { kind: 'error', message: '--input-type can only be used with string input via --eval, --print, or STDIN' };
  };
  for (const [i, a] of argv.entries()) {
    if (a.startsWith('--input-type=')) {
      const type = a.slice('--input-type='.length);
      if (type !== 'module' && type !== 'commonjs') return { kind: 'error', message: `--input-type must be "module" or "commonjs"` };
      module = type === 'module';
      continue;
    }
    if (a === '-v' || a === '--version') return { kind: 'version' };
    if (a === '-h' || a === '--help') return { kind: 'help' };
    if (a === '-c' || a === '--check') {
      if (test) return both('--test', '--check');
      check = true;
      continue;
    }
    if (a === '--test') {
      if (check) return both('--test', '--check');
      test = true;
      continue;
    }
    if (a === '-e' || a === '--eval' || a.startsWith('--eval=')) {
      if (check) return both('--check', '--eval');
      const code = a.startsWith('--eval=') ? a.slice('--eval='.length) : argv[i + 1];
      if (code === undefined) return { kind: 'error', message: `${a} requires an argument` };
      return { kind: 'code', code, args: argv.slice(a.startsWith('--eval=') ? i + 1 : i + 2), ...typed() };
    }
    // Under --test, every argument but its options is a pattern
    if (test) {
      if (a.startsWith('-') && a !== '--') return { kind: 'error', message: `bad option: ${a}` };
      if (a !== '--') patterns.push(a);
      continue;
    }
    if (a === '--') return script(argv[i + 1], argv.slice(i + 2));
    if (a === '-') return script(a, argv.slice(i + 1));
    if (!a.startsWith('-')) return script(a, argv.slice(i + 1));
    return { kind: 'error', message: `bad option: ${a}` };
  }
  return test ? { kind: 'test', patterns } : script(undefined, []);
}

export function nodeCommand(host: NodeHost): Command {
  return {
    name: 'node',
    summary:
      'run JavaScript as Node runs it: process, console, timers, fetch, Buffer, and fs, path, util, url, buffer, module, assert and node:test over these files; .js, .mjs and .json files by relative path, no npm packages; --test runs test files, -c checks syntax',
    usage: NODE_USAGE,
    run: (ctx) => node(ctx, host)
  };
}

async function node(ctx: CommandContext, host: NodeHost): Promise<number> {
  const a = parseNodeArgs(ctx.argv.slice(1));
  if (a.kind === 'version') return ctx.stdout.write(`${NODE_VERSION}\n`).then(() => 0);
  if (a.kind === 'help') return ctx.stdout.write(`Usage: ${NODE_USAGE}\n`).then(() => 0);
  if (a.kind === 'error') return ctx.stderr.write(`${ctx.argv[0]}: ${a.message}\n`).then(() => 9);
  if (a.kind === 'check') return check(ctx, host, a.path);
  if (a.kind === 'test') return test(ctx, host, a.patterns);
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
  const what = script ? { main: script } : { code: a.kind === 'code' ? a.code : new TextDecoder().decode(stdin), ...(a.kind !== 'file' && a.module !== undefined ? { module: a.module } : {}) };
  return run(ctx, host, { ...what, args: a.args, stdin: a.kind === 'stdin' ? new Uint8Array() : stdin }, script);
}

/** Run a job in node's worker on the files the line reaches, and make what it changed; first: the file given first */
async function run(ctx: CommandContext, host: NodeHost, job: NodeMain & Pick<NodeJob, 'args' | 'stdin'>, first: string | undefined): Promise<number> {
  const given = await gather(ctx, host.first, first);
  if (!given) return 1;
  const printed = printedSoFar();
  const r = await unlessStopped(ctx.signal, host.run({ ...job, cwd: ctx.cwd, env: Object.fromEntries(ctx.env), files: given.files, dirs: given.dirs }, printed.add));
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

/** Module syntax, which makes a .js file of no stated type a module when it does not parse as CommonJS (as node.js decides) */
const ESM_SYNTAX = /\b(?:import|export|await)\b/;

/**
 * How Node loads a file: .mjs as a module, .cjs and other names as CommonJS, .js as the nearest package.json's "type"
 * says, else (and stdin) as CommonJS or, when it does not parse so and has module syntax, as a module ('either')
 */
async function loadedAs(ctx: CommandContext, file: string | undefined): Promise<'module' | 'commonjs' | 'either'> {
  if (file === undefined) return 'either';
  if (file.endsWith('.mjs')) return 'module';
  if (!file.endsWith('.js')) return 'commonjs';
  for (let dir = file.slice(0, file.lastIndexOf('/')); dir; dir = dir.slice(0, dir.lastIndexOf('/'))) {
    const pkg = await ctx.fs.read(`${dir}/package.json`).catch(() => undefined);
    if (!pkg) continue;
    let type: unknown;
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(pkg));
      type = parsed && typeof parsed === 'object' && 'type' in parsed ? parsed.type : undefined;
    } catch {
      // A package.json that does not parse says nothing of the type
    }
    return type === 'module' ? 'module' : type === 'commonjs' ? 'commonjs' : 'either';
  }
  return 'either';
}

/**
 * node --check: parse the file (or stdin) as Node would load it, running nothing; silent with exit 0 when it parses,
 * else the error as Node prints it (where, the line, a caret under the place when the browser tells it), exit 1
 */
async function check(ctx: CommandContext, host: NodeHost, given: string | undefined): Promise<number> {
  const file = given === undefined ? undefined : resolvePath(ctx.cwd, given);
  let bytes: Uint8Array | undefined;
  if (file === undefined) bytes = await stdinOf(ctx);
  else if ((await ctx.fs.stat(file).catch(() => null))?.kind === 'file') bytes = await ctx.fs.read(file);
  else {
    await ctx.stderr.write(`Error: Cannot find module '${file}'\n`);
    return 1;
  }
  if (!bytes) return 1;
  const code = new TextDecoder().decode(bytes);
  const as = await loadedAs(ctx, file);
  const scripts: ParseScript[] = as === 'either' ? [{ code, kind: 'commonjs' }, { code, kind: 'module' }] : [{ code, kind: as }];
  const parsed = await host.parse(scripts);
  if (!parsed) {
    await ctx.stderr.write(`${ctx.argv[0]}: the syntax could not be checked here\n`);
    return 1;
  }
  const [cjs, esm] = parsed;
  const p = as === 'either' && cjs && ESM_SYNTAX.test(code) ? esm : cjs;
  if (!p) return 0;
  const line = code.split(/\r?\n/)[p.line - 1] ?? '';
  const caret = p.col === undefined ? '' : `${line.slice(0, p.col - 1).replace(/[^\t]/g, ' ')}^`;
  await ctx.stderr.write(`${file ?? '[stdin]'}:${p.line}\n${line}\n${caret}\n\nSyntaxError: ${p.message}\n`);
  return 1;
}

/** Node's test files, as `node --test` finds them with no pattern: by name, or in a folder named test */
const TEST_NAME = /^(test|test-.*|.*[._-]test)\.[cm]?js$/;
const isTestFile = (rel: string) => /\.[cm]?js$/.test(rel) && (TEST_NAME.test(rel.slice(rel.lastIndexOf('/') + 1)) || rel.split('/').slice(0, -1).includes('test'));
const hasMagic = (p: string) => /[*?[{]/.test(p);

/** A glob pattern as a regular expression over whole paths: ** across folders, * and ? within a name, {a,b}, [...] */
function globRe(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charAt(i);
    if (c === '*' && pattern[i + 1] === '*') {
      const slash = pattern[i + 2] === '/';
      re += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = pattern.indexOf('}', i);
      if (end < 0) re += '\\{';
      else {
        re += `(?:${pattern
          .slice(i + 1, end)
          .split(',')
          .map((alt) => globRe(alt).source.slice(1, -1))
          .join('|')})`;
        i = end;
      }
    } else if (c === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end < 0) re += '\\[';
      else {
        re += `[${pattern.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
        i = end;
      }
    } else re += c.replace(/[.+^$()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** The files under a folder, by absolute path, but in node_modules and folders whose name starts with a dot */
async function filesUnder(ctx: CommandContext, dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string) => {
    for (const e of await ctx.fs.readdir(d).catch(() => [])) {
      const path = d === '/' ? `/${e.name}` : `${d}/${e.name}`;
      if (e.stat.kind === 'dir') {
        if (e.name !== 'node_modules' && !e.name.startsWith('.')) await walk(path);
      } else out.push(path);
    }
  };
  await walk(dir);
  return out;
}

/**
 * The test files node --test runs, sorted: with no pattern, Node's own under the working directory; a pattern names a
 * file, a folder (its test files, found as with no pattern) or a glob. undefined when none was found and no pattern is
 * a glob (Node's "Could not find")
 */
async function testFiles(ctx: CommandContext, patterns: string[]): Promise<string[] | undefined> {
  const found = new Set<string>();
  const inFolder = async (dir: string) => {
    for (const f of await filesUnder(ctx, dir)) if (isTestFile(f.slice(dir.length + 1))) found.add(f);
  };
  if (!patterns.length) await inFolder(ctx.cwd);
  for (const p of patterns) {
    const abs = resolvePath(ctx.cwd, p);
    if (!hasMagic(p)) {
      const kind = (await ctx.fs.stat(abs).catch(() => null))?.kind;
      if (kind === 'file') found.add(abs);
      else if (kind === 'dir') await inFolder(abs);
      continue;
    }
    const base = abs.split('/').filter((_, i, all) => i < all.length - 1 && !all.slice(0, i + 1).some(hasMagic)).join('/') || '/';
    const re = globRe(abs);
    for (const f of await filesUnder(ctx, base)) if (re.test(f)) found.add(f);
  }
  if (!found.size && patterns.length && !patterns.some(hasMagic)) return undefined;
  return [...found].sort();
}

/** node --test: run the test files with Node's test runner, each recorded for the approval card */
async function test(ctx: CommandContext, host: NodeHost, patterns: string[]): Promise<number> {
  const files = await testFiles(ctx, patterns);
  if (!files) {
    await ctx.stderr.write(`Could not find '${patterns.join(', ')}'\n`);
    return 1;
  }
  // None: the summary of no tests, as Node prints it, with nothing to run
  if (!files.length) return ctx.stdout.write(['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo', 'duration_ms'].map((k) => `ℹ ${k} 0\n`).join('')).then(() => 0);
  for (const path of files) {
    const text = await ctx.fs.read(path).then(textOf, () => undefined);
    host.record({ argv: ctx.argv, kind: 'file', path, ...(text !== undefined ? { text } : {}) });
  }
  if (host.mode === 'dry') return 0;
  return run(ctx, host, { tests: files, args: [], stdin: new Uint8Array() }, files[0]);
}
