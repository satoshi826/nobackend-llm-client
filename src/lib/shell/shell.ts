// The interpreter: runs a parsed line on a ShellFs, one new shell per run (nothing kept between runs).
import { arith, ArithError, type ArithVars } from './arith';
import { errno, fileTest, intTest, resolvePath, strerror } from './args';
import { BrokenPipe, Collector, empty, Ends, fromBytes, Pipe, readLine, text, TooBig } from './io';
import { parse, ParseError, type Cond, type Node, type Part, type Redir, type Word } from './parse';
import { hasGlob, patternRe, patternSource, quotePattern, regexSource } from './pattern';
import type { Command, CommandContext, RunOptions, Shell, ShellLimits, ShellResult, Sink, Source } from './types';

export interface ShellConfig {
  commands: Command[];
  /** What "command not found" says of a name, in place of those words (the next step), or undefined */
  missing(name: string): string | undefined;
  limits: ShellLimits;
}

interface Io {
  stdin: Source;
  stdout: Sink;
  stderr: Sink;
  tty: boolean;
  /** An & follows the command */
  background?: true;
}

interface Var {
  value: string;
  exported: boolean;
}

/** One shell's state; a subshell ((…), a pipeline's stage, $(…)) gets a copy */
interface State {
  vars: Map<string, Var>;
  /** $0, and $1 … */
  name: string;
  args: string[];
  cwd: string;
  errexit: boolean;
  nounset: boolean;
  pipefail: boolean;
  /** The status of the last command ($?) */
  status: number;
  /** The status of the last command substitution (a line of assignments only gives it) */
  subst: number;
  /** Inside a condition (if, while, &&, ||, !): set -e does not stop there */
  cond: number;
  /** Inside a loop: break and continue mean something */
  loops: number;
  line: number;
  /** The functions defined, by name, with their bodies */
  funcs: Map<string, Node>;
  /**
   * The functions being run, innermost last: for each, what its `local` variables were before it (undefined: unset),
   * given back when it returns
   */
  frames: Map<string, Var | undefined>[];
  /** How many shells this one runs in: a bash command of a line is one deeper than the line */
  depth: number;
}

const copy = (s: State): State => ({ ...s, vars: new Map([...s.vars].map(([k, v]) => [k, { ...v }])), args: [...s.args], funcs: new Map(s.funcs), frames: s.frames.map((f) => new Map(f)) });

/** A new shell's state, as a program that starts has it: of the shell it runs in, only the exported variables and the folder */
const newState = (vars: Iterable<[string, Var]>, name: string, args: string[], cwd: string, depth = 0): State =>
  ({ vars: new Map([...vars].flatMap(([k, v]) => (v.exported ? [[k, { ...v }] as const] : []))), name, args, cwd, errexit: false, nounset: false, pipefail: false, status: 0, subst: 0, cond: 0, loops: 0, line: 1, funcs: new Map(), frames: [], depth });

/** How deep shells may run in shells (a script that runs itself, which would only end with the line's time) */
const SHELL_DEPTH = 100;

/** How deep functions may call functions, as bash's FUNCNEST would set it; FUNCNEST set lower holds instead */
const FUNC_DEPTH = 1000;

/** break, continue, return and exit, through the commands they leave */
class Jump extends Error {
  readonly kind: 'break' | 'continue' | 'return' | 'exit';
  readonly n: number;
  constructor(kind: 'break' | 'continue' | 'return' | 'exit', n: number) {
    super(kind);
    this.kind = kind;
    this.n = n;
  }
}

/** A function nested past the limit: every function call is left, the outermost giving 1 (already printed) */
class TooDeep extends Error {}

/** The status a subshell ends with when a jump leaves it: exit's and return's own, else its last command's */
const leftWith = (e: Jump, sub: State) => (e.kind === 'exit' || e.kind === 'return' ? e.n : sub.status);

/** An error that stops the shell (a bad substitution, an unbound variable): already printed */
class Fatal extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`status ${code}`);
    this.code = code;
  }
}

/** A piece of an expanded word: `q` quoted (no glob), `x` the result of an unquoted expansion (split); `brk` ends a field ("$@") */
interface Seg {
  s: string;
  q: boolean;
  x: boolean;
  brk?: boolean;
}

/** The shell's own commands: they read or change its state */
const BUILTINS = ['cd', 'export', 'unset', 'set', 'read', 'exit', 'break', 'continue', 'shift', 'let', 'local', 'return', ':', 'type', 'which', 'command', 'help', 'env', 'sh', 'bash'] as const;
const isOwnBuiltin = (name: string): name is (typeof BUILTINS)[number] => BUILTINS.some((b) => b === name);
/** Commands bash has built in (type says so) */
const BASH_BUILTINS = new Set(['echo', 'printf', 'test', '[', 'true', 'false', 'pwd', 'cd', 'export', 'unset', 'set', 'read', 'exit', 'break', 'continue', 'shift', 'let', 'local', 'return', ':', 'type', 'command', 'help']);
/** Builtins here that are programs of their own in bash's world (which finds them) */
const EXTERNAL = new Set(['which', 'env', 'sh', 'bash']);
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'case', 'esac', 'for', 'while', 'until', 'do', 'done', 'in', '!', '{', '}', '[[', ']]', 'function', 'time']);
/** Builtins bash has and this shell does not */
const UNSUPPORTED = new Set(['eval', 'exec', 'source', '.', 'trap', 'alias', 'unalias', 'declare', 'typeset', 'readonly', 'shopt', 'getopts', 'wait', 'jobs', 'bg', 'fg', 'disown', 'ulimit', 'umask', 'history', 'fc', 'complete', 'compgen', 'mapfile', 'readarray', 'pushd', 'popd', 'dirs', 'hash', 'enable', 'builtin', 'caller', 'suspend', 'logout', 'times', 'bind']);
const BUILTIN_HELP: Record<string, string> = {
  cd: 'cd [DIR] - change the working folder (- for the previous one)',
  export: 'export [NAME[=VALUE]]... - set variables for the commands run',
  unset: 'unset [-fv] NAME... - remove variables (-v) or functions (-f)',
  set: 'set [-eu] [-o pipefail] - stop at the first failure (-e), on an unset variable (-u)',
  read: 'read [-r] [-d DELIM] [NAME]... - read a line of input into variables',
  exit: 'exit [N] - leave the shell with status N',
  break: 'break [N] - leave a loop',
  continue: 'continue [N] - go on with the next turn of a loop',
  shift: 'shift [N] - drop the first arguments',
  let: 'let EXPR... - evaluate arithmetic',
  local: 'local NAME[=VALUE]... - make variables of the function being run, given back as they were when it returns',
  return: "return [N] - leave a function with status N (the last command's when not given)",
  ':': ': - do nothing, successfully',
  type: 'type NAME... - say what a name is',
  which: 'which NAME... - say where a command is',
  command: 'command [-v] NAME [ARG]... - run a command, or say whether there is one',
  time: "time [-p] [PIPELINE] - run a pipeline or a compound command, then say on stderr how long it took: real is the clock's time, with what a command loads before it starts; user and sys are not known here and printed as - (-p: in POSIX's form, in seconds; else in the form TIMEFORMAT gives, as '%R')",
  help: 'help [NAME] - list the commands, or say what one does',
  env: 'env [NAME=VALUE]... [COMMAND [ARG]...] - print the environment, or run a command with more of it',
  sh: 'sh [-eu] [-o pipefail] {FILE | -c SCRIPT [NAME]} [ARG]... - run a script file, or a line, in a new shell',
  bash: 'bash [-eu] [-o pipefail] {FILE | -c SCRIPT [NAME]} [ARG]... - run a script file, or a line, in a new shell'
};
/**
 * A time in the form of bash's TIMEFORMAT (%R, with its decimals and l for minutes before it), or the character it
 * does not know. The CPU's part (%U, %S, %P) is a -: what runs in workers and in WebAssembly tells no one of it, and a
 * number would be read as measured
 */
