// Commands that read and write text: cat, head, tail, nl, tac, wc, sort, uniq, cut, tr, paste, echo, printf, seq, tee,
// base64, od, sha256sum, true, false, pwd.
import { enoent, fail, opts, quoteName, resolvePath, statOf, strerror } from '../args';
import { bytes, concat, joinLines, readAll, readLine, splitLines, text, usageError } from '../io';
import { cEscapes } from '../parse';
import type { Command, CommandContext } from '../types';

/** A file's bytes, or stdin's for '-' */
export async function readInput(ctx: CommandContext, name: string): Promise<Uint8Array> {
  if (name === '-') return readAll(ctx.stdin, ctx.maxBuffer);
  const st = await statOf(ctx, name);
  if (!st) throw enoent();
  if (st.kind === 'dir') throw Object.assign(new Error(), { code: 'EISDIR' });
  return ctx.fs.read(resolvePath(ctx.cwd, name));
}

/** Each input in turn (stdin for none); a failed one prints `message(name, error)` and makes the status 1 */
export async function inputs(ctx: CommandContext, files: string[], each: (data: Uint8Array, name: string) => Promise<void>, message = (f: string, e: string) => `${quoteName(f)}: ${e}`): Promise<number> {
  let code = 0;
  for (const f of files.length ? files : ['-']) {
    let data: Uint8Array;
    try {
      data = await readInput(ctx, f);
    } catch (e) {
      await fail(ctx, message(f, strerror(e)));
      code = 1;
      continue;
    }
    await each(data, f);
  }
  return code;
}

const out = (ctx: CommandContext, s: string | Uint8Array) => ctx.stdout.write(s);

/** A byte as cat -v shows it: M- for the high bit, then ^ and a letter for a control character, ^? for DEL */
function shown(c: number): string {
  const m = c > 127 ? 'M-' : '';
  c &= 127;
  return m + (c < 32 ? `^${String.fromCharCode(c + 64)}` : c === 127 ? '^?' : String.fromCharCode(c));
}

const cat: Command = {
  name: 'cat',
  summary: 'print files one after another (-n number lines; -A show tabs, line ends and other unprintable bytes)',
  usage: 'cat [-AeEntTv] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, {
      flags: 'AeEntTuv',
      long: { 'show-all': 'A', number: 'n', 'show-ends': 'E', 'show-tabs': 'T', 'show-nonprinting': 'v' }
    });
    if (typeof o === 'number') return o;
    const any = (ks: string) => [...ks].some((k) => o.has(k));
    const [v, ends, tabs, number] = [any('Aetv'), any('AeE'), any('AtT'), o.has('n')];
    let n = 0;
    // Lines are numbered across files, as GNU does: a file that does not end its last line goes on with the next one's
    let start = true;
    return inputs(ctx, o.args, async (data) => {
      if (!v && !ends && !tabs && !number) return out(ctx, data);
      let s = '';
      for (const c of data) {
        if (number && start) s += `${String(++n).padStart(6)}\t`;
        start = c === 10;
        s += c === 10 ? (ends ? '$\n' : '\n') : (c === 9 ? tabs : v && (c < 32 || c > 126)) ? shown(c) : String.fromCharCode(c);
      }
      await out(ctx, Uint8Array.from(s, (ch) => ch.charCodeAt(0)));
    });
  }
};

const COUNT_UNITS: Record<string, number> = { '': 1, k: 1024, K: 1024, m: 1048576, M: 1048576 };

/** head's and tail's -n and -c: a count; +N (tail: from line N); -N (head: all but the last N) */
function count(v: string | undefined): { n: number; from: boolean; allBut: boolean } | null {
  if (v === undefined) return { n: 10, from: false, allBut: false };
  const m = /^([+-]?)([0-9]+)([kKmM]?)$/.exec(v);
  if (!m) return null;
  // The regex lets only COUNT_UNITS' keys through
  const [, sign, digits, unit = ''] = m;
  return { n: Number(digits) * (COUNT_UNITS[unit] ?? 1), from: sign === '+', allBut: sign === '-' };
}

const head: Command = {
  name: 'head',
  summary: 'print the first lines (10) or bytes of files',
  usage: 'head [-n LINES] [-c BYTES] [-q] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'qv', values: 'nc', numeric: true, long: { 'lines=': 'n', 'bytes=': 'c', quiet: 'q' } });
    if (typeof o === 'number') return o;
    const byBytes = o.order.findLast((x) => x.k === 'n' || x.k === 'c')?.k === 'c';
    const c = count(o.get(byBytes ? 'c' : 'n'));
    if (!c) return fail(ctx, `invalid number of ${byBytes ? 'bytes' : 'lines'}: '${o.get(byBytes ? 'c' : 'n')}'`);
    const files = o.args.length ? o.args : ['-'];
    const titles = (files.length > 1 && !o.has('q')) || o.has('v');
    let code = 0;
    for (const [i, f] of files.entries()) {
      // stdin is read only as far as needed: a command writing into the pipe stops when head is done
      if (f === '-' && !byBytes && !c.allBut) {
        if (titles) await out(ctx, `${i ? '\n' : ''}==> standard input <==\n`);
        for (let k = 0; k < c.n; k++) {
          const l = await readLine(ctx.stdin);
          if (!l) break;
          await out(ctx, l.line + (l.ended ? '\n' : ''));
        }
        continue;
      }
      let data: Uint8Array;
      try {
        data = await readInput(ctx, f);
      } catch (e) {
        await fail(ctx, strerror(e) === 'Is a directory' ? `error reading '${f}': Is a directory` : `cannot open '${f}' for reading: ${strerror(e)}`);
        code = 1;
        continue;
      }
      if (titles) await out(ctx, `${i ? '\n' : ''}==> ${f === '-' ? 'standard input' : f} <==\n`);
      if (byBytes) await out(ctx, data.subarray(0, c.allBut ? Math.max(0, data.length - c.n) : c.n));
      else {
        // Where each line ends
        const ends: number[] = [];
        for (let at = 0; at < data.length; ) {
          const nl = data.indexOf(10, at);
          at = nl < 0 ? data.length : nl + 1;
          ends.push(at);
        }
        const keep = c.allBut ? ends.length - c.n : c.n;
        await out(ctx, data.subarray(0, keep <= 0 ? 0 : (ends[Math.min(keep, ends.length) - 1] ?? 0)));
      }
    }
    return code;
  }
};

