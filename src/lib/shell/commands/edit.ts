// Commands that change text: sed, and diff, which shows how two texts differ.
import { enoent, fail, resolvePath, statOf, strerror } from '../args';
import { bytes, text, usageError } from '../io';
import { regexSource } from '../pattern';
import type { Command } from '../types';
import { readInput } from './text';

// ---- sed ----

type Addr = { t: 'line'; n: number } | { t: 'last' } | { t: 're'; re: RegExp | null } | { t: 'step'; first: number; step: number } | { t: 'rel'; n: number } | { t: 'mult'; n: number };

/** Where a command applies, and its range's state while it runs */
interface Where {
  a1?: Addr;
  a2?: Addr;
  neg: boolean;
  active: boolean;
  /** The last line of a range with a +N or ~N end */
  until: number;
}

type SedOp =
  /** end: the index after its } */
  | { name: '{'; end: number }
  | { name: '}' }
  /** re: the regex (null: the last one used) */
  | { name: 's'; re: RegExp | null; rep: string; global: boolean; nth?: number; print: boolean }
  | { name: 'y'; from: string[]; to: string[] }
  | { name: 'a' | 'i' | 'c'; text: string }
  /** code: the status */
  | { name: 'q' | 'Q'; code: number }
  | { name: 'p' | 'P' | 'd' | 'D' | 'n' | 'N' | 'g' | 'G' | 'h' | 'H' | 'x' | '=' | 'z' };

type SedCmd = Where & SedOp;

class SedError extends Error {}