function timeText(format: string, ms: number): { text: string } | { wrong: string } {
  let wrong: string | undefined;
  const text = format.replace(/%(?:(%|$)|(\d?)(l?)([RUS])|(P)|\d?l?([^]?))/g, (_, percent?: string, digits?: string, long?: string, what?: string, share?: string, other?: string) => {
    if (percent !== undefined) return '%';
    if (share || (what && what !== 'R')) return '-';
    if (!what) {
      wrong ??= other ?? '';
      return '';
    }
    const places = Math.min(digits ? Number(digits) : 3, 3);
    const s = Math.floor(ms / 1000);
    const fraction = places ? `.${String(ms % 1000).padStart(3, '0').slice(0, places)}` : '';
    return long ? `${Math.floor(s / 60)}m${s % 60}${fraction}s` : `${s}${fraction}`;
  });
  return wrong === undefined ? { text } : { wrong };
}

/** Commands that take --help as text */
const NO_HELP = new Set(['echo', 'printf', 'test', '[', 'true', 'false']);
const DEFAULT_IFS = ' \t\n';
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function makeShell(config: ShellConfig): Shell {
  const table = new Map(config.commands.map((c) => [c.name, c]));
  return { run: (line, o) => new Run(config, table, o).main(line) };
}

class Run {
  private out: Ends;
  private err: Ends;
  private steps = 0;
  private config: ShellConfig;
  private table: Map<string, Command>;
  /** The commands & may follow */
  private background: ReadonlySet<string>;
  private o: RunOptions;
  constructor(config: ShellConfig, table: Map<string, Command>, o: RunOptions) {
    this.config = config;
    this.table = table;
    this.background = new Set(config.commands.flatMap((c) => (c.background ? [c.name] : [])));
    this.o = o;
    // stdout's start shows what it is (a header, the first records) and its end how it ended (a total, a last error);
    // stderr's first error is often the cause, and its last what stopped the line
    const { stdout, stderr } = config.limits;
    this.out = new Ends(Math.ceil((stdout * 2) / 3), Math.floor(stdout / 3));
    this.err = new Ends(Math.ceil(stderr / 3), Math.floor((stderr * 2) / 3));
  }

  async main(line: string): Promise<ShellResult> {
    const vars = new Map<string, Var>();
    for (const [k, v] of Object.entries(this.o.env ?? {})) vars.set(k, { value: v, exported: true });
    vars.set('PWD', { value: this.o.cwd, exported: true });
    const st = newState(vars, 'bash', [], this.o.cwd);
    const told = (to: Sink): Sink => ({ write: (d) => (this.o.onPrint?.(d), to.write(d)) });
    let code: number;
    try {
      code = await this.script(line, st, { stdin: empty(), stdout: told(this.out), stderr: told(this.err), tty: !!this.o.tty });
    } catch (e) {
      // Aborted, it ends as a process killed by SIGTERM does (128 + 15), with what it printed until then
      if (!this.o.signal.aborted) throw e;
      code = 143;
    }
    const out = this.out.result();
    const err = this.err.result();
    return { code, stdout: out.bytes, stderr: err.bytes, cut: { ...(out.gap ? { stdout: out.gap } : {}), ...(err.gap ? { stderr: err.gap } : {}) } };
  }

  /** Runs a line, or a script file's lines (`file`), in `st`, a new shell's: its status */
  private async script(line: string, st: State, io: Io, file = false): Promise<number> {
    const { name } = st;
    let node: Node;
    try {
      node = parse(line, this.background);
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      // Unlike bash, which runs each command as it reads it, this shell reads all of it first
      if (e.unsupported) await io.stderr.write(`${name}: line ${e.line}: ${e.message} (nothing of ${st.depth ? 'this script' : 'the command line'} ran: it is read whole before any of it runs)\n`);
      else {
        // bash quotes the line of a misplaced token
        const at = `${name}: ${file ? '' : '-c: '}line ${e.line}: `;
        const quoted = e.message.startsWith('syntax error near') ? `${at}\`${line.split('\n')[e.line - 1] ?? ''}'\n` : '';
        await io.stderr.write(`${at}${e.message}\n${quoted}`);
      }
      return 2;
    }
    try {
      return await this.exec(node, st, io);
    } catch (e) {
      if (e instanceof Jump && e.kind === 'exit') return e.n;
      if (e instanceof Jump) return st.status;
      if (e instanceof Fatal) return e.code;
      throw e;
    }
  }

  /** Stops when the caller aborts; lets timers run now and then, so an endless loop can be aborted */
  private async tick() {
    if (this.o.signal.aborted) throw this.o.signal.reason ?? new Error('aborted');
    if (++this.steps % 500 === 0) await new Promise((r) => setTimeout(r, 0));
  }

  private async say(io: Io, st: State, message: string) {
    await io.stderr.write(`${st.name}: line ${st.line}: ${message}\n`);
  }

  // ---- Commands ----

  private async exec(n: Node, st: State, io: Io): Promise<number> {
    await this.tick();
    switch (n.t) {
      case 'list': {
        let s = 0;
        for (const item of n.items) s = await this.stmt(item, st, io);
        return s;
      }
      case 'background':
        return this.simple(n.command, st, { ...io, background: true });
      case 'simple':
        return (st.status = await this.simple(n, st, io));
      case 'andor': {
        // Only the last command of && and || stops set -e: the others are conditions
        let ranLast = false;
        st.cond++;
        let s: number;
        try {
          s = await this.exec(n.first, st, io);
        } finally {
          st.cond--;
        }
        for (const [i, { op, node }] of n.rest.entries()) {
          if ((op === '&&') !== (s === 0)) continue;
          const last = i === n.rest.length - 1;
          if (!last) st.cond++;
          try {
            s = await this.exec(node, st, io);
          } finally {
            if (!last) st.cond--;
          }
          ranLast = last;
        }
        st.status = s;
        if (ranLast && s !== 0 && st.errexit && !st.cond) throw new Jump('exit', s);
        return s;
      }
      case 'pipeline':
        return (st.status = await this.pipeline(n, st, io));
      case 'time':
        return (st.status = await this.timed(n, st, io));
      case 'group':
        return this.redirected(n.redirs, st, io, async (rio) => {
          if (!n.subshell) return this.stmt(n.body, st, rio);
          const sub = copy(st);
          try {
            return await this.stmt(n.body, sub, rio);
          } catch (e) {
            if (e instanceof Jump && (e.kind === 'exit' || e.kind === 'return')) return e.n;
            if (e instanceof Fatal) return e.code;
            throw e;
          }
        });
      case 'if':
        return this.redirected(n.redirs, st, io, async (rio) => {
          for (const c of n.clauses) if ((await this.condition(c.cond, st, rio)) === 0) return this.stmt(c.body, st, rio);
          return n.else ? this.stmt(n.else, st, rio) : 0;
        });
      case 'loop':
        return this.redirected(n.redirs, st, io, async (rio) => {
          let s = 0;
          for (;;) {
            await this.tick();
            if (((await this.condition(n.cond, st, rio)) === 0) === n.until) break;
            const r = await this.loopBody(n.body, st, rio);
            if (r === 'break') break;
            if (typeof r === 'number') s = r;
          }
          return s;
        });
      case 'for':
        return this.redirected(n.redirs, st, io, async (rio) => {
          st.line = n.line;
          const items = n.words ? await this.words(n.words, st, rio) : st.args;
          let s = 0;
          for (const item of items) {
            this.setVar(st, n.name, item);
            const r = await this.loopBody(n.body, st, rio);
            if (r === 'break') break;
            if (typeof r === 'number') s = r;
          }
          return s;
        });
      case 'cfor':
        return this.redirected(n.redirs, st, io, async (rio) => {
          st.line = n.line;
          await this.arith(n.init, st, rio);
          let s = 0;
          for (;;) {
            await this.tick();
            if (n.cond.length && !(await this.arith(n.cond, st, rio))) break;
            const r = await this.loopBody(n.body, st, rio);
            if (r === 'break') break;
            if (typeof r === 'number') s = r;
            await this.arith(n.step, st, rio);
          }
          return s;
        });
      case 'case':
        return this.redirected(n.redirs, st, io, async (rio) => {
          const w = await this.string(n.word, st, rio);
          for (const item of n.items)
            for (const p of item.patterns)
              if (patternRe(await this.pattern(p, st, rio)).test(w)) return item.body ? this.stmt(item.body, st, rio) : 0;
          return 0;
        });
      case 'arith':
        return this.redirected(n.redirs, st, io, async (rio) => {
          st.line = n.line;
          return (await this.arith(n.expr, st, rio)) ? 0 : 1;
        });
      case 'cond':
        return this.redirected(n.redirs, st, io, async (rio) => {
          st.line = n.line;
          return (await this.cond(n.expr, st, rio)) ? 0 : 1;
        });
      case 'func':
        st.funcs.set(n.name, n.body);
        return 0;
    }
  }