const tail: Command = {
  name: 'tail',
  summary: 'print the last lines (10) or bytes of files; -n +N from line N on',
  usage: 'tail [-n [+]LINES] [-c [+]BYTES] [-q] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'qv', values: 'nc', numeric: true, long: { 'lines=': 'n', 'bytes=': 'c', quiet: 'q' } });
    if (typeof o === 'number') return o;
    const byBytes = o.order.findLast((x) => x.k === 'n' || x.k === 'c')?.k === 'c';
    const c = count(o.get(byBytes ? 'c' : 'n'));
    if (!c) return fail(ctx, `invalid number of ${byBytes ? 'bytes' : 'lines'}: '${o.get(byBytes ? 'c' : 'n')}'`);
    const files = o.args.length ? o.args : ['-'];
    const titles = (files.length > 1 && !o.has('q')) || o.has('v');
    let code = 0;
    let shown = 0;
    for (const f of files) {
      let data: Uint8Array;
      try {
        data = await readInput(ctx, f);
      } catch (e) {
        await fail(ctx, strerror(e) === 'Is a directory' ? `error reading '${f}': Is a directory` : `cannot open '${f}' for reading: ${strerror(e)}`);
        code = 1;
        continue;
      }
      if (titles) await out(ctx, `${shown++ ? '\n' : ''}==> ${f === '-' ? 'standard input' : f} <==\n`);
      if (byBytes) {
        await out(ctx, c.from ? data.subarray(Math.max(0, c.n - 1)) : data.subarray(Math.max(0, data.length - c.n)));
        continue;
      }
      // Where each line starts
      const starts = [0];
      for (let i = 0; i < data.length; i++) if (data[i] === 10 && i + 1 < data.length) starts.push(i + 1);
      if (!data.length) continue;
      const from = c.from ? Math.max(0, c.n - 1) : Math.max(0, starts.length - c.n);
      if (from < starts.length) await out(ctx, data.subarray(starts[from]));
    }
    return code;
  }
};

const nl: Command = {
  name: 'nl',
  summary: 'print files with their lines numbered (-b a: empty lines too)',
  usage: 'nl [-b a|t] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { values: 'b', long: { 'body-numbering=': 'b' } });
    if (typeof o === 'number') return o;
    const all = o.get('b') === 'a';
    let n = 0;
    return inputs(ctx, o.args, async (data) => {
      const { lines } = splitLines(text(data));
      await out(ctx, joinLines(lines.map((l) => (l || all ? `${String(++n).padStart(6)}\t${l}` : `${' '.repeat(6)} `))));
    });
  }
};

const tac: Command = {
  name: 'tac',
  summary: 'print files with their lines in reverse order',
  usage: 'tac [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, {});
    if (typeof o === 'number') return o;
    return inputs(
      ctx,
      o.args,
      async (data) => {
        const s = text(data);
        const parts = s.split(/(?<=\n)/);
        await out(ctx, parts.reverse().join(''));
      },
      (f, e) => `failed to open '${f}' for reading: ${e}`
    );
  }
};

/** wc's counts: lines, words, characters, bytes */
type WcCount = 'l' | 'w' | 'm' | 'c';

const wc: Command = {
  name: 'wc',
  summary: 'count lines, words and bytes (or characters) of files',
  usage: 'wc [-lwcm] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'lwcm', long: { lines: 'l', words: 'w', bytes: 'c', chars: 'm' } });
    if (typeof o === 'number') return o;
    const kinds: WcCount[] = ['l', 'w', 'm', 'c'];
    let which = kinds.filter((k) => o.has(k));
    if (!which.length) which = ['l', 'w', 'c'];
    const rows: { counts: number[]; name?: string }[] = [];
    const total: Record<WcCount, number> = { l: 0, w: 0, m: 0, c: 0 };
    let code = 0;
    const files = o.args.length ? o.args : ['-'];
    let size = 0;
    // Something that is not a regular file (stdin, a folder) makes GNU's columns at least 7 wide
    let irregular = false;
    for (const f of files) {
      let data: Uint8Array;
      try {
        data = await readInput(ctx, f);
      } catch (e) {
        await fail(ctx, `${quoteName(f)}: ${strerror(e)}`);
        code = 1;
        if (strerror(e) === 'Is a directory') {
          irregular = true;
          rows.push({ counts: which.map(() => 0), name: f });
        }
        continue;
      }
      if (f === '-') irregular = true;
      else size += data.length;
      const s = text(data);
      const counts = which.map((k) => {
        const v = k === 'l' ? data.filter((b) => b === 10).length : k === 'c' ? data.length : k === 'm' ? [...s].length : s.split(/\s+/).filter(Boolean).length;
        total[k] += v;
        return v;
      });
      rows.push({ counts, name: o.args.length ? f : undefined });
    }
    if (files.length > 1) rows.push({ counts: which.map((k) => total[k]), name: 'total' });
    // GNU's width: the digits of the bytes of all regular files, at least 7 with stdin or a folder; one count of one
    // file is not padded
    let width = Math.max(1, String(size).length, ...rows.map((r) => Math.max(...r.counts.map((c) => String(c).length))));
    if (irregular) width = Math.max(width, 7);
    if (which.length === 1 && rows.length === 1) width = 0;
    for (const r of rows) await out(ctx, `${r.counts.map((c) => String(c).padStart(width)).join(' ')}${r.name !== undefined ? ` ${r.name}` : ''}\n`);
    return code;
  }
};