function parseSed(script: string, extended: boolean): SedCmd[] {
  const cmds: SedCmd[] = [];
  const open: number[] = [];
  let i = 0;
  const err = (m: string): never => {
    throw new SedError(`-e expression #1, char ${Math.min(i, script.length)}: ${m}`);
  };
  const compileRe = (src: string, flags: string): RegExp | null => {
    if (!src) return null;
    try {
      return new RegExp(regexSource(src, extended), flags);
    } catch {
      return err('Invalid preceding regular expression');
    }
  };
  /** Text up to an unescaped delimiter (\delim is the delimiter itself; \n a newline) */
  const delimited = (d: string, what: string, regex: boolean): string => {
    let s = '';
    for (; i < script.length; i++) {
      const c = script[i];
      if (c === '\\' && i + 1 < script.length) {
        const n = script[++i];
        if (n === d) s += regex && /[.*[\]^$\\+?(){}|/]/.test(d) && d !== '/' ? `\\${d}` : d;
        else if (n === 'n' && regex) s += '\\n';
        else if (n === '\n') s += '\n';
        else s += `\\${n}`;
        continue;
      }
      if (c === '\n' && regex) err(`unterminated ${what}`);
      if (c === d) {
        i++;
        return s;
      }
      s += c;
    }
    return err(`unterminated ${what}`);
  };
  const addr = (): Addr | undefined => {
    const c = script[i];
    const m = /^([0-9]+)(?:~([0-9]+))?/.exec(script.slice(i));
    if (m) {
      i += m[0].length;
      return m[2] !== undefined ? { t: 'step', first: Number(m[1]), step: Number(m[2]) } : { t: 'line', n: Number(m[1]) };
    }
    if (c === '$') {
      i++;
      return { t: 'last' };
    }
    if (c === '/' || c === '\\') {
      const d = c === '\\' ? script[++i] : '/';
      i++;
      const src = delimited(d, 'address regex', true);
      let flags = '';
      while (script[i] === 'I' || script[i] === 'M') if (script[i++] === 'I') flags += 'i';
      return { t: 're', re: compileRe(src, flags) };
    }
    return undefined;
  };
  const blanks = () => {
    while (i < script.length && /[ \t]/.test(script[i])) i++;
  };
  /** a, i, c text: "a text", "a\" then the text on the next lines */
  const textArg = (): string => {
    blanks();
    if (script[i] === '\\') {
      i++;
      if (script[i] === '\n') i++;
    }
    let s = '';
    for (; i < script.length && script[i] !== '\n'; i++) {
      if (script[i] === '\\' && i + 1 < script.length) {
        const n = script[++i];
        s += n === 't' ? '\t' : n;
        continue;
      }
      s += script[i];
    }
    return s;
  };
  const end = () => {
    blanks();
    if (i < script.length && !/[;\n}#]/.test(script[i])) err(`extra characters after command`);
    if (script[i] === ';' || script[i] === '\n') i++;
  };
  while (i < script.length) {
    while (i < script.length && /[\s;]/.test(script[i])) i++;
    if (i >= script.length) break;
    if (script[i] === '#') {
      while (i < script.length && script[i] !== '\n') i++;
      continue;
    }
    const where: Where = { a1: addr(), neg: false, active: false, until: 0 };
    if (where.a1 && script[i] === ',') {
      i++;
      blanks();
      if (script[i] === '+' || script[i] === '~') {
        const m = /^[+~]([0-9]+)/.exec(script.slice(i));
        if (!m) return err('expected newer version of sed');
        i += m[0].length;
        where.a2 = script[i - m[0].length] === '+' ? { t: 'rel', n: Number(m[1]) } : { t: 'mult', n: Number(m[1]) };
      } else {
        where.a2 = addr();
        if (!where.a2) err('unexpected `,\'');
      }
    }
    if (where.a1?.t === 'line' && where.a1.n === 0 && where.a2?.t !== 're') err('invalid usage of line address 0');
    blanks();
    while (script[i] === '!') {
      where.neg = true;
      i++;
      blanks();
    }
    const name = script[i++];
    if (name === undefined) return err('missing command');
    let op: SedOp;
    switch (name) {
      case '{':
        open.push(cmds.length);
        cmds.push({ ...where, name, end: 0 });
        continue;
      case '}': {
        if (where.a1) err('} doesn\'t want any addresses');
        const at = open.pop();
        if (at === undefined) return err("unexpected `}'");
        const block = cmds[at];
        if (block.name === '{') block.end = cmds.length + 1;
        cmds.push({ ...where, name });
        end();
        continue;
      }
      case 's': {
        const d = script[i++];
        if (d === undefined || d === '\n' || d === '\\') err("unterminated `s' command");
        const src = delimited(d, "`s' command", true);
        const rep = delimited(d, "`s' command", false);
        let flags = '';
        let global = false;
        let print = false;
        let nth: number | undefined;
        for (;;) {
          const f = script[i];
          if (f === 'g') global = true;
          else if (f === 'p') print = true;
          else if (f === 'i' || f === 'I') flags += 'i';
          else if (f !== undefined && /[0-9]/.test(f)) {
            // f is a digit, so this always matches at least it
            const digits = /^[0-9]+/.exec(script.slice(i))?.[0] ?? f;
            nth = Number(digits);
            i += digits.length - 1;
          } else if (f === 'm' || f === 'M') flags += 'm';
          else if (f === 'w' || f === 'e') err(`not supported in this shell: s///${f}`);
          else break;
          i++;
        }
        if (script[i] !== undefined && !/[\s;}#]/.test(script[i])) {
          i++;
          err("unknown option to `s'");
        }
        op = { name, re: compileRe(src, `g${flags}`), rep, global, nth, print };
        end();
        break;
      }
      case 'y': {
        const d = script[i++];
        const from = [...delimited(d, "`y' command", false).replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c))];
        const to = [...delimited(d, "`y' command", false).replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c))];
        if (from.length !== to.length) err("strings for `y' command are different lengths");
        op = { name, from, to };
        end();
        break;
      }
      case 'a':
      case 'i':
      case 'c':
        op = { name, text: textArg() };
        break;
      case 'q':
      case 'Q': {
        blanks();
        const m = /^[0-9]+/.exec(script.slice(i));
        if (m) i += m[0].length;
        op = { name, code: m ? Number(m[0]) : 0 };
        end();
        break;
      }
      case 'p':
      case 'P':
      case 'd':
      case 'D':
      case 'n':
      case 'N':
      case 'g':
      case 'G':
      case 'h':
      case 'H':
      case 'x':
      case '=':
      case 'z':
        op = { name };
        end();
        break;
      case ':':
      case 'b':
      case 't':
      case 'T':
      case 'r':
      case 'R':
      case 'w':
      case 'W':
      case 'e':
      case 'l':
      case 'F':
        return err(`not supported in this shell: the ${name} command`);
      default:
        return err(`unknown command: \`${name}'`);
    }
    cmds.push({ ...where, ...op });
  }
  if (open.length) {
    i = script.length;
    err("unmatched `{'");
  }
  return cmds;
}