  /** A command of a list or a body: set -e stops after it fails, outside conditions */
  private async stmt(n: Node, st: State, io: Io): Promise<number> {
    const s = await this.exec(n, st, io);
    st.status = s;
    if (s !== 0 && st.errexit && !st.cond && !(n.t === 'pipeline' && n.bang) && n.t !== 'andor' && n.t !== 'time') throw new Jump('exit', s);
    return s;
  }

  private async condition(n: Node, st: State, io: Io): Promise<number> {
    st.cond++;
    try {
      return await this.exec(n, st, io);
    } finally {
      st.cond--;
    }
  }

  /** A loop's body: 'break', 'continue' or its status */
  private async loopBody(body: Node, st: State, io: Io): Promise<number | 'break' | 'continue'> {
    st.loops++;
    try {
      return await this.stmt(body, st, io);
    } catch (e) {
      if (!(e instanceof Jump) || e.kind === 'exit' || e.kind === 'return') throw e;
      if (e.n > 1) throw new Jump(e.kind, e.n - 1);
      return e.kind;
    } finally {
      st.loops--;
    }
  }

  /** What time stands before, then how long it took, also where that leaves a loop, a function or the shell */
  private async timed({ body, posix }: Node & { t: 'time' }, st: State, io: Io): Promise<number> {
    const from = performance.now();
    let status = 0;
    let left: Jump | Fatal | undefined;
    try {
      if (body) status = await this.stmt(body, st, io);
    } catch (e) {
      if (!(e instanceof Jump || e instanceof Fatal)) throw e;
      left = e;
    }
    const ms = Math.floor(performance.now() - from);
    const said = timeText(posix ? 'real %2R\nuser %2U\nsys %2S' : (this.getVar(st, 'TIMEFORMAT') ?? '\nreal\t%3lR\nuser\t%3lU\nsys\t%3lS'), ms);
    if ('wrong' in said) await this.say(io, st, `TIMEFORMAT: \`${said.wrong}': invalid format character`);
    else if (said.text) await io.stderr.write(`${said.text}\n`);
    if (left) throw left;
    return status;
  }

  private async pipeline(n: Node & { t: 'pipeline' }, st: State, io: Io): Promise<number> {
    const [only] = n.cmds;
    if (n.cmds.length === 1 && only) {
      const s = await this.condition(only, st, io);
      return n.bang ? Number(!s) : s;
    }
    const pipes = n.cmds.slice(1).map(() => new Pipe());
    const statuses = await Promise.all(
      n.cmds.map(async (cmd, i) => {
        const sub = copy(st);
        const into = pipes[i];
        const from = pipes[i - 1];
        const sio: Io = { stdin: from ? from.input : io.stdin, stdout: into ?? io.stdout, stderr: io.stderr, tty: !into && io.tty };
        try {
          return await this.exec(cmd, sub, sio);
        } catch (e) {
          if (e instanceof BrokenPipe) return 141;
          if (e instanceof Jump) return leftWith(e, sub);
          if (e instanceof Fatal) return e.code;
          throw e;
        } finally {
          into?.end();
          from?.close();
        }
      })
    );
    const s = st.pipefail ? (statuses.findLast((x) => x !== 0) ?? 0) : (statuses.at(-1) ?? 0);
    return n.bang ? Number(!s) : s;
  }

  private async simple(n: Node & { t: 'simple' }, st: State, io: Io): Promise<number> {
    st.line = n.line;
    st.subst = 0;
    const argv = await this.words(n.words, st, io);
    const values: [string, string][] = [];
    for (const a of n.assigns) {
      let v = await this.string(a.value, st, io, true);
      if (a.append) v = (this.getVar(st, a.name) ?? '') + v;
      values.push([a.name, v]);
    }
    if (!argv.length) {
      for (const [k, v] of values) this.setVar(st, k, v);
      const subst = st.subst;
      return this.redirected(n.redirs, st, io, async () => subst);
    }
    return this.redirected(n.redirs, st, io, (rio) => this.command(argv, st, rio, values));
  }

  /**
   * Runs a command by name: a function (unless `programs`: as a program runs it, which does not see the shell's
   * functions), a builtin, a command, or says it is not there
   */
  private async command(argv: string[], st: State, io: Io, assigns: [string, string][] = [], programs = false): Promise<number> {
    await this.tick();
    const [name] = argv;
    if (name === undefined) throw new Error('A command to run needs a name');
    const func = programs ? undefined : st.funcs.get(name);
    if (func) return this.call(name, func, argv, st, io, assigns);
    if (isOwnBuiltin(name)) {
      // VAR=x builtin: the variables hold for that builtin only
      const saved = assigns.map(([k]) => [k, st.vars.get(k)] as const);
      for (const [k, v] of assigns) this.setVar(st, k, v, true);
      try {
        return await this.builtin(name, argv, st, io);
      } finally {
        for (const [k, v] of saved) {
          if (v) st.vars.set(k, v);
          else st.vars.delete(k);
        }
      }
    }
    const cmd = this.table.get(name);
    if (cmd) {
      if (argv[1] === '--help' && !cmd.ownHelp && !NO_HELP.has(name)) {
        await io.stdout.write(`Usage: ${cmd.usage}\n${cmd.summary}\n`);
        return 0;
      }
      return this.runCommand(cmd, argv, st, io, assigns);
    }
    if (UNSUPPORTED.has(name)) {
      await this.say(io, st, `not supported in this shell: ${name}`);
      return 2;
    }
    if (name.includes('/')) {
      const s = await this.o.fs.stat(resolvePath(st.cwd, name)).catch(() => null);
      if (s?.kind === 'file') return this.command([...(await this.interpreter(name, st)), ...argv], st, io, assigns, true);
      await this.say(io, st, `${name}: ${s ? 'Is a directory' : 'No such file or directory'}`);
      return s ? 126 : 127;
    }
    await this.say(io, st, `${name}: ${this.config.missing(name) ?? 'command not found'}`);
    return 127;
  }

  /**
   * The command a file run by its path (./x.sh) is given to: the program its #! line names, else bash. Whether it may be
   * run is not asked: files here have no permission to run that could be given
   */
  private async interpreter(name: string, st: State): Promise<string[]> {
    const head = text((await this.o.fs.read(resolvePath(st.cwd, name)).catch(() => new Uint8Array())).subarray(0, 256));
    const [, line = ''] = /^#!(.*)/.exec(head) ?? [];
    const [program = 'bash', ...args] = line.replace(/^\s*\S*\/env\s+(-S\s+)?/, '').split(/\s+/).filter(Boolean);
    return [program.slice(program.lastIndexOf('/') + 1), ...args];
  }