/** A line's sort key: fields split as sort -k takes them */
interface Key {
  f1: number;
  c1: number;
  f2: number;
  c2: number;
  flags: string;
}

function parseKey(s: string): Key | null {
  const m = /^([0-9]+)(?:\.([0-9]+))?([bdfghinrMV]*)(?:,([0-9]+)(?:\.([0-9]+))?([bdfghinrMV]*))?$/.exec(s);
  if (!m || m[1] === '0') return null;
  return { f1: Number(m[1]), c1: Number(m[2] ?? 1), f2: m[4] ? Number(m[4]) : Infinity, c2: Number(m[5] ?? 0), flags: (m[3] ?? '') + (m[6] ?? '') };
}

/** Fields of a line: with a separator, split at it; else each starts with the blanks before it */
function fields(line: string, sep: string | undefined): string[] {
  if (sep !== undefined) return line.split(sep);
  return line.match(/[ \t]*[^ \t]+|[ \t]+$/g) ?? [''];
}

function keyText(line: string, k: Key, sep: string | undefined): string {
  const fs = fields(line, sep);
  const start = fs.slice(0, k.f1 - 1).reduce((n, f) => n + f.length + (sep === undefined ? 0 : 1), 0);
  let from = start;
  let f1 = fs[k.f1 - 1] ?? '';
  if (k.flags.includes('b') || sep === undefined) {
    const blanks = k.flags.includes('b') ? (/^[ \t]*/.exec(f1)?.[0].length ?? 0) : 0;
    from += blanks;
    f1 = f1.slice(blanks);
  }
  from += k.c1 - 1;
  let to: number;
  if (k.f2 === Infinity) to = line.length;
  else {
    const end = fs.slice(0, k.f2).reduce((n, f) => n + f.length + (sep === undefined ? 0 : 1), 0) - (sep === undefined ? 0 : 1);
    if (k.c2) {
      const fstart = fs.slice(0, k.f2 - 1).reduce((n, f) => n + f.length + (sep === undefined ? 0 : 1), 0);
      to = Math.min(end, fstart + k.c2);
    } else to = end;
  }
  return from >= line.length || to <= from ? '' : line.slice(from, to);
}

const num = (s: string) => {
  const m = /^\s*(-?[0-9]*\.?[0-9]+)/.exec(s);
  return m ? Number(m[1]) : 0;
};
const humanNum = (s: string) => {
  const m = /^\s*(-?[0-9]*\.?[0-9]+)([KMGTPE]?)/i.exec(s);
  if (!m) return 0;
  const [, n, unit = ''] = m;
  return Number(n) * 1024 ** ' KMGTPE'.indexOf(unit.toUpperCase() || ' ');
};
const codeCmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function compareBy(flags: string): (a: string, b: string) => number {
  const f = flags.includes('f');
  if (flags.includes('n')) return (a, b) => num(a) - num(b);
  if (flags.includes('h')) return (a, b) => humanNum(a) - humanNum(b);
  if (flags.includes('V')) return (a, b) => a.localeCompare(b, 'en', { numeric: true });
  const b = flags.includes('b');
  return (x, y) => {
    let p = x;
    let q = y;
    if (b) {
      p = p.trimStart();
      q = q.trimStart();
    }
    return f ? codeCmp(p.toUpperCase(), q.toUpperCase()) : codeCmp(p, q);
  };
}

const sort: Command = {
  name: 'sort',
  summary: 'sort lines (C locale: by code point; -n numbers, -h sizes like 2K, -k field, -t separator)',
  usage: 'sort [-bfhnrsuV] [-k F[.C][,F[.C]][FLAGS]]... [-t SEP] [-o FILE] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'bfhnrsuVc', values: 'kto', code: 2, long: { reverse: 'r', numeric: 'n', 'numeric-sort': 'n', unique: 'u', 'ignore-case': 'f', 'human-numeric-sort': 'h', 'key=': 'k', 'field-separator=': 't', 'output=': 'o', stable: 's', 'version-sort': 'V' } });
    if (typeof o === 'number') return o;
    const sep = o.get('t');
    if (sep !== undefined && [...sep].length !== 1) return fail(ctx, sep ? `multi-character tab '${sep}'` : 'empty tab', 2);
    const keys: Key[] = [];
    for (const k of o.all('k')) {
      const key = parseKey(k);
      if (!key) return usageError(ctx, `invalid number at field start: invalid count at start of '${k}'`, 2);
      keys.push(key);
    }
    const global = ['b', 'f', 'h', 'n', 'r', 'V'].filter((k) => o.has(k)).join('');
    const lines: string[] = [];
    let code = 0;
    for (const f of o.args.length ? o.args : ['-']) {
      try {
        lines.push(...splitLines(text(await readInput(ctx, f))).lines);
      } catch (e) {
        await fail(ctx, `cannot read: ${quoteName(f)}: ${strerror(e)}`, 2);
        code = 2;
      }
    }
    if (code) return code;
    const cmps = (keys.length ? keys : [{ f1: 1, c1: 1, f2: Infinity, c2: 0, flags: '' }]).map((k) => {
      const flags = k.flags.replace(/[^bdfghinrMV]/g, '') || global;
      const by = compareBy(flags);
      const rev = flags.includes('r') ? -1 : 1;
      return (a: string, b: string) => rev * by(keys.length ? keyText(a, k, sep) : a, keys.length ? keyText(b, k, sep) : b);
    });
    const byKeys = (a: string, b: string) => {
      for (const c of cmps) {
        const r = c(a, b);
        if (r) return r;
      }
      return 0;
    };
    // GNU sort compares whole lines last (byte order), unless -s or -u
    const last = o.has('s') || o.has('u') ? () => 0 : (a: string, b: string) => (o.has('r') ? -1 : 1) * codeCmp(a, b);
    if (o.has('c')) {
      let prev: string | undefined;
      for (const [i, l] of lines.entries()) {
        if (prev !== undefined && (byKeys(prev, l) > 0 || (byKeys(prev, l) === 0 && last(prev, l) > 0))) {
          await fail(ctx, `-:${i + 1}: disorder: ${l}`);
          return 1;
        }
        prev = l;
      }
      return 0;
    }
    lines.sort((a, b) => byKeys(a, b) || last(a, b));
    const kept = o.has('u')
      ? lines.filter((l, i) => {
          const prev = lines[i - 1];
          return prev === undefined || byKeys(prev, l) !== 0;
        })
      : lines;
    const result = joinLines(kept);
    const file = o.get('o');
    if (file !== undefined) {
      try {
        await ctx.fs.write(resolvePath(ctx.cwd, file), bytes(result));
      } catch (e) {
        return fail(ctx, `open failed: ${file}: ${strerror(e)}`, 2);
      }
      return 0;
    }
    await out(ctx, result);
    return 0;
  }
};

