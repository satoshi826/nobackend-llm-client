// Commands that find: grep, find, xargs.
import { baseName, errno, fail, joinPath, opts, resolvePath, statOf, strerror } from '../args';
import { empty, readAll, splitLines, text } from '../io';
import { patternRe, regexSource } from '../pattern';
import type { Command, ShellStat } from '../types';
import { readInput } from './text';

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** grep's and sed's patterns as one JavaScript regular expression */
export function compile(patterns: string[], o: { fixed?: boolean; extended?: boolean; perl?: boolean; word?: boolean; line?: boolean; ignoreCase?: boolean; global?: boolean }): RegExp {
  const sources = patterns.map((p) => {
    let s = o.fixed ? p.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&') : o.perl ? p : regexSource(p, !!o.extended);
    if (o.word) s = `(?<![\\w])(?:${s})(?![\\w])`;
    if (o.line) s = `^(?:${s})$`;
    return s;
  });
  const [only, ...more] = sources;
  return new RegExp(only !== undefined && !more.length ? only : sources.map((s) => `(?:${s})`).join('|'), (o.ignoreCase ? 'i' : '') + (o.global ? 'g' : ''));
}

const grep: Command = {
  name: 'grep',
  summary: 'print lines that match a pattern (basic regex; -E extended, -F fixed text, -P JavaScript-like; -r in folders)',
  usage: 'grep [-EFPGcHhiIlLnoqrRsvwx] [-e PATTERN]... [-m NUM] [-A|-B|-C NUM] [--include=GLOB] [--exclude=GLOB] [--exclude-dir=GLOB] PATTERN [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, {
      flags: 'EFGPcHhiIlLnoqrRsvwxya',
      values: 'emABCf',
      code: 2,
      long: {
        'extended-regexp': 'E',
        'fixed-strings': 'F',
        'basic-regexp': 'G',
        'perl-regexp': 'P',
        count: 'c',
        'with-filename': 'H',
        'no-filename': 'h',
        'ignore-case': 'i',
        'files-with-matches': 'l',
        'files-without-match': 'L',
        'line-number': 'n',
        'only-matching': 'o',
        quiet: 'q',
        silent: 'q',
        recursive: 'r',
        'dereference-recursive': 'R',
        'no-messages': 's',
        'invert-match': 'v',
        'word-regexp': 'w',
        'line-regexp': 'x',
        text: 'a',
        'regexp=': 'e',
        'max-count=': 'm',
        'after-context=': 'A',
        'before-context=': 'B',
        'context=': 'C',
        'include=': 'include',
        'exclude=': 'exclude',
        'exclude-dir=': 'exclude-dir',
        'color=': 'color',
        'colour=': 'color',
        color: 'color',
        'file=': 'f'
      }
    });
    if (typeof o === 'number') return o;
    if (o.has('f')) {
      await ctx.stderr.write('grep: not supported in this shell: -f\n');
      return 2;
    }
    const args = [...o.args];
    let patterns = o.all('e');
    if (!patterns.length) {
      const first = args.shift();
      if (first === undefined) {
        await ctx.stderr.write("Usage: grep [OPTION]... PATTERNS [FILE]...\nTry 'grep --help' for more information.\n");
        return 2;
      }
      patterns = [first];
    }
    patterns = patterns.flatMap((p) => p.split('\n'));
    let re: RegExp;
    try {
      re = compile(patterns, { fixed: o.has('F'), extended: o.has('E'), perl: o.has('P'), word: o.has('w'), line: o.has('x'), ignoreCase: o.has('i') || o.has('y') });
    } catch (e) {
      return fail(ctx, (e instanceof Error ? e.message : String(e)).replace(/^Invalid regular expression: /, ''), 2);
    }
    const reG = new RegExp(re.source, `${re.flags}g`);
    const num = (k: string) => (o.get(k) === undefined ? undefined : Number(o.get(k)));
    const after = num('A') ?? num('C') ?? 0;
    const before = num('B') ?? num('C') ?? 0;
    const max = num('m');
    for (const k of ['A', 'B', 'C', 'm']) {
      const v = o.get(k);
      if (v !== undefined && !/^[0-9]+$/.test(v)) return fail(ctx, `${v}: invalid ${k === 'm' ? 'max count' : 'context length argument'}`, 2);
    }
    const recursive = o.has('r') || o.has('R');
    const invert = o.has('v');
    const quiet = o.has('q');
    const files = args.length ? args : recursive ? ['.'] : ['-'];
    const named = o.has('H') || (!o.has('h') && (files.length > 1 || recursive));
    let matched = false;
    let error = false;
    const include = o.all('include').map((g) => patternRe(g));
    const exclude = o.all('exclude').map((g) => patternRe(g));
    const excludeDir = o.all('exclude-dir').map((g) => patternRe(g));
    let printedAny = false;

    const search = async (data: Uint8Array, name: string) => {
      const shown = name === '-' ? '(standard input)' : name;
      // A file with a NUL byte is binary: its lines are not printed, only that it matches
      const binary = data.includes(0) && !o.has('a');
      if (binary && o.has('I')) return;
      const { lines } = splitLines(text(data));
      let count = 0;
      let lastPrinted = -1;
      let afterLeft = 0;
      const out: string[] = [];
      const context = before > 0 || after > 0;
      const prefix = (i: number, sep: string) => `${named ? `${shown}${sep}` : ''}${o.has('n') ? `${i + 1}${sep}` : ''}`;
      const push = (i: number, sep: string, line: string) => {
        out.push(prefix(i, sep) + line);
        lastPrinted = i;
        printedAny = true;
      };
      const listing = quiet || o.has('l') || o.has('L') || o.has('c');
      if (binary && !listing) {
        if (lines.some((l) => re.test(l) !== invert)) {
          matched = true;
          await ctx.stderr.write(`grep: ${shown}: binary file matches\n`);
        }
        return;
      }
      for (const [i, line] of lines.entries()) {
        const hit = (max === undefined || count < max) && re.test(line) !== invert;
        if (!hit) {
          if (afterLeft > 0 && !listing) {
            push(i, '-', line);
            afterLeft--;
          } else if (max !== undefined && count >= max) break;
          continue;
        }
        count++;
        matched = true;
        if (listing) continue;
        const from = Math.max(lastPrinted + 1, i - before);
        // Groups of context are separated by --, also from one file to the next
        if (context && printedAny && (lastPrinted < 0 || from > lastPrinted + 1)) out.push('--');
        for (const [k, l] of lines.slice(from, i).entries()) push(from + k, '-', l);
        if (!o.has('o')) push(i, ':', line);
        else if (!invert) for (const [m] of line.matchAll(reG)) if (m) push(i, ':', m);
        afterLeft = after;
      }
      if (out.length) await ctx.stdout.write(`${out.join('\n')}\n`);
      if (quiet) return;
      if (o.has('c')) await ctx.stdout.write(`${named ? `${shown}:` : ''}${count}\n`);
      if (o.has('l') && count) await ctx.stdout.write(`${shown}\n`);
      if (o.has('L') && !count) await ctx.stdout.write(`${shown}\n`);
    };

    const walk = async (path: string, shown: string) => {
      for (const e of (await ctx.fs.readdir(path)).sort((a, b) => cmp(a.name, b.name))) {
        const s = shown === '.' && !args.length ? e.name : joinPath(shown, e.name);
        if (e.stat.kind === 'dir') {
          if (excludeDir.some((r) => r.test(e.name))) continue;
          await walk(joinPath(path, e.name), s);
          continue;
        }
        if (include.length && !include.some((r) => r.test(e.name))) continue;
        if (exclude.some((r) => r.test(e.name))) continue;
        await search(await ctx.fs.read(joinPath(path, e.name)), s);
        if (quiet && matched) return;
      }
    };

    for (const f of files) {
      if (quiet && matched) break;
      try {
        if (f !== '-') {
          const st = await statOf(ctx, f);
          if (st?.kind === 'dir') {
            if (recursive) {
              if (!excludeDir.some((r) => r.test(baseName(f)))) await walk(resolvePath(ctx.cwd, f), f);
              continue;
            }
            if (!o.has('s')) await ctx.stderr.write(`grep: ${f}: Is a directory\n`);
            error = true;
            continue;
          }
          if (args.length && (include.length || exclude.length) && recursive) {
            if (include.length && !include.some((r) => r.test(baseName(f)))) continue;
            if (exclude.some((r) => r.test(baseName(f)))) continue;
          }
        }
        await search(await readInput(ctx, f), f);
      } catch (e) {
        if (!errno(e)) throw e;
        if (!o.has('s')) await ctx.stderr.write(`grep: ${f}: ${strerror(e)}\n`);
        error = true;
      }
    }
    if (quiet && matched) return 0;
    return error ? 2 : matched ? 0 : 1;
  }
};