  /** bash and sh: a script file, or the line -c gives, in a new shell that has this one's exported variables */
  private async shell(name: 'sh' | 'bash', args: string[], st: State, io: Io): Promise<number> {
    const sub = newState(st.vars, name, [], st.cwd, st.depth + 1);
    const refuse = async (message: string, code: number, by: string = name) => {
      await io.stderr.write(`${by}: ${message}\n`);
      return code;
    };
    const rest = [...args];
    let inline = false;
    while (rest[0]?.startsWith('-')) {
      const flag = rest.shift() ?? '';
      if (!/^-[ceuo]+$/.test(flag)) return refuse(`not supported in this shell: ${name} ${flag}`, 2);
      inline ||= flag.includes('c');
      const options = flag.replace('c', '');
      const failed = options !== '-' && (await this.set([options, ...(options.includes('o') ? rest.splice(0, 1) : [])], sub, io));
      if (failed) return failed;
    }
    const given = rest.shift();
    if (given === undefined) return inline ? refuse('-c: option requires an argument', 2) : refuse('not supported in this shell: reading the script from standard input (give its file, or the script with -c)', 2);
    if (sub.depth > SHELL_DEPTH) return refuse(`more than ${SHELL_DEPTH} shells, each run by the one before`, 1);
    if (inline) {
      sub.name = rest.shift() ?? name;
      sub.args = rest;
      return this.script(given, sub, io);
    }
    sub.name = given;
    sub.args = rest;
    const path = resolvePath(st.cwd, given);
    let script: string;
    try {
      if ((await this.o.fs.stat(path))?.kind === 'dir') return await refuse(`${given}: Is a directory`, 126, given);
      const bytes = await this.o.fs.read(path);
      if (bytes.subarray(0, 80).includes(0)) return await refuse(`${given}: cannot execute binary file`, 126, given);
      script = text(bytes);
    } catch (e) {
      if (!errno(e)) throw e;
      return refuse(`${given}: ${strerror(e)}`, errno(e) === 'ENOENT' ? 127 : 126);
    }
    this.o.onScript?.([name, ...args], path, script);
    return this.script(script, sub, io, true);
  }

  /**
   * A function's call: its arguments as $1 …, `local` variables given back as they were when it returns, and the
   * variables set before its name holding (exported) only while it runs, as bash does
   */
  private async call(name: string, body: Node, argv: string[], st: State, io: Io, assigns: [string, string][]): Promise<number> {
    const nest = Number(this.getVar(st, 'FUNCNEST'));
    const limit = Number.isInteger(nest) && nest > 0 ? Math.min(nest, FUNC_DEPTH) : FUNC_DEPTH;
    if (st.frames.length >= limit) {
      await this.say(io, st, `${name}: maximum function nesting level exceeded (${limit})`);
      throw new TooDeep();
    }
    const saved = { args: st.args, loops: st.loops, vars: assigns.map(([k]) => [k, st.vars.get(k)] as const) };
    for (const [k, v] of assigns) this.setVar(st, k, v, true);
    const frame = new Map<string, Var | undefined>();
    st.frames.push(frame);
    st.args = argv.slice(1);
    // A loop around the call is not the function's: break and continue there do not leave it
    st.loops = 0;
    try {
      return await this.stmt(body, st, io);
    } catch (e) {
      if (e instanceof Jump && e.kind === 'return') return e.n;
      // Past the limit, bash leaves every function call and goes on after the outermost, which gives 1
      if (e instanceof TooDeep && st.frames.length === 1) return 1;
      throw e;
    } finally {
      st.frames.pop();
      for (const [k, v] of [...frame, ...saved.vars]) {
        if (v) st.vars.set(k, v);
        else st.vars.delete(k);
      }
      st.args = saved.args;
      st.loops = saved.loops;
    }
  }

  private env(st: State, assigns: [string, string][] = []): Map<string, string> {
    const env = new Map<string, string>();
    for (const [k, v] of st.vars) if (v.exported) env.set(k, v.value);
    for (const [k, v] of assigns) env.set(k, v);
    return env;
  }

  private async runCommand(cmd: Command, argv: string[], st: State, io: Io, assigns: [string, string][]): Promise<number> {
    const ctx: CommandContext = {
      argv,
      cwd: st.cwd,
      env: this.env(st, assigns),
      fs: this.o.fs,
      stdin: io.stdin,
      stdout: io.stdout,
      stderr: io.stderr,
      tty: io.tty,
      signal: this.o.signal,
      maxBuffer: this.config.limits.buffer,
      exec: (a, o) => this.command(a, copy(st), { ...io, tty: false, background: undefined, ...o }, [], true)
    };
    try {
      return await (io.background && cmd.background ? cmd.background(ctx) : cmd.run(ctx));
    } catch (e) {
      if (e instanceof BrokenPipe || e instanceof Jump || e instanceof Fatal) throw e;
      if (e instanceof TooBig) {
        await io.stderr.write(`${argv[0]}: memory exhausted\n`);
        return 1;
      }
      if (this.o.signal.aborted) throw e;
      if (errno(e)) {
        await io.stderr.write(`${argv[0]}: ${strerror(e)}\n`);
        return 1;
      }
      throw e;
    }
  }

  // ---- Redirections ----

  private async redirected(redirs: Redir[], st: State, io: Io, run: (io: Io) => Promise<number>): Promise<number> {
    if (!redirs.length) return run(io);
    const fds: [Source, Sink, Sink] = [io.stdin, io.stdout, io.stderr];
    let tty = io.tty;
    const files: { path: string; sink: Collector; append: boolean }[] = [];
    const nul: Sink = { write: async () => {} };
    for (const r of redirs) {
      if (r.op === '<<' || r.op === '<<<') {
        const body = await this.string(r.target, st, io);
        fds[0] = fromBytes(new TextEncoder().encode(r.op === '<<<' ? `${body}\n` : body));
        continue;
      }
      const target = await this.redirTarget(r.target, st, io);
      if (target === null) return 1;
      if (r.op === '>&' || r.op === '<&') {
        if (/^[0-9]+$/.test(target)) {
          const from = Number(target);
          if (r.op === '<&') continue;
          if (from === 0) continue;
          // The parser takes no descriptor past 2, nor 0 to write to
          fds[r.fd === 2 ? 2 : 1] = fds[from === 2 ? 2 : 1];
          if (r.fd === 1) tty = tty && from === 1;
          continue;
        }
      }
      if (r.op === '<') {
        if (target === '/dev/null') {
          fds[0] = empty();
          continue;
        }
        try {
          const path = resolvePath(st.cwd, target);
          const s = await this.o.fs.stat(path);
          if (!s) throw Object.assign(new Error(), { code: 'ENOENT' });
          if (s.kind === 'dir') throw Object.assign(new Error(), { code: 'EISDIR' });
          fds[0] = fromBytes(await this.o.fs.read(path));
        } catch (e) {
          await this.say(io, st, `${target}: ${strerror(e)}`);
          return 1;
        }
        continue;
      }
      // > >> >& &> &>>
      let sink: Sink;
      if (target === '/dev/null') sink = nul;
      else if (target === '/dev/stdout') sink = io.stdout;
      else if (target === '/dev/stderr') sink = io.stderr;
      else {
        const path = resolvePath(st.cwd, target);
        const append = r.op === '>>';
        try {
          const s = await this.o.fs.stat(path);
          if (s?.kind === 'dir' || target.endsWith('/')) throw Object.assign(new Error(), { code: 'EISDIR' });
          // > empties the file when it opens it, before the command runs (cat a > a leaves it empty)
          if (!append || !s) await this.o.fs.write(path, new Uint8Array(), { append });
        } catch (e) {
          await this.say(io, st, `${target}: ${strerror(e)}`);
          return 1;
        }
        const sink2 = files.find((f) => f.path === path)?.sink ?? new Collector(this.config.limits.buffer);
        files.push({ path, sink: sink2, append });
        sink = sink2;
      }
      if (r.fd === -1 || r.op === '>&') {
        fds[1] = sink;
        fds[2] = sink;
        tty = false;
      } else {
        fds[r.fd === 2 ? 2 : 1] = sink;
        if (r.fd === 1) tty = false;
      }
    }
    let code: number;
    let refused = false;
    try {
      code = await run({ stdin: fds[0], stdout: fds[1], stderr: fds[2], tty });
    } catch (e) {
      if (!(e instanceof TooBig)) throw e;
      await this.say(io, st, 'write error: File too large');
      code = 1;
    } finally {
      const done = new Set<Collector>();
      for (const f of files) {
        if (done.has(f.sink)) continue;
        done.add(f.sink);
        const data = f.sink.bytes();
        try {
          if (data.length) await this.o.fs.write(f.path, data, { append: f.append });
        } catch (e) {
          await this.say(io, st, `${f.path}: ${strerror(e)}`);
          refused = true;
        }
      }
    }
    return refused ? 1 : code;
  }