const uniq: Command = {
  name: 'uniq',
  summary: 'drop repeated adjacent lines (-c count them, -d only repeated, -u only unique)',
  usage: 'uniq [-cdiu] [INPUT [OUTPUT]]',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'cdiu', long: { count: 'c', repeated: 'd', unique: 'u', 'ignore-case': 'i' } });
    if (typeof o === 'number') return o;
    const [input = '-', output, extra] = o.args;
    if (extra !== undefined) return usageError(ctx, `extra operand '${extra}'`);
    let data: Uint8Array;
    try {
      data = await readInput(ctx, input);
    } catch (e) {
      return fail(ctx, `${quoteName(input)}: ${strerror(e)}`);
    }
    const { lines } = splitLines(text(data));
    const same = (a: string, b: string) => (o.has('i') ? a.toLowerCase() === b.toLowerCase() : a === b);
    const groups: { line: string; n: number }[] = [];
    for (const l of lines) {
      const g = groups.at(-1);
      if (g && same(g.line, l)) g.n++;
      else groups.push({ line: l, n: 1 });
    }
    const result = joinLines(groups.filter((g) => (!o.has('d') || g.n > 1) && (!o.has('u') || g.n === 1)).map((g) => (o.has('c') ? `${String(g.n).padStart(7)} ${g.line}` : g.line)));
    if (output !== undefined) {
      try {
        await ctx.fs.write(resolvePath(ctx.cwd, output), bytes(result));
      } catch (e) {
        return fail(ctx, `${output}: ${strerror(e)}`);
      }
      return 0;
    }
    await out(ctx, result);
    return 0;
  }
};

/** cut's lists: 1,3-5,-2,4- as ranges (1-based, inclusive) */
function ranges(spec: string): [number, number][] | null {
  const out: [number, number][] = [];
  for (const part of spec.split(',')) {
    const m = /^([0-9]*)(-?)([0-9]*)$/.exec(part);
    if (!m || (!m[1] && !m[3]) || m[1] === '0') return null;
    const a = m[1] ? Number(m[1]) : 1;
    const b = m[2] ? (m[3] ? Number(m[3]) : Infinity) : a;
    if (b < a) return null;
    out.push([a, b]);
  }
  return out;
}

const cut: Command = {
  name: 'cut',
  summary: 'print selected fields (-f, split at -d, a tab by default) or characters (-c) of each line',
  usage: 'cut (-f LIST [-d DELIM] [-s] | -c LIST) [--complement] [--output-delimiter=S] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 's', values: 'fdcb', long: { 'fields=': 'f', 'delimiter=': 'd', 'characters=': 'c', 'bytes=': 'b', 'only-delimited': 's', complement: 'complement', 'output-delimiter=': 'od' } });
    if (typeof o === 'number') return o;
    const mode = o.has('f') ? 'f' : o.has('c') || o.has('b') ? 'c' : null;
    const spec = mode === 'f' ? o.get('f') : (o.get('c') ?? o.get('b'));
    if (!mode || spec === undefined) return usageError(ctx, 'you must specify a list of bytes, characters, or fields');
    const list = ranges(spec);
    if (!list) return usageError(ctx, `invalid field range`);
    const delim = o.get('d') ?? '\t';
    if (mode === 'f' && [...delim].length !== 1) return usageError(ctx, 'the delimiter must be a single character');
    const outDelim = o.get('od') ?? (mode === 'f' ? delim : '');
    const pick = (n: number) => list.some(([a, b]) => n >= a && n <= b) !== o.has('complement');
    return inputs(ctx, o.args, async (data) => {
      const { lines } = splitLines(text(data));
      const res: string[] = [];
      for (const l of lines) {
        if (mode === 'c') {
          res.push([...l].filter((_, i) => pick(i + 1)).join(''));
          continue;
        }
        if (!l.includes(delim)) {
          if (!o.has('s')) res.push(l);
          continue;
        }
        res.push(l.split(delim).filter((_, i) => pick(i + 1)).join(outDelim));
      }
      await out(ctx, joinLines(res));
    });
  }
};

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const DIGIT = '0123456789';
/** tr's [:classes:] */
const TR_CLASSES = new Map([
  ['upper', UPPER],
  ['lower', LOWER],
  ['digit', DIGIT],
  ['alpha', UPPER + LOWER],
  ['alnum', UPPER + LOWER + DIGIT],
  ['space', ' \t\n\r\f\v'],
  ['blank', ' \t'],
  ['punct', '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'],
  ['xdigit', '0123456789ABCDEFabcdef']
]);