/** A replacement's text for a match: & the match, \1…\9 groups, \n \t, \\ */
function replacement(rep: string, m: RegExpExecArray): string {
  let s = '';
  for (let i = 0; i < rep.length; i++) {
    const c = rep[i];
    if (c === '&') s += m[0];
    else if (c === '\\' && i + 1 < rep.length) {
      const n = rep[++i];
      if (/[0-9]/.test(n)) s += m[Number(n)] ?? '';
      else if (n === 'n') s += '\n';
      else if (n === 't') s += '\t';
      else s += n;
    } else s += c;
  }
  return s;
}

interface SedRun {
  output: string;
  /** q or Q stopped it */
  code?: number;
}

/** Runs a sed program over lines; `last` says whether the input ended with a newline */
function runSed(cmds: SedCmd[], lines: string[], lastNewline: boolean, quiet: boolean): SedRun {
  let out = '';
  // A line printed without its newline (the last line of an input that had none) gets one before anything after it
  let open = false;
  const emit = (s: string, newline = true) => {
    if (open) out += '\n';
    out += newline ? `${s}\n` : s;
    open = !newline;
  };
  let hold = '';
  let lastRe: RegExp | null = null;
  let n = 0;
  const atLast = () => n === lines.length;
  const nl = () => !atLast() || lastNewline;
  let ps = '';
  for (const c of cmds) c.active = false;
  const reOf = (re: RegExp | null | undefined) => {
    if (re) lastRe = re;
    if (!lastRe) throw new SedError('no previous regular expression');
    return lastRe;
  };
  const test = (re: RegExp | null, s: string) => {
    const r = reOf(re);
    r.lastIndex = 0;
    const hit = r.test(s);
    r.lastIndex = 0;
    return hit;
  };
  const one = (a: Addr): boolean => {
    switch (a.t) {
      case 'line':
        return n === a.n;
      case 'last':
        return atLast();
      case 're':
        return test(a.re, ps);
      case 'step':
        return a.step ? n >= a.first && (n - a.first) % a.step === 0 : n === a.first;
      // Only a range's end has these, and a range never asks of them
      case 'rel':
      case 'mult':
        return false;
    }
  };
  const selected = (c: SedCmd): boolean => {
    if (!c.a1) return true;
    if (!c.a2) return one(c.a1);
    const a2 = c.a2;
    if (c.active) {
      if (a2.t === 'line' ? n >= a2.n : a2.t === 'rel' || a2.t === 'mult' ? n >= c.until : one(a2)) c.active = false;
      return true;
    }
    // 0,/re/: the range starts before the first line, so the regex can end it there
    const zero = c.a1.t === 'line' && c.a1.n === 0;
    if (zero ? n !== 1 : !one(c.a1)) return false;
    if (a2.t === 'line') c.active = a2.n > n;
    else if (a2.t === 'rel') {
      c.until = n + a2.n;
      c.active = a2.n > 0;
    } else if (a2.t === 'mult') {
      c.until = a2.n ? Math.ceil(n / a2.n) * a2.n : n;
      c.active = c.until > n;
    } else if (a2.t === 'last') c.active = !atLast();
    else c.active = !(zero && one(a2));
    return true;
  };
  while (n < lines.length) {
    ps = lines[n++];
    let append: string[] = [];
    let deleted = false;
    let quit: { code: number; print: boolean } | undefined;
    for (let pc = 0; pc < cmds.length && !deleted && !quit; pc++) {
      const c = cmds[pc];
      if (c.name === '}') continue;
      const hit = selected(c) !== c.neg;
      if (!hit) {
        if (c.name === '{') pc = c.end - 1;
        continue;
      }
      switch (c.name) {
        case '{':
          // Selected: on into the block
          break;
        case 'p':
          emit(ps, nl());
          break;
        case 'P':
          emit(ps.split('\n')[0]);
          break;
        case 'd':
          deleted = true;
          break;
        case 'D': {
          const at = ps.indexOf('\n');
          if (at < 0) deleted = true;
          else {
            ps = ps.slice(at + 1);
            pc = -1;
          }
          break;
        }
        case 'n':
          if (!quiet) emit(ps, nl());
          for (const a of append) emit(a);
          append = [];
          if (atLast()) {
            deleted = true;
            break;
          }
          ps = lines[n++];
          break;
        case 'N':
          if (atLast()) {
            quit = { code: 0, print: true };
            break;
          }
          ps += `\n${lines[n++]}`;
          break;
        case 'g':
          ps = hold;
          break;
        case 'G':
          ps += `\n${hold}`;
          break;
        case 'h':
          hold = ps;
          break;
        case 'H':
          hold += `\n${ps}`;
          break;
        case 'x':
          [ps, hold] = [hold, ps];
          break;
        case 'z':
          ps = '';
          break;
        case '=':
          emit(String(n));
          break;
        case 'a':
          append.push(c.text);
          break;
        case 'i':
          emit(c.text);
          break;
        case 'c':
          if (!c.a2 || !c.active) emit(c.text);
          deleted = true;
          break;
        case 'y':
          ps = [...ps].map((ch) => {
            const k = c.from.indexOf(ch);
            return k < 0 ? ch : c.to[k];
          }).join('');
          break;
        case 'q':
        case 'Q':
          quit = { code: c.code, print: c.name === 'q' };
          break;
        case 's': {
          const re = reOf(c.re);
          re.lastIndex = 0;
          let res = '';
          let last = 0;
          let count = 0;
          let done = false;
          let prevEnd = -1;
          for (let m = re.exec(ps); m; m = re.exec(ps)) {
            if (m[0] === '' && m.index === prevEnd) {
              re.lastIndex++;
              if (re.lastIndex > ps.length) break;
              continue;
            }
            count++;
            if (count >= (c.nth ?? 1) && (c.global || count === (c.nth ?? 1))) {
              res += ps.slice(last, m.index) + replacement(c.rep, m);
              last = m.index + m[0].length;
              done = true;
              if (!c.global) break;
            }
            prevEnd = m.index + m[0].length;
            if (m[0] === '') re.lastIndex++;
            if (re.lastIndex > ps.length) break;
          }
          re.lastIndex = 0;
          if (done) {
            ps = res + ps.slice(last);
            if (c.print) emit(ps, nl());
          }
          break;
        }
      }
    }
    if (!deleted && (!quit || quit.print) && !quiet) emit(ps, nl());
    for (const a of append) emit(a);
    if (quit) return { output: out, code: quit.code };
  }
  return { output: out };
}