  /** A redirection's file: one word after expansion, else "ambiguous redirect" (null, printed) */
  private async redirTarget(w: Word, st: State, io: Io): Promise<string | null> {
    const fields = await this.words([w], st, io);
    const [field, ...more] = fields;
    if (field === undefined || more.length) {
      await this.say(io, st, `${this.source(w)}: ambiguous redirect`);
      return null;
    }
    return field;
  }

  /** The word as it was written, for messages */
  private source(w: Word): string {
    return w.map((p) => (p.k === 'lit' || p.k === 'q' ? p.v : p.k === 'param' ? `$${p.op ? `{${p.name}}` : p.name}` : p.k === 'dq' ? `"${this.source(p.parts)}"` : '$(…)')).join('');
  }

  // ---- Builtins ----

  private async builtin(name: (typeof BUILTINS)[number], argv: string[], st: State, io: Io): Promise<number> {
    const args = argv.slice(1);
    const err = async (m: string, code = 1) => {
      await this.say(io, st, `${name}: ${m}`);
      return code;
    };
    switch (name) {
      case ':':
        return 0;
      case 'cd': {
        let to = args[0] ?? this.getVar(st, 'HOME');
        if (to === undefined) return err('HOME not set');
        if (args.length > 1) return err('too many arguments');
        if (to === '-') {
          to = this.getVar(st, 'OLDPWD') ?? '';
          if (!to) return err('OLDPWD not set');
          await io.stdout.write(`${to}\n`);
        }
        const path = resolvePath(st.cwd, to);
        try {
          const s = await this.o.fs.stat(path);
          if (!s) throw Object.assign(new Error(), { code: 'ENOENT' });
          if (s.kind !== 'dir') throw Object.assign(new Error(), { code: 'ENOTDIR' });
        } catch (e) {
          return err(`${to}: ${strerror(e)}`);
        }
        this.setVar(st, 'OLDPWD', st.cwd, true);
        st.cwd = path;
        this.setVar(st, 'PWD', path, true);
        return 0;
      }
      case 'local':
        return this.local(args, st, io);
      case 'export': {
        if (!args.length || args[0] === '-p') {
          for (const [k, v] of [...st.vars].sort(([a], [b]) => cmp(a, b))) if (v.exported) await io.stdout.write(`declare -x ${k}="${v.value.replace(/["\\$`]/g, '\\$&')}"\n`);
          return 0;
        }
        let code = 0;
        for (const a of args) {
          const [, k, v] = /^([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/s.exec(a) ?? [];
          if (k === undefined) {
            code = await err(`\`${a}': not a valid identifier`);
            continue;
          }
          this.setVar(st, k, v ?? this.getVar(st, k) ?? '', true);
          if (v === undefined && !st.vars.has(k)) st.vars.set(k, { value: '', exported: true });
        }
        return code;
      }
      case 'unset': {
        // -f: functions; -v: variables; neither: the variable, else the function of that name
        const what = args.find((a) => a === '-f' || a === '-v');
        for (const a of args) {
          if (a.startsWith('-')) continue;
          if (what === '-f') st.funcs.delete(a);
          else if (st.vars.has(a) || what === '-v') st.vars.delete(a);
          else st.funcs.delete(a);
        }
        return 0;
      }
      case 'set':
        return this.set(args, st, io);
      case 'read':
        return this.read(args, st, io);
      case 'exit': {
        const n = args.length ? Number(args[0]) : st.status;
        if (!Number.isInteger(n)) {
          await err(`${args[0]}: numeric argument required`);
          throw new Jump('exit', 2);
        }
        throw new Jump('exit', ((n % 256) + 256) % 256);
      }
      case 'break':
      case 'continue': {
        if (!st.loops) {
          await err("only meaningful in a `for', `while', or `until' loop");
          return 0;
        }
        const n = args.length ? Number(args[0]) : 1;
        if (!Number.isInteger(n) || n < 1) return err(`${args[0]}: loop count out of range`);
        throw new Jump(name, Math.min(n, st.loops));
      }
      case 'shift': {
        const n = args.length ? Number(args[0]) : 1;
        if (!Number.isInteger(n) || n < 0 || n > st.args.length) return 1;
        st.args.splice(0, n);
        return 0;
      }
      case 'let': {
        if (!args.length) return err('expression expected');
        let v = 0;
        for (const a of args) {
          const r = await this.evalArith(a, st, io);
          if (r === null) return 1;
          v = r;
        }
        return v ? 0 : 1;
      }
      case 'return': {
        if (!st.frames.length) return err("can only `return' from a function or sourced script", 2);
        const [a] = args;
        if (a !== undefined && !/^[-+]?[0-9]+$/.test(a)) {
          await err(`${a}: numeric argument required`);
          throw new Jump('return', 2);
        }
        const n = a === undefined ? st.status : Number(a);
        throw new Jump('return', ((n % 256) + 256) % 256);
      }
      case 'type':
      case 'which':
      case 'command':
        return this.lookup(name, args, st, io);
      case 'help':
        return this.help(args, io);
      case 'env': {
        const assigns: [string, string][] = [];
        for (const a of args) {
          const eq = a.indexOf('=');
          if (eq <= 0) break;
          assigns.push([a.slice(0, eq), a.slice(eq + 1)]);
        }
        const cmd = args.slice(assigns.length);
        const [first] = cmd;
        if (first?.startsWith('-')) return err(`invalid option -- '${first.slice(1)}'`, 125);
        if (first !== undefined) return this.command(cmd, copy(st), io, assigns, true);
        for (const [k, v] of this.env(st, assigns)) await io.stdout.write(`${k}=${v}\n`);
        return 0;
      }
      case 'sh':
      case 'bash':
        return this.shell(name, args, st, io);
    }
  }