/** tr's sets: ranges, [:classes:], escapes, as a list of characters */
function trSet(s: string): string[] | null {
  const chars: string[] = [];
  const src = cEscapes(s).text;
  const all = [...src];
  for (let i = 0; ; i++) {
    const c = all[i];
    if (c === undefined) break;
    const rest = all.slice(i).join('');
    const cls = /^\[:([a-z]+):\]/.exec(rest);
    if (cls) {
      const [whole, name = ''] = cls;
      const members = TR_CLASSES.get(name);
      if (members === undefined) return null;
      chars.push(...members);
      i += whole.length - 1;
      continue;
    }
    const end = all[i + 2];
    if (all[i + 1] === '-' && end !== undefined) {
      const a = c.codePointAt(0) ?? 0;
      const b = end.codePointAt(0) ?? 0;
      if (b < a) return null;
      for (let p = a; p <= b; p++) chars.push(String.fromCodePoint(p));
      i += 2;
      continue;
    }
    chars.push(c);
  }
  return chars;
}

const tr: Command = {
  name: 'tr',
  summary: 'replace (SET1 by SET2), delete (-d) or squeeze (-s) characters of stdin',
  usage: 'tr [-cds] SET1 [SET2]',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'cdsC', long: { delete: 'd', 'squeeze-repeats': 's', complement: 'c' } });
    if (typeof o === 'number') return o;
    const [a, b] = o.args;
    const del = o.has('d');
    const squeeze = o.has('s');
    if (a === undefined) return usageError(ctx, 'missing operand');
    if (!del && !squeeze && b === undefined) return usageError(ctx, `missing operand after '${a}'\nTwo strings must be given when translating.`);
    if (o.args.length > (del && !squeeze ? 1 : 2)) return usageError(ctx, `extra operand '${o.args[del && !squeeze ? 1 : 2]}'`);
    const set1 = trSet(a);
    const set2 = b === undefined ? [] : trSet(b);
    if (!set1 || !set2) return fail(ctx, 'invalid set');
    // What translating puts for a character past SET2's end
    let pad: string | undefined;
    if (!del && b !== undefined) {
      pad = set2.at(-1);
      if (pad === undefined) return fail(ctx, 'when not truncating set1, string2 must be non-empty');
    }
    const complement = o.has('c') || o.has('C');
    const in1 = (c: string) => set1.includes(c) !== complement;
    const s = text(await readAll(ctx.stdin, ctx.maxBuffer));
    let res = '';
    const squeezeSet = del ? set2 : b !== undefined ? set2 : set1;
    for (const c of s) {
      let ch: string | null = c;
      if (del && in1(c)) ch = null;
      else if (pad !== undefined && in1(c)) ch = complement ? pad : (set2[set1.indexOf(c)] ?? pad);
      if (ch === null) continue;
      if (squeeze && squeezeSet.includes(ch) && res.endsWith(ch)) continue;
      res += ch;
    }
    await out(ctx, res);
    return 0;
  }
};

const paste: Command = {
  name: 'paste',
  summary: 'join the lines of files side by side (tab-separated; -d separators, -s one file per line)',
  usage: 'paste [-s] [-d LIST] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 's', values: 'd', long: { serial: 's', 'delimiters=': 'd' } });
    if (typeof o === 'number') return o;
    const delims = [...cEscapes(o.get('d') ?? '\t').text.replace(/\\0/g, '')];
    const cols: string[][] = [];
    const code = await inputs(ctx, o.args, async (data) => {
      cols.push(splitLines(text(data)).lines);
    });
    if (code) return code;
    const join = (parts: string[]) => parts.reduce((acc, p, i) => (i ? acc + (delims.length ? delims[(i - 1) % delims.length] : '') + p : p), '');
    if (o.has('s')) await out(ctx, joinLines(cols.map(join)));
    else {
      const n = Math.max(0, ...cols.map((c) => c.length));
      await out(ctx, joinLines(Array.from({ length: n }, (_, i) => join(cols.map((c) => c[i] ?? '')))));
    }
    return 0;
  }
};

const echo: Command = {
  name: 'echo',
  summary: 'print its arguments (-n no newline, -e read backslash escapes)',
  usage: 'echo [-neE] [ARG]...',
  async run(ctx) {
    const args = ctx.argv.slice(1);
    let newline = true;
    let escapes = false;
    let first = 0;
    for (const a of args) {
      if (!/^-[neE]+$/.test(a)) break;
      first++;
      if (a.includes('n')) newline = false;
      if (a.includes('e')) escapes = true;
      if (a.includes('E')) escapes = false;
    }
    let s = args.slice(first).join(' ');
    if (escapes) {
      const r = cEscapes(s, true);
      s = r.text;
      if (r.stop) newline = false;
    }
    await out(ctx, newline ? `${s}\n` : s);
    return 0;
  }
};