const sed: Command = {
  name: 'sed',
  summary: 'edit lines with a script: s/RE/TEXT/[gpiN], p, d, q, a, i, c, y, =, addresses N, $, /RE/, ranges, ! (-n print only p, -E extended regex, -i in place)',
  usage: "sed [-nEr] [-i[SUFFIX]] [-e SCRIPT]... [SCRIPT] [FILE]...",
  async run(ctx) {
    const argv = ctx.argv.slice(1);
    const scripts: string[] = [];
    const files: string[] = [];
    let quiet = false;
    let extended = false;
    let inPlace: string | undefined;
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '--') {
        files.push(...argv.slice(i + 1));
        break;
      }
      if (a.startsWith('--')) {
        const [name, v] = a.slice(2).split(/=(.*)/s);
        if (name === 'quiet' || name === 'silent') quiet = true;
        else if (name === 'regexp-extended') extended = true;
        else if (name === 'in-place') inPlace = v ?? '';
        else if (name === 'expression') scripts.push(v ?? argv[++i] ?? '');
        else if (name === 'posix' || name === 'debug' || name === 'sandbox') continue;
        else return usageError(ctx, `unrecognized option '${a}'`);
        continue;
      }
      if (a.startsWith('-') && a.length > 1) {
        for (let j = 1; j < a.length; j++) {
          const c = a[j];
          if (c === 'n') quiet = true;
          else if (c === 'E' || c === 'r') extended = true;
          else if (c === 's' || c === 'u') continue;
          else if (c === 'i') {
            inPlace = a.slice(j + 1);
            break;
          } else if (c === 'e') {
            const v = j + 1 < a.length ? a.slice(j + 1) : argv[++i];
            if (v === undefined) return usageError(ctx, `option requires an argument -- 'e'`);
            scripts.push(v);
            break;
          } else if (c === 'f') {
            await ctx.stderr.write('sed: not supported in this shell: -f\n');
            return 1;
          } else return usageError(ctx, `invalid option -- '${c}'`);
        }
        continue;
      }
      files.push(a);
    }
    if (!scripts.length) {
      const script = files.shift();
      if (script === undefined) {
        await ctx.stderr.write('Usage: sed [OPTION]... {script-only-if-no-other-script} [input-file]...\n');
        return 1;
      }
      scripts.push(script);
    }
    let cmds: SedCmd[];
    try {
      cmds = parseSed(scripts.join('\n'), extended);
    } catch (e) {
      if (e instanceof SedError) return fail(ctx, e.message);
      throw e;
    }
    const lineSplit = (s: string) => {
      const last = s.endsWith('\n') || !s;
      return { lines: s ? (last ? s.slice(0, -1) : s).split('\n') : [], last };
    };
    try {
      if (inPlace !== undefined) {
        if (!files.length) return fail(ctx, 'no input files', 1);
        let code = 0;
        for (const f of files) {
          let data: Uint8Array;
          try {
            const st = await statOf(ctx, f);
            if (!st) throw enoent();
            if (st.kind === 'dir') {
              code = await fail(ctx, `couldn't edit ${f}: not a regular file`, 4);
              continue;
            }
            data = await ctx.fs.read(resolvePath(ctx.cwd, f));
          } catch (e) {
            code = await fail(ctx, `can't read ${f}: ${strerror(e)}`, 2);
            continue;
          }
          const { lines, last } = lineSplit(text(data));
          const r = runSed(cmds, lines, last, quiet);
          if (inPlace) await ctx.fs.write(resolvePath(ctx.cwd, inPlace.includes('*') ? inPlace.replace('*', f) : f + inPlace), data);
          await ctx.fs.write(resolvePath(ctx.cwd, f), bytes(r.output));
          if (r.code !== undefined) return r.code;
        }
        return code;
      }
      const parts: string[] = [];
      let code = 0;
      for (const f of files.length ? files : ['-']) {
        try {
          parts.push(text(await readInput(ctx, f)));
        } catch (e) {
          code = await fail(ctx, strerror(e) === 'Is a directory' ? `read error on ${f}: Is a directory` : `can't read ${f}: ${strerror(e)}`, 2);
        }
      }
      // Files run on as one stream: a file without a newline at its end is joined to the next by one
      const all = parts.map((p, k) => (k < parts.length - 1 && p && !p.endsWith('\n') ? `${p}\n` : p)).join('');
      const { lines, last } = lineSplit(all);
      const r = runSed(cmds, lines, last, quiet);
      await ctx.stdout.write(r.output);
      return r.code ?? code;
    } catch (e) {
      if (e instanceof SedError) return fail(ctx, e.message, 4);
      throw e;
    }
  }
};