  /** local: variables of the function being run, which its frame gives back as they were when it returns */
  private async local(args: string[], st: State, io: Io): Promise<number> {
    const frame = st.frames.at(-1);
    if (!frame) {
      await this.say(io, st, 'local: can only be used in a function');
      return 1;
    }
    let code = 0;
    for (const a of args) {
      if (a.startsWith('-')) {
        await this.say(io, st, `local: not supported in this shell: ${a}`);
        return 2;
      }
      const [, k, v] = /^([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/s.exec(a) ?? [];
      if (k === undefined) {
        await this.say(io, st, `local: \`${a}': not a valid identifier`);
        code = 1;
        continue;
      }
      const outer = st.vars.get(k);
      if (!frame.has(k)) frame.set(k, outer);
      // Unset until given a value; exported as the variable it hides was
      if (v === undefined) st.vars.delete(k);
      else st.vars.set(k, { value: v, exported: outer?.exported ?? false });
    }
    return code;
  }

  private async set(args: string[], st: State, io: Io): Promise<number> {
    if (!args.length) {
      for (const [k, v] of [...st.vars].sort(([a], [b]) => cmp(a, b))) await io.stdout.write(`${k}=${/^[\w./:-]*$/.test(v.value) ? v.value : `'${v.value.replace(/'/g, "'\\''")}'`}\n`);
      return 0;
    }
    const rest = args.values();
    for (const a of rest) {
      if (a === '--') {
        st.args = [...rest];
        return 0;
      }
      const on = a.charAt(0) === '-';
      if (!/^[-+][a-zA-Z]+$/.test(a)) {
        await this.say(io, st, `set: ${a}: invalid option`);
        return 2;
      }
      for (const c of a.slice(1)) {
        if (c === 'e') st.errexit = on;
        else if (c === 'u') st.nounset = on;
        else if (c === 'o') {
          const opt = rest.next().value;
          if (opt === 'pipefail') st.pipefail = on;
          else if (opt === 'errexit') st.errexit = on;
          else if (opt === 'nounset') st.nounset = on;
          else {
            await this.say(io, st, `set: not supported in this shell: -o ${opt ?? ''}`.trimEnd());
            return 2;
          }
        } else {
          await this.say(io, st, `set: not supported in this shell: ${a.charAt(0)}${c}`);
          return 2;
        }
      }
    }
    return 0;
  }

  private async read(args: string[], st: State, io: Io): Promise<number> {
    let raw = false;
    let delim = '\n';
    const names: string[] = [];
    const rest = args.values();
    for (const a of rest) {
      if (a === '-r') raw = true;
      else if (a === '-d') delim = rest.next().value ?? '';
      else if (a === '-p') rest.next();
      else if (a === '-s' || a === '-e') continue;
      else if (a.startsWith('-')) {
        await this.say(io, st, `read: not supported in this shell: ${a}`);
        return 2;
      } else names.push(a);
    }
    let line = '';
    let ended = false;
    for (;;) {
      const r = await readLine(io.stdin, delim ? delim.charCodeAt(0) : 0);
      if (!r) break;
      ended = r.ended;
      if (!raw && r.line.endsWith('\\') && r.ended) {
        line += r.line.slice(0, -1);
        continue;
      }
      line += r.line;
      break;
    }
    if (!raw) line = line.replace(/\\(.)/g, '$1');
    const ifs = this.getVar(st, 'IFS') ?? DEFAULT_IFS;
    if (!names.length) {
      this.setVar(st, 'REPLY', line);
      return ended ? 0 : 1;
    }
    const ws = [...ifs].filter((c) => ' \t\n'.includes(c)).join('');
    const isWs = (c: string) => ws.includes(c);
    const isIfs = (c: string) => ifs.includes(c);
    let i = 0;
    const skipWs = () => {
      while (i < line.length && isWs(line.charAt(i))) i++;
    };
    skipWs();
    for (const [n, name] of names.entries()) {
      if (n === names.length - 1) {
        let end = line.length;
        while (end > i && isWs(line.charAt(end - 1))) end--;
        this.setVar(st, name, line.slice(i, end));
        break;
      }
      const start = i;
      while (i < line.length && !isIfs(line.charAt(i))) i++;
      this.setVar(st, name, line.slice(start, i));
      skipWs();
      if (i < line.length && isIfs(line.charAt(i)) && !isWs(line.charAt(i))) {
        i++;
        skipWs();
      }
    }
    return ended ? 0 : 1;
  }

  private async lookup(name: 'type' | 'which' | 'command', args: string[], st: State, io: Io): Promise<number> {
    if (name === 'command') {
      if (args[0] !== '-v' && args[0] !== '-V') return args.length ? this.command(args, st, io, [], true) : 0;
      args = args.slice(1);
    }
    let code = 0;
    for (const a of args) {
      if (a.startsWith('-')) continue;
      const isCommand = this.table.has(a) || EXTERNAL.has(a);
      const isBuiltin = BASH_BUILTINS.has(a) && (isOwnBuiltin(a) || this.table.has(a));
      const isFunc = st.funcs.has(a);
      let line: string | undefined;
      if (name === 'which') line = isCommand ? `/bin/${a}` : undefined;
      else if (name === 'command') line = isFunc || isBuiltin || KEYWORDS.has(a) ? a : isCommand ? `/bin/${a}` : undefined;
      else line = KEYWORDS.has(a) ? `${a} is a shell keyword` : isFunc ? `${a} is a function` : isBuiltin ? `${a} is a shell builtin` : isCommand ? `${a} is /bin/${a}` : undefined;
      if (line) await io.stdout.write(`${line}\n`);
      else {
        if (name === 'type') await this.say(io, st, `type: ${a}: not found`);
        code = 1;
      }
    }
    return code;
  }

  private async help(args: string[], io: Io): Promise<number> {
    const entries = new Map<string, string>(Object.entries(BUILTIN_HELP));
    for (const c of this.table.values()) entries.set(c.name, `${c.usage} - ${c.summary}`);
    if (args.length) {
      let code = 0;
      for (const a of args) {
        const e = entries.get(a);
        if (e) await io.stdout.write(`${e}\n`);
        else {
          await io.stderr.write(`bash: help: no help topics match \`${a}'.\n`);
          code = 1;
        }
      }
      return code;
    }
    await io.stdout.write(`The commands of this shell (bash syntax; no others are installed). 'help NAME' or 'NAME --help' for one:\n`);
    for (const [n, e] of [...entries].sort(([a], [b]) => cmp(a, b))) {
      await io.stdout.write(`  ${n.padEnd(10)} ${e.slice(e.indexOf(' - ') + 3)}\n`);
    }
    return 0;
  }

  // ---- Variables ----

  private getVar(st: State, name: string): string | undefined {
    return st.vars.get(name)?.value;
  }

  private setVar(st: State, name: string, value: string, exported?: boolean) {
    const v = st.vars.get(name);
    st.vars.set(name, { value, exported: exported ?? v?.exported ?? false });
  }

  private arithVars(st: State): ArithVars {
    return { get: (n) => this.getVar(st, n), set: (n, v) => this.setVar(st, n, v) };
  }

  private async evalArith(src: string, st: State, io: Io): Promise<number | null> {
    try {
      return arith(src, this.arithVars(st));
    } catch (e) {
      if (!(e instanceof ArithError)) throw e;
      await this.say(io, st, `${src.trim()}: ${e.message}`);
      return null;
    }
  }

  /** $((…)) and ((…)): a failed expression stops the command (in a script, bash goes on with the next) */
  private async arith(w: Word, st: State, io: Io): Promise<number> {
    const v = await this.evalArith(await this.string(w, st, io), st, io);
    if (v === null) throw new Fatal(1);
    return v;
  }

  // ---- [[ … ]] ----

  private async cond(c: Cond, st: State, io: Io): Promise<boolean> {
    switch (c.t) {
      case 'and':
        return (await this.cond(c.a, st, io)) && this.cond(c.b, st, io);
      case 'or':
        return (await this.cond(c.a, st, io)) || this.cond(c.b, st, io);
      case 'not':
        return !(await this.cond(c.a, st, io));
      case 'word':
        return (await this.string(c.w, st, io)) !== '';
      case 'unary': {
        const v = await this.string(c.w, st, io);
        if (c.op === '-n') return v !== '';
        if (c.op === '-z') return v === '';
        if (c.op === '-v') return st.vars.has(v);
        const s = await this.o.fs.stat(resolvePath(st.cwd, v)).catch(() => null);
        return fileTest(c.op, s);
      }
      case 'binary': {
        const l = await this.string(c.l, st, io);
        if (c.op === '==' || c.op === '=' || c.op === '!=') {
          const m = patternRe(await this.pattern(c.r, st, io)).test(l);
          return c.op === '!=' ? !m : m;
        }
        if (c.op === '=~') {
          const src = await this.regexOf(c.r, st, io);
          let re: RegExp;
          try {
            re = new RegExp(regexSource(src, true));
          } catch {
            return false;
          }
          return re.test(l);
        }
        const r = await this.string(c.r, st, io);
        if (c.op === '<') return l < r;
        if (c.op === '>') return l > r;
        if (c.op === '-nt' || c.op === '-ot' || c.op === '-ef') {
          const [a, b] = await Promise.all([l, r].map((p) => this.o.fs.stat(resolvePath(st.cwd, p)).catch(() => null)));
          if (c.op === '-ef') return !!a && !!b && resolvePath(st.cwd, l) === resolvePath(st.cwd, r);
          if (!a || !b) return c.op === '-nt' ? !!a : !!b;
          return c.op === '-nt' ? a.mtime > b.mtime : a.mtime < b.mtime;
        }
        const x = arith(l, this.arithVars(st));
        const y = arith(r, this.arithVars(st));
        return intTest(c.op, x, y);
      }
    }
  }

  /** The right side of =~: quoted parts match as they are */
  private async regexOf(w: Word, st: State, io: Io): Promise<string> {
    let out = '';
    for (const p of w) {
      const s = (await this.segs([p], st, io, false)).map((x) => x.s).join('');
      out += p.k === 'lit' ? s : s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    }
    return out;
  }

  // ---- Expansion ----

  /** Words expanded to fields: braces, ~, parameters, commands, arithmetic, splitting, globs */
  async words(words: Word[], st: State, io: Io): Promise<string[]> {
    const out: string[] = [];
    for (const w of words)
      for (const b of braces(w)) {
        const segs = await this.segs(tilde(b, this.getVar(st, 'HOME')), st, io, false);
        for (const field of this.split(segs, st)) {
          const pattern = field.map((s) => (s.q ? quotePattern(s.s) : s.s)).join('');
          const plain = field.map((s) => s.s).join('');
          if (field.some((s) => !s.q && hasGlob(s.s))) {
            const found = await this.glob(pattern, st);
            if (found.length) {
              out.push(...found);
              continue;
            }
          }
          out.push(plain);
        }
      }
    return out;
  }

  /** A word expanded to one text (no splitting or globs): assignments, case, here-documents */
  async string(w: Word, st: State, io: Io, assignment = false): Promise<string> {
    const segs = await this.segs(assignment ? tilde(w, this.getVar(st, 'HOME')) : w, st, io, false);
    return segs.map((s) => (s.brk ? ' ' : s.s)).join('');
  }

  /** A word as a shell pattern: what was quoted matches as it is */
  async pattern(w: Word, st: State, io: Io): Promise<string> {
    const segs = await this.segs(w, st, io, false);
    return segs.map((s) => (s.q ? quotePattern(s.s) : s.s)).join('');
  }

  private async segs(parts: Part[], st: State, io: Io, inDq: boolean): Promise<Seg[]> {
    const out: Seg[] = [];
    for (const p of parts) {
      switch (p.k) {
        case 'lit':
          out.push({ s: p.v, q: inDq, x: false });
          break;
        case 'q':
          out.push({ s: p.v, q: true, x: false });
          break;
        case 'dq': {
          const [only] = p.parts;
          if (p.parts.length === 1 && only?.k === 'param' && only.name === '@' && !only.op) {
            if (!st.args.length) out.push({ s: '', q: false, x: true });
            st.args.forEach((a, i) => out.push(...(i ? [{ s: '', q: true, x: false, brk: true }] : []), { s: a, q: true, x: false }));
            break;
          }
          const inner = await this.segs(p.parts, st, io, true);
          out.push(...(inner.length ? inner : [{ s: '', q: true, x: false }]));
          break;
        }
        case 'param':
          out.push({ s: await this.param(p, st, io), q: inDq, x: !inDq });
          break;
        case 'cmd':
          out.push({ s: await this.substitute(p.body, st, io), q: inDq, x: !inDq });
          break;
        case 'arith':
          out.push({ s: String(await this.arith(p.expr, st, io)), q: inDq, x: !inDq });
          break;
      }
    }
    return out;
  }

  /** $(…): its output without the newlines at its end; $(< file) is the file's text */
  private async substitute(body: Node, st: State, io: Io): Promise<string> {
    if (body.t === 'simple' && !body.words.length && !body.assigns.length && body.redirs.length === 1 && body.redirs[0]?.op === '<') body = { ...body, words: [[{ k: 'lit', v: 'cat' }]] };
    const sub = copy(st);
    sub.cond = 0;
    sub.loops = 0;
    const out = new Collector(this.config.limits.buffer);
    let s: number;
    try {
      s = await this.exec(body, sub, { ...io, stdout: out, tty: false });
    } catch (e) {
      if (e instanceof Jump) s = leftWith(e, sub);
      else if (e instanceof Fatal) s = e.code;
      else if (e instanceof TooBig) {
        await this.say(io, st, 'command substitution: output too large');
        throw new Fatal(1);
      } else throw e;
    }
    st.subst = s;
    return text(out.bytes()).replace(/\n+$/, '');
  }

  private async param(p: Part & { k: 'param' }, st: State, io: Io): Promise<string> {
    const { name } = p;
    let value: string | undefined;
    if (name === '?') value = String(st.status);
    else if (name === '#') value = String(st.args.length);
    else if (name === '@' || name === '*') value = st.args.join(' ');
    else if (name === '$') value = '1';
    else if (name === '-') value = `${st.errexit ? 'e' : ''}${st.nounset ? 'u' : ''}hB`;
    else if (name === '0') value = st.name;
    else if (/^[0-9]+$/.test(name)) value = st.args[Number(name) - 1];
    else value = this.getVar(st, name);
    if (!('word' in p)) {
      if (p.op === 'length') return String([...(value ?? '')].length);
      if (value === undefined && st.nounset && !'@*'.includes(name)) {
        await this.say(io, st, `${name}: unbound variable`);
        throw new Fatal(127);
      }
      return value ?? '';
    }
    const { op, word } = p;
    // The ops with a ':' take an empty value as unset
    const colon = op.startsWith(':');
    switch (op) {
      case ':-':
      case '-':
        return value === undefined || (colon && value === '') ? this.string(word, st, io) : value;
      case ':=':
      case '=':
        if (value === undefined || (colon && value === '')) {
          const v = await this.string(word, st, io);
          this.setVar(st, name, v);
          return v;
        }
        return value;
      case ':+':
      case '+':
        return value === undefined || (colon && value === '') ? '' : this.string(word, st, io);
      case ':?':
      case '?':
        if (value === undefined || (colon && value === '')) {
          await this.say(io, st, `${name}: ${(await this.string(word, st, io)) || 'parameter null or not set'}`);
          throw new Fatal(127);
        }
        return value;
      case '#':
      case '##':
      case '%':
      case '%%': {
        const v = value ?? '';
        const re = patternRe(await this.pattern(word, st, io));
        const long = op.length === 2;
        if (op[0] === '#') {
          for (let i = long ? v.length : 0; long ? i >= 0 : i <= v.length; i += long ? -1 : 1) if (re.test(v.slice(0, i))) return v.slice(i);
        } else {
          for (let i = long ? 0 : v.length; long ? i <= v.length : i >= 0; i += long ? 1 : -1) if (re.test(v.slice(i))) return v.slice(0, i);
        }
        return v;
      }
      case '/':
      case '//':
      case '/#':
      case '/%': {
        const v = value ?? '';
        const pat = await this.pattern(word, st, io);
        if (!pat) return v;
        const rep = p.word2 ? await this.string(p.word2, st, io) : '';
        const src = patternSource(pat);
        const re = new RegExp(op === '/#' ? `^(?:${src})` : op === '/%' ? `(?:${src})$` : src, op === '//' ? 'g' : '');
        return v.replace(re, () => rep);
      }
      case '^^':
        return (value ?? '').toUpperCase();
      case ',,':
        return (value ?? '').toLowerCase();
      case '^':
        return (value ?? '').charAt(0).toUpperCase() + (value ?? '').slice(1);
      case ',':
        return (value ?? '').charAt(0).toLowerCase() + (value ?? '').slice(1);
      case ':': {
        const v = [...(value ?? '')];
        let off = await this.arith(word, st, io);
        if (off < 0) off = Math.max(0, v.length + off);
        if (!p.word2) return v.slice(off).join('');
        let len = await this.arith(p.word2, st, io);
        if (len < 0) len = Math.max(0, v.length - off + len);
        return v.slice(off, off + len).join('');
      }
    }
  }

  /** Fields from segments: the unquoted results of expansions split at $IFS; empty unquoted fields dropped */
  private split(segs: Seg[], st: State): Seg[][] {
    const ifs = this.getVar(st, 'IFS') ?? DEFAULT_IFS;
    const fields: Seg[][] = [];
    let cur: Seg[] = [];
    // Whether the field has something that keeps it even when empty: a quoted part or literal text
    let keep = false;
    const end = () => {
      if (keep || cur.some((s) => s.s)) fields.push(cur);
      cur = [];
      keep = false;
    };
    for (const s of segs) {
      if (s.brk) {
        end();
        continue;
      }
      if (!s.x || !ifs) {
        cur.push(s);
        if (s.q || s.s) keep = true;
        continue;
      }
      let piece = '';
      for (let i = 0; i < s.s.length; i++) {
        const c = s.s.charAt(i);
        if (!ifs.includes(c)) {
          piece += c;
          continue;
        }
        if (piece) cur.push({ s: piece, q: false, x: true });
        piece = '';
        const white = ' \t\n'.includes(c);
        if (white) {
          if (cur.length) end();
          continue;
        }
        // A non-blank separator ends a field, empty or not
        keep = true;
        end();
      }
      if (piece) cur.push({ s: piece, q: false, x: true });
    }
    if (cur.length) end();
    return fields;
  }

  /** The paths a pattern matches (sorted), as it names them; none: [] */
  private async glob(pattern: string, st: State): Promise<string[]> {
    const absolute = pattern.startsWith('/');
    // An absolute pattern's first part is the '' before its leading '/'
    const parts = pattern.split('/').slice(absolute ? 1 : 0);
    let found: string[] = [absolute ? '/' : ''];
    const join = (p: string, n: string) => (p === '' ? n : p.endsWith('/') ? p + n : `${p}/${n}`);
    for (const [i, part] of parts.entries()) {
      if (part === '') {
        if (i === parts.length - 1) {
          const dirs: string[] = [];
          for (const p of found) if ((await this.o.fs.stat(resolvePath(st.cwd, p)).catch(() => null))?.kind === 'dir') dirs.push(`${p}/`);
          found = dirs;
        }
        continue;
      }
      if (!hasGlob(part)) {
        found = found.map((p) => join(p, part.replace(/\\(.)/g, '$1')));
        continue;
      }
      const re = patternRe(part);
      const next: string[] = [];
      for (const p of found) {
        let entries: { name: string }[];
        try {
          const dir = resolvePath(st.cwd, p || '.');
          if ((await this.o.fs.stat(dir))?.kind !== 'dir') continue;
          entries = await this.o.fs.readdir(dir);
        } catch {
          continue;
        }
        for (const { name } of entries) if ((!name.startsWith('.') || part.startsWith('.') || part.startsWith('\\.')) && re.test(name)) next.push(join(p, name));
      }
      found = next.sort(cmp);
      if (!found.length) return [];
    }
    const out: string[] = [];
    for (const p of found) if (await this.o.fs.stat(resolvePath(st.cwd, p)).catch(() => null)) out.push(p);
    return out;
  }
}

/** ~ at the start of a word (alone or before /) as $HOME */
function tilde(w: Word, home: string | undefined): Word {
  const first = w[0];
  if (home === undefined || first?.k !== 'lit' || !/^~(\/|$)/.test(first.v) || (first.v === '~' && w.length > 1)) return w;
  return [{ k: 'q', v: home }, ...(first.v.length > 1 ? [{ k: 'lit' as const, v: first.v.slice(1) }] : []), ...w.slice(1)];
}

/** Brace expansion: {a,b} and {1..5} in the unquoted text of a word, into words */
function braces(w: Word): Word[] {
  // A word as atoms: each character of unquoted text, and each other part whole
  type Atom = string | Part;
  const atoms = w.flatMap((p): Atom[] => (p.k === 'lit' ? [...p.v] : [p]));
  if (!atoms.includes('{')) return [w];
  const expand = (a: Atom[]): Atom[][] => {
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== '{' || (i > 0 && a[i - 1] === '$')) continue;
      let depth = 0;
      const commas: number[] = [];
      let close = -1;
      for (let j = i + 1; j < a.length; j++) {
        if (a[j] === '{') depth++;
        else if (a[j] === '}') {
          if (depth === 0) {
            close = j;
            break;
          }
          depth--;
        } else if (a[j] === ',' && depth === 0) commas.push(j);
      }
      if (close < 0) return [a];
      const pre = a.slice(0, i);
      const post = a.slice(close + 1);
      let alts: Atom[][];
      if (commas.length) {
        alts = [];
        let from = i + 1;
        for (const c of [...commas, close]) {
          alts.push(a.slice(from, c));
          from = c + 1;
        }
      } else {
        const inner = a.slice(i + 1, close);
        const seq = inner.every((x) => typeof x === 'string') ? sequence(inner.join('')) : null;
        if (!seq) {
          // Not an expansion: keep the brace and look further on
          const rest = expand(a.slice(i + 1));
          return rest.map((r) => [...a.slice(0, i + 1), ...r]);
        }
        alts = seq.map((s) => [...s]);
      }
      return alts.flatMap((alt) => expand([...pre, ...alt, ...post]));
    }
    return [a];
  };
  return expand(atoms).map((a) => {
    const out: Word = [];
    for (const x of a) {
      const last = out.at(-1);
      if (typeof x !== 'string') out.push(x);
      else if (last?.k === 'lit') last.v += x;
      else out.push({ k: 'lit', v: x });
    }
    return out;
  });
}