/** printf's format, applied to the arguments (again while some are left) */
async function format(ctx: CommandContext, fmt: string, args: string[]): Promise<{ text: string; code: number }> {
  let res = '';
  let code = 0;
  let i = 0;
  const next = () => args[i++];
  const numberOf = async (a: string | undefined, float: boolean): Promise<number> => {
    if (a === undefined || a === '') return 0;
    if (/^['"]/.test(a)) return a.codePointAt(1) ?? 0;
    const v = float ? Number(a) : /^[-+]?0[xX][0-9a-fA-F]+$/.test(a) ? parseInt(a, 16) : /^[-+]?0[0-7]+$/.test(a) ? parseInt(a, 8) : Number(a);
    if (Number.isNaN(v) || (!float && !Number.isInteger(v))) {
      await ctx.stderr.write(`printf: ${a}: invalid number\n`);
      code = 1;
      const m = /^[-+]?[0-9]+/.exec(a);
      return m ? Number(m[0]) : 0;
    }
    return v;
  };
  do {
    const start = i;
    for (let j = 0; j < fmt.length; j++) {
      const c = fmt[j];
      if (c === '\\') {
        // A backslash at the end stays as it is
        const seq = /^\\(?:[0-7]{1,3}|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|.)/s.exec(fmt.slice(j))?.[0] ?? c;
        const e = cEscapes(seq, true);
        res += e.text;
        if (e.stop) return { text: res, code };
        j += seq.length - 1;
        continue;
      }
      if (c !== '%') {
        res += c;
        continue;
      }
      const m = /^%([-+ 0#]*)(\*|[0-9]+)?(?:\.(\*|[0-9]*))?([diouxXfFeEgGcsbq%])/.exec(fmt.slice(j));
      if (!m) {
        res += c;
        continue;
      }
      j += m[0].length - 1;
      // flags and the conversion always take part in a match
      const [, flags = '', w, p, conv = ''] = m;
      if (conv === '%') {
        res += '%';
        continue;
      }
      const width = w === '*' ? await numberOf(next(), false) : w ? Number(w) : 0;
      const prec = p === '*' ? await numberOf(next(), false) : p !== undefined ? Number(p || 0) : undefined;
      const arg = next();
      let s: string;
      switch (conv) {
        case 's':
          s = arg ?? '';
          if (prec !== undefined) s = s.slice(0, prec);
          break;
        case 'b':
          s = cEscapes(arg ?? '', true).text;
          break;
        case 'q':
          s = arg ?? '';
          if (!/^[\w@%+=:,./-]+$/.test(s)) s = `'${s.replace(/'/g, "'\\''")}'`;
          break;
        case 'c':
          s = (arg ?? '').charAt(0);
          break;
        case 'd':
        case 'i':
        case 'u': {
          const v = Math.trunc(await numberOf(arg, false));
          s = String(Math.abs(v));
          if (prec !== undefined) s = s.padStart(prec, '0');
          s = (v < 0 ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '') + s;
          break;
        }
        case 'o':
        case 'x':
        case 'X': {
          const v = Math.trunc(await numberOf(arg, false));
          s = (v < 0 ? BigInt.asUintN(64, BigInt(v)) : BigInt(v)).toString(conv === 'o' ? 8 : 16);
          if (conv === 'X') s = s.toUpperCase();
          if (flags.includes('#') && v) s = (conv === 'o' ? '0' : conv === 'x' ? '0x' : '0X') + s;
          break;
        }
        default: {
          const v = await numberOf(arg, true);
          const pr = prec ?? 6;
          if (conv === 'f' || conv === 'F') s = v.toFixed(pr);
          else if (conv === 'e' || conv === 'E') s = v.toExponential(pr).replace(/e([+-])(\d)$/, 'e$10$2');
          else s = String(Number(v.toPrecision(pr || 1)));
          if (conv === 'E' || conv === 'G') s = s.toUpperCase();
          if (v >= 0 && flags.includes('+')) s = `+${s}`;
        }
      }
      if (s.length < width) {
        if (flags.includes('-')) s = s.padEnd(width);
        else if (flags.includes('0') && /[diouxXfFeEgG]/.test(conv) && prec === undefined) {
          const sign = /^[-+ ]/.exec(s)?.[0] ?? '';
          s = sign + s.slice(sign.length).padStart(width - sign.length, '0');
        } else s = s.padStart(width);
      }
      res += s;
    }
    if (i === start) break;
  } while (i < args.length);
  return { text: res, code };
}

const printf: Command = {
  name: 'printf',
  summary: 'print arguments by a format (%s %d %f %x %c %b %q, widths, \\n)',
  usage: 'printf FORMAT [ARG]...',
  async run(ctx) {
    const args = ctx.argv.slice(1);
    if (args[0] === '--') args.shift();
    const [fmt, ...rest] = args;
    if (fmt === undefined) {
      await ctx.stderr.write('printf: usage: printf [-v var] format [arguments]\n');
      return 2;
    }
    if (fmt === '-v') {
      await ctx.stderr.write('printf: not supported in this shell: -v\n');
      return 2;
    }
    const r = await format(ctx, fmt, rest);
    await out(ctx, r.text);
    return r.code;
  }
};

interface SeqOperand {
  /** Its characters as seq prints it in full: no '+', '5.' as '5', '.5' as '0.5' */
  width: number;
  decimals: number;
}

const seqOperand = (a: string): SeqOperand => {
  const t = a.replace(/^\+/, '');
  const dot = t.indexOf('.');
  if (dot < 0) return { width: t.length, decimals: 0 };
  const decimals = t.length - dot - 1;
  return { width: t.length + (!decimals ? -1 : dot === 0 || t[dot - 1] === '-' ? 1 : 0), decimals };
};

const seq: Command = {
  name: 'seq',
  summary: 'print a sequence of numbers: seq LAST, seq FIRST LAST, seq FIRST STEP LAST',
  usage: 'seq [-w] [-s SEP] [FIRST [STEP]] LAST',
  async run(ctx) {
    const args: string[] = [];
    let sep = '\n';
    let wide = false;
    // An option's argument is taken from the same iterator
    const argv = ctx.argv.slice(1).values();
    for (const a of argv) {
      if (a === '-s') sep = argv.next().value ?? '';
      else if (a.startsWith('-s')) sep = a.slice(2);
      else if (a === '-w') wide = true;
      else if (/^-[^0-9.]/.test(a)) return usageError(ctx, `invalid option -- '${a[1]}'`);
      else args.push(a);
    }
    const [x, y, z, extra] = args;
    if (x === undefined) return usageError(ctx, 'missing operand');
    if (extra !== undefined) return usageError(ctx, `extra operand '${extra}'`);
    for (const a of args) if (!/^[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)$/.test(a)) return usageError(ctx, `invalid floating point argument: '${a}'`);
    const [first, step, last] = y === undefined ? ['1', '1', x] : z === undefined ? [x, '1', y] : [x, y, z];
    const f = seqOperand(first);
    const l = seqOperand(last);
    const decimals = Math.max(f.decimals, seqOperand(step).decimals);
    // -w: as GNU seq, the width of FIRST or LAST as written, given `decimals` decimals, whichever is wider; known before
    // the first number, so every batch is padded alike
    const widthOf = (o: SeqOperand) => o.width + decimals - o.decimals + (!o.decimals && decimals ? 1 : 0) - (o.decimals && !decimals ? 1 : 0);
    const width = wide ? Math.max(widthOf(f), widthOf(l)) : 0;
    const a = Number(first);
    const s = Number(step);
    const b = Number(last);
    if (s === 0) return usageError(ctx, `invalid Zero increment value: '${step}'`);
    // In batches, so a long sequence streams
    const items: string[] = [];
    let printed = false;
    const write = async () => {
      await out(ctx, (printed ? sep : '') + items.splice(0).join(sep));
      printed = true;
    };
    for (let k = 0; ; k++) {
      const v = a + k * s;
      if (s > 0 ? v > b + 1e-10 : v < b - 1e-10) break;
      const n = v.toFixed(decimals);
      // As printf's %0*f: the zeros go after a minus
      items.push(n.startsWith('-') ? `-${n.slice(1).padStart(width - 1, '0')}` : n.padStart(width, '0'));
      if (items.length === 10000) await write();
    }
    if (items.length) await write();
    if (printed) await out(ctx, '\n');
    return 0;
  }
};

const tee: Command = {
  name: 'tee',
  summary: 'copy stdin to stdout and to files (-a add to them)',
  usage: 'tee [-a] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'a', long: { append: 'a' } });
    if (typeof o === 'number') return o;
    const data = await readAll(ctx.stdin, ctx.maxBuffer);
    let code = 0;
    for (const f of o.args) {
      try {
        const st = await statOf(ctx, f);
        if (st?.kind === 'dir') throw Object.assign(new Error(), { code: 'EISDIR' });
        await ctx.fs.write(resolvePath(ctx.cwd, f), data, { append: o.has('a') });
      } catch (e) {
        code = await fail(ctx, `${f}: ${strerror(e)}`);
      }
    }
    await out(ctx, data);
    return code;
  }
};

const base64: Command = {
  name: 'base64',
  summary: 'encode a file in base64, or decode it (-d)',
  usage: 'base64 [-d] [-w COLS] [FILE]',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'di', values: 'w', long: { decode: 'd', 'wrap=': 'w', 'ignore-garbage': 'i' } });
    if (typeof o === 'number') return o;
    if (o.args.length > 1) return usageError(ctx, `extra operand '${o.args[1]}'`);
    return inputs(ctx, o.args, async (data) => {
      if (o.has('d')) {
        const s = text(data).replace(/\s+/g, '');
        try {
          const bin = atob(s);
          await out(ctx, Uint8Array.from(bin, (c) => c.charCodeAt(0)));
        } catch {
          await fail(ctx, 'invalid input');
        }
        return;
      }
      let bin = '';
      for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
      const enc = btoa(bin);
      const wrap = Number(o.get('w') ?? 76);
      await out(ctx, wrap ? `${enc.match(new RegExp(`.{1,${wrap}}`, 'g'))?.join('\n') ?? ''}\n` : enc);
    });
  }
};