// ---- diff ----

type Op = { t: '=' | '-' | '+'; a: number; b: number };

/** The shortest edit script from a to b (Myers): which lines stay, go and come */
function edits(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const v = new Map<number, number>([[1, 0]]);
  const trace: Map<number, number>[] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1)) ? (v.get(k + 1) ?? 0) : (v.get(k - 1) ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v.set(k, x);
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
    if (d > 4000) return [...a.map((_, i) => ({ t: '-' as const, a: i, b: 0 })), ...b.map((_, j) => ({ t: '+' as const, a: n, b: j }))];
  }
  // Walk back through the trace
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && (vd.get(k - 1) ?? -1) < (vd.get(k + 1) ?? -1)) ? k + 1 : k - 1;
    const prevX = vd.get(prevK) ?? 0;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) ops.push({ t: '=', a: --x, b: --y });
    if (d > 0) {
      if (x === prevX) ops.push({ t: '+', a: x, b: --y });
      else ops.push({ t: '-', a: --x, b: y });
    }
  }
  return ops.reverse();
}

/** Runs of changes: a[a0, a1) went, b[b0, b1) came */
interface Change {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

function changes(ops: Op[]): Change[] {
  const out: Change[] = [];
  let cur: Change | null = null;
  let a = 0;
  let b = 0;
  for (const op of ops) {
    if (op.t === '=') {
      if (cur) out.push(cur);
      cur = null;
      a++;
      b++;
      continue;
    }
    cur ??= { a0: a, a1: a, b0: b, b1: b };
    if (op.t === '-') cur.a1 = ++a;
    else cur.b1 = ++b;
  }
  if (cur) out.push(cur);
  return out;
}

/** GNU diff's time in a unified header */
function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}000000 ${off < 0 ? '-' : '+'}${p(Math.floor(Math.abs(off) / 60))}${p(Math.abs(off) % 60)}`;
}

const diff: Command = {
  name: 'diff',
  summary: 'show how two files differ, line by line (-u unified, -q only whether they differ)',
  usage: 'diff [-qu] [-U NUM] FILE1 FILE2',
  async run(ctx) {
    const argv = ctx.argv.slice(1);
    let unified: number | undefined;
    let brief = false;
    const files: string[] = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '-u' || a === '--unified') unified = 3;
      else if (a === '-U') unified = Number(argv[++i]);
      else if (/^-U[0-9]+$/.test(a)) unified = Number(a.slice(2));
      else if (/^--unified=[0-9]+$/.test(a)) unified = Number(a.split('=')[1]);
      else if (a === '-q' || a === '--brief') brief = true;
      else if (a.startsWith('-') && a !== '-') {
        await ctx.stderr.write(`diff: ${a.startsWith('--') ? `unrecognized option '${a}'` : `invalid option -- '${a[1]}'`}\ndiff: Try 'diff --help' for more information.\n`);
        return 2;
      } else files.push(a);
    }
    if (files.length !== 2) {
      await ctx.stderr.write(`diff: ${files.length < 2 ? `missing operand after '${files.at(-1) ?? 'diff'}'` : `extra operand '${files[2]}'`}\ndiff: Try 'diff --help' for more information.\n`);
      return 2;
    }
    const texts: string[] = [];
    const times: number[] = [];
    for (const f of files) {
      try {
        if (f !== '-') {
          const st = await statOf(ctx, f);
          if (st?.kind === 'dir') {
            await ctx.stderr.write('diff: not supported in this shell: comparing folders\n');
            return 2;
          }
          times.push(st?.mtime ?? 0);
        } else times.push(Date.now());
        texts.push(text(await readInput(ctx, f)));
      } catch (e) {
        await ctx.stderr.write(`diff: ${f}: ${strerror(e)}\n`);
        return 2;
      }
    }
    if (texts[0] === texts[1]) return 0;
    if (brief) {
      await ctx.stdout.write(`Files ${files[0]} and ${files[1]} differ\n`);
      return 1;
    }
    // Each side's lines; a last line without its newline is a different line from the same text with one
    const NONL = '\u0000';
    const [a, b] = texts.map((t) => {
      if (!t) return [];
      const lines = (t.endsWith('\n') ? t.slice(0, -1) : t).split('\n');
      if (!t.endsWith('\n')) lines[lines.length - 1] += NONL;
      return lines;
    });
    const show = (prefix: string, l: string) => (l.endsWith(NONL) ? `${prefix}${l.slice(0, -1)}\n\\ No newline at end of file\n` : `${prefix}${l}\n`);
    const ch = changes(edits(a, b));
    let res = '';
    if (unified === undefined) {
      const range = (x: number, y: number) => (y - x > 1 ? `${x + 1},${y}` : `${y}`);
      for (const c of ch) {
        if (c.b0 === c.b1) res += `${range(c.a0, c.a1)}d${c.b0}\n`;
        else if (c.a0 === c.a1) res += `${c.a0}a${range(c.b0, c.b1)}\n`;
        else res += `${range(c.a0, c.a1)}c${range(c.b0, c.b1)}\n`;
        for (let i = c.a0; i < c.a1; i++) res += show('< ', a[i]);
        if (c.a0 !== c.a1 && c.b0 !== c.b1) res += '---\n';
        for (let j = c.b0; j < c.b1; j++) res += show('> ', b[j]);
      }
    } else {
      const ctxN = unified;
      res += `--- ${files[0]}\t${stamp(times[0])}\n+++ ${files[1]}\t${stamp(times[1])}\n`;
      // Changes close enough to share their context make one hunk
      const hunks: Change[][] = [];
      for (const c of ch) {
        const h = hunks.at(-1);
        const prev = h?.at(-1);
        if (h && prev && c.a0 - prev.a1 <= 2 * ctxN) h.push(c);
        else hunks.push([c]);
      }
      for (const h of hunks) {
        const [first, last] = [h[0], h[h.length - 1]];
        const a0 = Math.max(0, first.a0 - ctxN);
        const a1 = Math.min(a.length, last.a1 + ctxN);
        const b0 = Math.max(0, first.b0 - ctxN);
        const b1 = Math.min(b.length, last.b1 + ctxN);
        const r = (x: number, y: number) => (y - x === 1 ? `${x + 1}` : `${y - x ? x + 1 : x},${y - x}`);
        res += `@@ -${r(a0, a1)} +${r(b0, b1)} @@\n`;
        let i = a0;
        for (const c of h) {
          for (; i < c.a0; i++) res += show(' ', a[i]);
          for (let k = c.a0; k < c.a1; k++) res += show('-', a[k]);
          for (let k = c.b0; k < c.b1; k++) res += show('+', b[k]);
          i = c.a1;
        }
        for (; i < a1; i++) res += show(' ', a[i]);
      }
    }
    await ctx.stdout.write(res);
    return 1;
  }
};

export const EDIT_COMMANDS: Command[] = [sed, diff];