/** {1..10}, {01..10}, {1..10..2}, {a..e} */
function sequence(s: string): string[] | null {
  const [, from, to, by] = /^(-?[0-9]+)\.\.(-?[0-9]+)(?:\.\.(-?[0-9]+))?$/.exec(s) ?? [];
  if (from !== undefined && to !== undefined) {
    const [a, b] = [Number(from), Number(to)];
    const step = Math.abs(Number(by ?? 1)) || 1;
    const width = /^-?0[0-9]/.test(from) || /^-?0[0-9]/.test(to) ? Math.max(from.length, to.length) : 0;
    const out: string[] = [];
    for (let v = a; a <= b ? v <= b : v >= b; v += a <= b ? step : -step) out.push(width ? (v < 0 ? `-${String(-v).padStart(width - 1, '0')}` : String(v).padStart(width, '0')) : String(v));
    return out;
  }
  const [, first, last, chBy] = /^([A-Za-z])\.\.([A-Za-z])(?:\.\.(-?[0-9]+))?$/.exec(s) ?? [];
  if (first !== undefined && last !== undefined) {
    const [a, b] = [first.charCodeAt(0), last.charCodeAt(0)];
    const step = Math.abs(Number(chBy ?? 1)) || 1;
    const out: string[] = [];
    for (let v = a; a <= b ? v <= b : v >= b; v += a <= b ? step : -step) out.push(String.fromCharCode(v));
    return out;
  }
  return null;
}