const sha256sum: Command = {
  name: 'sha256sum',
  summary: "print each file's SHA-256 checksum",
  usage: 'sha256sum [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, {});
    if (typeof o === 'number') return o;
    return inputs(ctx, o.args, async (data, name) => {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data.slice()));
      await out(ctx, `${[...hash].map((b) => b.toString(16).padStart(2, '0')).join('')}  ${name}\n`);
    });
  }
};

/** od's output types: a kind (c, or o d u x and a size in bytes), its field width, and whether a >text< trailer follows */
interface OdType {
  kind: string;
  size: number;
  width: number;
  z: boolean;
}

/** The types -b, -c, -d, -o, -s and -x stand for */
const OD_FLAGS: Record<string, string> = { b: 'o1', c: 'c', d: 'u2', o: 'o2', s: 'd2', x: 'x2' };
const OD_SIZES: Record<string, number> = { '': 4, C: 1, S: 2, I: 4, L: 8, 1: 1, 2: 2, 4: 4, 8: 8 };
const OD_ESCAPES: Record<number, string> = { 0: '\\0', 7: '\\a', 8: '\\b', 9: '\\t', 10: '\\n', 11: '\\v', 12: '\\f', 13: '\\r' };

/** A -t type string's types (x1z, c, d2, ox1…), or what is wrong with it */
function odTypes(t: string): OdType[] | string {
  const types: OdType[] = [];
  for (let rest = t; rest; ) {
    const m = /^(?:c|([doux])([CSIL]|\d*))(z?)/.exec(rest);
    if (!m) return `invalid character '${rest[0]}' in type string '${t}'`;
    // The size takes part whenever the kind does
    const [whole, conv, sizeName = '', z] = m;
    const size = conv ? OD_SIZES[sizeName] : 1;
    if (!size) return `invalid type string '${t}';\nthis system doesn't provide a ${sizeName}-byte integral type`;
    const bits = 8 * size;
    const kind = conv ?? 'c';
    const width = kind === 'c' ? 3 : kind === 'o' ? Math.ceil(bits / 3) : kind === 'x' ? 2 * size : kind === 'u' ? String(2n ** BigInt(bits) - 1n).length : String(-(2n ** BigInt(bits - 1))).length;
    types.push({ kind, size, width, z: !!z });
    rest = rest.slice(whole.length);
  }
  return types;
}