/** find's expression */
type Expr =
  | { t: 'and' | 'or'; a: Expr; b: Expr }
  | { t: 'not'; a: Expr }
  | { t: 'test'; run: (p: Found) => Promise<boolean> }
  | { t: 'print' | 'print0' | 'delete' | 'prune' }
  /** batch: -exec … {} +, which gathers the paths for one run at the end */
  | { t: 'exec'; argv: string[]; batch?: Batch };

interface Batch {
  argv: string[];
  paths: string[];
}

interface Found {
  /** As find prints it */
  shown: string;
  path: string;
  name: string;
  stat: ShellStat;
  depth: number;
}

class FindError extends Error {}

/** -size's units, in bytes (none: blocks of 512, as b) */
const SIZE_UNITS: Partial<Record<string, number>> = { b: 512, c: 1, k: 1024, w: 2, M: 1048576, G: 1073741824 };

const find: Command = {
  name: 'find',
  summary: 'walk folders and print the paths that pass the tests (-name -iname -path -type -size -newer -empty -maxdepth -mindepth), or run actions (-exec -delete)',
  usage: 'find [PATH]... [-maxdepth N] [-mindepth N] [EXPRESSION: -name GLOB -iname GLOB -path GLOB -type f|d -size [+-]N[ckMG] -newer FILE -empty ! -not -a -o ( ) -print -print0 -prune -delete -exec CMD {} ; -exec CMD {} +]',
  async run(ctx) {
    const argv = ctx.argv.slice(1);
    // The paths come before the first word that starts an expression
    const end = argv.findIndex((a) => /^[-!(]/.test(a));
    const starts = end < 0 ? argv : argv.slice(0, end);
    const toks = end < 0 ? [] : argv.slice(end);
    if (!starts.length) starts.push('.');
    let maxdepth = Infinity;
    let mindepth = 0;
    let depthFirst = false;
    let hasAction = false;
    const batches: Batch[] = [];
    let code = 0;
    let k = 0;
    const need = (name: string) => {
      const v = toks[k++];
      if (v === undefined) throw new FindError(`missing argument to \`${name}'`);
      return v;
    };
    const primary = (): Expr | null => {
      const t = toks[k++];
      switch (t) {
        case '(': {
          const e = or();
          if (toks[k++] !== ')') throw new FindError("invalid expression; I was expecting to find a ')' somewhere but did not see one.");
          return e;
        }
        case '!':
        case '-not':
          return { t: 'not', a: primary() ?? { t: 'test', run: async () => true } };
        case '-maxdepth':
        case '-mindepth': {
          const v = need(t);
          if (!/^[0-9]+$/.test(v)) throw new FindError(`Expected a positive decimal integer argument to ${t}, but got \`${v}'`);
          if (t === '-maxdepth') maxdepth = Number(v);
          else mindepth = Number(v);
          return null;
        }
        case '-depth':
          depthFirst = true;
          return null;
        case '-name':
        case '-iname': {
          const re = patternRe(need(t), t === '-iname');
          return { t: 'test', run: async (p) => re.test(p.name) };
        }
        case '-path':
        case '-ipath':
        case '-wholename': {
          const re = patternRe(need(t), t === '-ipath');
          return { t: 'test', run: async (p) => re.test(p.shown) };
        }
        case '-type': {
          const v = need(t);
          if (!/^[fdlbcps]$/.test(v)) throw new FindError(`Unknown argument to -type: ${v}`);
          return { t: 'test', run: async (p) => (v === 'f' ? p.stat.kind === 'file' : v === 'd' ? p.stat.kind === 'dir' : false) };
        }
        case '-size': {
          const v = need(t);
          const m = /^([+-]?)([0-9]+)([bckwMG]?)$/.exec(v);
          if (!m) throw new FindError(`invalid -size type \`${v}'`);
          const [, sign, digits, suffix = ''] = m;
          const unit = SIZE_UNITS[suffix] ?? 512;
          const n = Number(digits);
          return {
            t: 'test',
            run: async (p) => {
              const size = Math.ceil(p.stat.size / unit);
              return sign === '+' ? size > n : sign === '-' ? size < n : size === n;
            }
          };
        }
        case '-newer': {
          const f = need(t);
          let ref: Promise<ShellStat | null> | undefined;
          return {
            t: 'test',
            run: async (p) => {
              const r = await (ref ??= ctx.fs.stat(resolvePath(ctx.cwd, f)));
              if (!r) throw new FindError(`'${f}': No such file or directory`);
              return p.stat.mtime > r.mtime;
            }
          };
        }
        case '-empty':
          return { t: 'test', run: async (p) => (p.stat.kind === 'file' ? p.stat.size === 0 : !(await ctx.fs.readdir(p.path)).length) };
        case '-true':
          return { t: 'test', run: async () => true };
        case '-false':
          return { t: 'test', run: async () => false };
        case '-print':
        case '-print0':
          hasAction = true;
          return { t: t === '-print' ? 'print' : 'print0' };
        case '-prune':
          return { t: 'prune' };
        case '-delete':
          hasAction = true;
          depthFirst = true;
          return { t: 'delete' };
        case '-exec':
        case '-ok': {
          if (t === '-ok') throw new FindError('not supported in this shell: -ok');
          hasAction = true;
          const cmd: string[] = [];
          for (;;) {
            const a = toks[k++];
            if (a === undefined || (a === ';' && !cmd.length)) throw new FindError('missing argument to `-exec\'');
            if (a === ';') return { t: 'exec', argv: cmd };
            if (a === '+' && cmd.at(-1) === '{}') {
              const batch: Batch = { argv: cmd.slice(0, -1), paths: [] };
              batches.push(batch);
              return { t: 'exec', argv: batch.argv, batch };
            }
            cmd.push(a);
          }
        }
        case undefined:
          throw new FindError('expected an expression');
        default:
          if (t.startsWith('-')) throw new FindError(`unknown predicate \`${t}'`);
          throw new FindError(`paths must precede expression: \`${t}'`);
      }
    };
    const and = (): Expr | null => {
      let a = primary();
      for (;;) {
        const t = toks[k];
        if (t === undefined || t === ')' || t === '-o' || t === '-or' || t === ',') return a;
        if (t === '-a' || t === '-and') k++;
        const b = primary();
        a = a && b ? { t: 'and', a, b } : (a ?? b);
      }
    };
    const or = (): Expr | null => {
      let a = and();
      while (toks[k] === '-o' || toks[k] === '-or') {
        k++;
        const b = and();
        if (!a || !b) throw new FindError('invalid expression; you have used a binary operator \'-o\' with nothing before it.');
        a = { t: 'or', a, b };
      }
      return a;
    };
    let expr: Expr | null;
    try {
      expr = toks.length ? or() : null;
      if (k < toks.length) throw new FindError(`unexpected extra predicate '${toks[k]}'`);
    } catch (e) {
      if (e instanceof FindError) return fail(ctx, e.message);
      throw e;
    }
    let pruned = false;
    const evaluate = async (e: Expr, p: Found): Promise<boolean> => {
      switch (e.t) {
        case 'and':
          return (await evaluate(e.a, p)) && evaluate(e.b, p);
        case 'or':
          return (await evaluate(e.a, p)) || evaluate(e.b, p);
        case 'not':
          return !(await evaluate(e.a, p));
        case 'test':
          return e.run(p);
        case 'print':
          await ctx.stdout.write(`${p.shown}\n`);
          return true;
        case 'print0':
          await ctx.stdout.write(`${p.shown}\0`);
          return true;
        case 'prune':
          pruned = true;
          return true;
        case 'delete':
          try {
            await ctx.fs.remove(p.path);
          } catch (err) {
            code = await fail(ctx, `cannot delete '${p.shown}': ${strerror(err)}`);
            return false;
          }
          return true;
        case 'exec': {
          if (e.batch) {
            e.batch.paths.push(p.shown);
            return true;
          }
          const s = await ctx.exec(e.argv.map((a) => a.replaceAll('{}', p.shown)));
          return s === 0;
        }
      }
    };
    const visit = async (p: Found) => {
      if (p.depth >= mindepth) {
        pruned = false;
        if (!expr) await ctx.stdout.write(`${p.shown}\n`);
        else {
          const ok = await evaluate(expr, p);
          if (ok && !hasAction) await ctx.stdout.write(`${p.shown}\n`);
        }
      }
    };
    const walk = async (p: Found) => {
      if (!depthFirst) await visit(p);
      const skip = pruned && !depthFirst;
      if (p.stat.kind === 'dir' && p.depth < maxdepth && !skip) {
        let entries: { name: string; stat: ShellStat }[] = [];
        try {
          entries = await ctx.fs.readdir(p.path);
        } catch (e) {
          code = await fail(ctx, `'${p.shown}': ${strerror(e)}`);
        }
        for (const e of entries.sort((a, b) => cmp(a.name, b.name))) await walk({ shown: joinPath(p.shown, e.name), path: joinPath(p.path, e.name), name: e.name, stat: e.stat, depth: p.depth + 1 });
      }
      if (depthFirst) await visit(p);
    };
    try {
      for (const s of starts) {
        let st: ShellStat | null;
        try {
          st = await statOf(ctx, s);
        } catch (e) {
          code = await fail(ctx, `'${s}': ${strerror(e)}`);
          continue;
        }
        if (!st) {
          code = await fail(ctx, `'${s}': No such file or directory`);
          continue;
        }
        const path = resolvePath(ctx.cwd, s);
        await walk({ shown: s, path, name: baseName(s) || s, stat: st, depth: 0 });
      }
    } catch (e) {
      if (e instanceof FindError) return fail(ctx, e.message);
      throw e;
    }
    for (const b of batches) if (b.paths.length && (await ctx.exec([...b.argv, ...b.paths])) !== 0) code = 1;
    return code;
  }
};

/** xargs's input split into arguments: blanks and newlines separate, quotes and backslashes group */
function splitArgs(s: string): string[] | string {
  const out: string[] = [];
  let cur = '';
  let has = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === '\\' && i + 1 < s.length) {
      cur += s.charAt(++i);
      has = true;
    } else if (c === '"' || c === "'") {
      const end = s.indexOf(c, i + 1);
      if (end < 0) return `unmatched ${c === '"' ? 'double' : 'single'} quote; by default quotes are special to xargs unless you use the -0 option`;
      cur += s.slice(i + 1, end);
      has = true;
      i = end;
    } else if (/\s/.test(c)) {
      if (has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

const xargs: Command = {
  name: 'xargs',
  summary: 'run a command with arguments read from stdin (-n per run, -I to place each line, -0 NUL-separated)',
  usage: 'xargs [-0rt] [-n MAX] [-I REPLACE] [-d DELIM] [COMMAND [ARG]...]',
  async run(ctx) {
    const o = await opts(ctx, { flags: '0rtx', values: 'nIdLP', inOrder: true, long: { null: '0', 'no-run-if-empty': 'r', verbose: 't', 'max-args=': 'n', 'delimiter=': 'd', 'max-lines=': 'L', 'max-procs=': 'P' } });
    if (typeof o === 'number') return o;
    const cmd = o.args.length ? o.args : ['echo'];
    const input = text(await readAll(ctx.stdin, ctx.maxBuffer));
    const repl = o.get('I');
    const d = o.get('d');
    let items: string[];
    if (o.has('0')) items = input.split('\0').filter((x, i, a) => x || i < a.length - 1);
    else if (d !== undefined) {
      items = input.split(d === '\\n' ? '\n' : d === '\\t' ? '\t' : d);
      if (items.at(-1) === '' || items.at(-1) === '\n') items.pop();
    } else if (repl !== undefined || o.has('L')) items = splitLines(input).lines.map((l) => l.replace(/^\s+/, '')).filter(Boolean);
    else {
      const r = splitArgs(input);
      if (typeof r === 'string') return fail(ctx, r);
      items = r;
    }
    const runs: string[][] = [];
    if (repl !== undefined) for (const it of items) runs.push(cmd.map((a) => a.replaceAll(repl, it)));
    else {
      const per = Number(o.get('n') ?? o.get('L') ?? Infinity);
      if (!(per > 0)) return fail(ctx, `value ${o.get('n')} for -n option should be >= 1`);
      for (let i = 0; i < items.length; i += per) runs.push([...cmd, ...items.slice(i, i + per)]);
      if (!runs.length && !o.has('r')) runs.push(cmd);
    }
    let code = 0;
    for (const argv of runs) {
      if (o.has('t')) await ctx.stderr.write(`${argv.join(' ')}\n`);
      const s = await ctx.exec(argv, { stdin: empty() });
      if (s === 127 || s === 126) return s;
      if (s === 255) return fail(ctx, `${argv[0]}: exited with status 255; aborting`, 124);
      if (s) code = 123;
    }
    return code;
  }
};

export const SEARCH_COMMANDS: Command[] = [grep, find, xargs];