/** -j's and -N's counts: decimal, 0x hex or 0 octal, with b (512), k (1024) or m */
function odCount(v: string): number | undefined {
  const m = /^(0x[\da-f]+|0[0-7]*|[1-9]\d*)([bkm]?)$/i.exec(v);
  if (!m) return undefined;
  const [, n = '', unit = ''] = m;
  return Number(n.length > 1 && n.startsWith('0') && !/x/i.test(n) ? parseInt(n, 8) : n) * ({ b: 512, k: 1024, m: 1048576 }[unit.toLowerCase()] ?? 1);
}

const od: Command = {
  name: 'od',
  summary: 'dump bytes as octal (by default), hex (-x, -t x1), decimal (-t d1) or characters (-c), each line at its offset',
  usage: 'od [-bcdosvx] [-A d|o|x|n] [-t TYPE]... [-j SKIP] [-N COUNT] [-w BYTES] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'bcdosvx', values: 'AtjNw' });
    if (typeof o === 'number') return o;
    const specs = o.order.flatMap(({ k, v }) => {
      const t = k === 't' ? v : OD_FLAGS[k];
      return t ? [t] : [];
    });
    const types: OdType[] = [];
    for (const t of specs.length ? specs : ['o2']) {
      const got = odTypes(t);
      if (typeof got === 'string') return fail(ctx, got);
      types.push(...got);
    }
    const radix = o.get('A') ?? 'o';
    if (!/^[doxn]$/.test(radix)) return fail(ctx, `invalid output address radix '${radix[0]}'; it must be one character from [doxn]`);
    const countOf = (k: string, def: number) => {
      const v = o.get(k);
      return v === undefined ? def : odCount(v);
    };
    const invalid = (k: string) => fail(ctx, `invalid -${k} argument '${o.get(k)}'`);
    const skip = countOf('j', 0);
    if (skip === undefined) return invalid('j');
    const limit = countOf('N', Infinity);
    if (limit === undefined) return invalid('N');
    const perLine = countOf('w', 16);
    if (!perLine || types.some((t) => perLine % t.size)) return invalid('w');
    const parts: Uint8Array[] = [];
    const code = await inputs(ctx, o.args, async (data) => void parts.push(data));
    const all = concat(parts);
    if (skip > all.length) return fail(ctx, 'cannot skip past end of combined input');
    const data = all.subarray(skip, skip + limit);
    const address = (n: number) => (radix === 'n' ? '' : n.toString({ d: 10, o: 8, x: 16 }[radix]).padStart(radix === 'x' ? 6 : 7, '0'));
    const pad = ' '.repeat(address(0).length);
    // GNU lines the types' columns up: each takes the widest type's line, and its fields share the spaces left over
    const lineWidth = Math.max(...types.map((t) => (t.width + 1) * (perLine / t.size)));
    let s = '';
    let last: Uint8Array | undefined;
    let starred = false;
    for (let at = 0; at < data.length; at += perLine) {
      const line = data.subarray(at, at + perLine);
      if (!o.has('v') && last && line.length === perLine && last.every((b, i) => b === line[i])) {
        if (!starred) s += '*\n';
        starred = true;
        continue;
      }
      last = line;
      starred = false;
      types.forEach((t, ti) => {
        const fields = perLine / t.size;
        const spare = lineWidth - t.width * fields;
        const blank = Math.floor((perLine - line.length) / t.size);
        const block = new Uint8Array(perLine);
        block.set(line);
        const view = new DataView(block.buffer);
        s += ti ? pad : address(skip + at);
        let left = spare;
        for (let i = fields; i > blank; i--) {
          const next = Math.floor((spare * (i - 1)) / fields);
          const off = (fields - i) * t.size;
          let field: string;
          if (t.kind === 'c') {
            const c = view.getUint8(off);
            field = OD_ESCAPES[c] ?? (c > 31 && c < 127 ? String.fromCharCode(c) : c.toString(8).padStart(3, '0'));
          } else {
            const big = t.size === 8 ? view.getBigUint64(off, true) : BigInt(t.size === 4 ? view.getUint32(off, true) : t.size === 2 ? view.getUint16(off, true) : view.getUint8(off));
            const bits = BigInt(8 * t.size);
            const n = t.kind === 'd' ? BigInt.asIntN(Number(bits), big) : big;
            field = t.kind === 'o' || t.kind === 'x' ? n.toString(t.kind === 'o' ? 8 : 16).padStart(t.width, '0') : String(n);
          }
          s += field.padStart(left - next + t.width);
          left = next;
        }
        if (t.z) s += `${' '.repeat(blank * t.width + Math.floor((spare * blank) / fields))}  >${Array.from(line, (c) => (c > 31 && c < 127 ? String.fromCharCode(c) : '.')).join('')}<`;
        s += '\n';
      });
    }
    if (radix !== 'n') s += `${address(skip + data.length)}\n`;
    await out(ctx, s);
    return code;
  }
};

const trueCmd: Command = { name: 'true', summary: 'do nothing, successfully', usage: 'true', run: async () => 0 };
const falseCmd: Command = { name: 'false', summary: 'do nothing, unsuccessfully', usage: 'false', run: async () => 1 };

const pwd: Command = {
  name: 'pwd',
  summary: 'print the working folder',
  usage: 'pwd',
  async run(ctx) {
    await out(ctx, `${ctx.cwd}\n`);
    return 0;
  }
};

export const TEXT_COMMANDS: Command[] = [cat, head, tail, nl, tac, wc, sort, uniq, cut, tr, paste, echo, printf, seq, tee, base64, od, sha256sum, trueCmd, falseCmd, pwd];

