// Commands that read and write text: cat, head, tail, nl, tac, wc, sort, uniq, cut, tr, paste, echo, printf, seq, tee,
// base64, sha256sum, true, false, pwd.
import { enoent, fail, opts, quoteName, resolvePath, statOf, strerror } from '../args';
import { bytes, joinLines, readAll, readLine, splitLines, text, usageError } from '../io';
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

const cat: Command = {
  name: 'cat',
  summary: 'print files one after another',
  usage: 'cat [-n] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'n', long: { number: 'n' } });
    if (typeof o === 'number') return o;
    let n = 0;
    return inputs(ctx, o.args, async (data) => {
      if (!o.has('n')) return out(ctx, data);
      const { lines, last } = splitLines(text(data));
      await out(ctx, lines.map((l, i) => `${String(++n).padStart(6)}\t${l}${i < lines.length - 1 || last ? '\n' : ''}`).join(''));
    });
  }
};

/** head's and tail's -n and -c: a count; +N (tail: from line N); -N (head: all but the last N) */
function count(v: string | undefined): { n: number; from: boolean; allBut: boolean } | null {
  if (v === undefined) return { n: 10, from: false, allBut: false };
  const m = /^([+-]?)([0-9]+)([kKmM]?)$/.exec(v);
  if (!m) return null;
  const mult = { '': 1, k: 1024, K: 1024, m: 1048576, M: 1048576 }[m[3]]!;
  return { n: Number(m[2]) * mult, from: m[1] === '+', allBut: m[1] === '-' };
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

const wc: Command = {
  name: 'wc',
  summary: 'count lines, words and bytes (or characters) of files',
  usage: 'wc [-lwcm] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'lwcm', long: { lines: 'l', words: 'w', bytes: 'c', chars: 'm' } });
    if (typeof o === 'number') return o;
    let which = ['l', 'w', 'm', 'c'].filter((k) => o.has(k));
    if (!which.length) which = ['l', 'w', 'c'];
    const rows: { counts: number[]; name?: string }[] = [];
    const total = which.map(() => 0);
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
      const counts = which.map((k) => (k === 'l' ? data.filter((b) => b === 10).length : k === 'c' ? data.length : k === 'm' ? [...s].length : s.split(/\s+/).filter(Boolean).length));
      counts.forEach((v, i) => (total[i] += v));
      rows.push({ counts, name: o.args.length ? f : undefined });
    }
    if (files.length > 1) rows.push({ counts: total, name: 'total' });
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
  return Number(m[1]) * 1024 ** ' KMGTPE'.indexOf(m[2].toUpperCase() || ' ');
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
      for (let i = 1; i < lines.length; i++)
        if (byKeys(lines[i - 1], lines[i]) > 0 || (byKeys(lines[i - 1], lines[i]) === 0 && last(lines[i - 1], lines[i]) > 0)) {
          await fail(ctx, `-:${i + 1}: disorder: ${lines[i]}`);
          return 1;
        }
      return 0;
    }
    lines.sort((a, b) => byKeys(a, b) || last(a, b));
    const kept = o.has('u') ? lines.filter((l, i) => i === 0 || byKeys(lines[i - 1], l) !== 0) : lines;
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
    if (o.args.length > 2) return usageError(ctx, `extra operand '${o.args[2]}'`);
    let data: Uint8Array;
    try {
      data = await readInput(ctx, o.args[0] ?? '-');
    } catch (e) {
      return fail(ctx, `${quoteName(o.args[0])}: ${strerror(e)}`);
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
    if (o.args[1] !== undefined) {
      try {
        await ctx.fs.write(resolvePath(ctx.cwd, o.args[1]), bytes(result));
      } catch (e) {
        return fail(ctx, `${o.args[1]}: ${strerror(e)}`);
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
    const mode = o.has('f') ? 'f' : o.has('c') ? 'c' : o.has('b') ? 'c' : null;
    if (!mode) return usageError(ctx, 'you must specify a list of bytes, characters, or fields');
    const list = ranges(o.get(mode === 'f' ? 'f' : o.has('c') ? 'c' : 'b')!);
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

/** tr's sets: ranges, [:classes:], escapes, as a list of characters */
function trSet(s: string): string[] | null {
  const chars: string[] = [];
  const src = cEscapes(s).text;
  const classes: Record<string, string> = {
    upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    lower: 'abcdefghijklmnopqrstuvwxyz',
    digit: '0123456789',
    space: ' \t\n\r\f\v',
    blank: ' \t',
    punct: '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~',
    xdigit: '0123456789ABCDEFabcdef'
  };
  classes.alpha = classes.upper + classes.lower;
  classes.alnum = classes.alpha + classes.digit;
  const all = [...src];
  for (let i = 0; i < all.length; i++) {
    const rest = all.slice(i).join('');
    const cls = /^\[:([a-z]+):\]/.exec(rest);
    if (cls) {
      if (!(cls[1] in classes)) return null;
      chars.push(...classes[cls[1]]);
      i += cls[0].length - 1;
      continue;
    }
    if (all[i + 1] === '-' && i + 2 < all.length) {
      const a = all[i].codePointAt(0)!;
      const b = all[i + 2].codePointAt(0)!;
      if (b < a) return null;
      for (let c = a; c <= b; c++) chars.push(String.fromCodePoint(c));
      i += 2;
      continue;
    }
    chars.push(all[i]);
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
    const complement = o.has('c') || o.has('C');
    const in1 = (c: string) => set1.includes(c) !== complement;
    const s = text(await readAll(ctx.stdin, ctx.maxBuffer));
    let res = '';
    const squeezeSet = del ? set2 : b !== undefined ? set2 : set1;
    for (const c of s) {
      let ch: string | null = c;
      if (del && in1(c)) ch = null;
      else if (!del && b !== undefined && in1(c)) ch = complement ? set2.at(-1)! : (set2[set1.indexOf(c)] ?? set2.at(-1)!);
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
    while (args.length && /^-[neE]+$/.test(args[0])) {
      const a = args.shift()!;
      if (a.includes('n')) newline = false;
      if (a.includes('e')) escapes = true;
      if (a.includes('E')) escapes = false;
    }
    let s = args.join(' ');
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
        const m = /^\\(?:[0-7]{1,3}|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|.)/.exec(fmt.slice(j))!;
        const e = cEscapes(m[0], true);
        res += e.text;
        if (e.stop) return { text: res, code };
        j += m[0].length - 1;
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
      const [, flags, w, p, conv] = m;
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
          s = /^[\w@%+=:,./-]+$/.test(arg ?? '') ? arg! : `'${(arg ?? '').replace(/'/g, "'\\''")}'`;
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
          const sign = /^[-+ ]/.test(s) ? s[0] : '';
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
    if (!args.length) {
      await ctx.stderr.write('printf: usage: printf [-v var] format [arguments]\n');
      return 2;
    }
    if (args[0] === '-v') {
      await ctx.stderr.write('printf: not supported in this shell: -v\n');
      return 2;
    }
    const r = await format(ctx, args[0], args.slice(1));
    await out(ctx, r.text);
    return r.code;
  }
};

const seq: Command = {
  name: 'seq',
  summary: 'print a sequence of numbers: seq LAST, seq FIRST LAST, seq FIRST STEP LAST',
  usage: 'seq [-w] [-s SEP] [FIRST [STEP]] LAST',
  async run(ctx) {
    const args: string[] = [];
    let sep = '\n';
    let wide = false;
    const argv = ctx.argv.slice(1);
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '-s') sep = argv[++i] ?? '';
      else if (a.startsWith('-s')) sep = a.slice(2);
      else if (a === '-w') wide = true;
      else if (/^-[^0-9.]/.test(a)) return usageError(ctx, `invalid option -- '${a[1]}'`);
      else args.push(a);
    }
    if (!args.length) return usageError(ctx, 'missing operand');
    if (args.length > 3) return usageError(ctx, `extra operand '${args[3]}'`);
    for (const a of args) if (!/^[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)$/.test(a)) return usageError(ctx, `invalid floating point argument: '${a}'`);
    const [first, step, last] = args.length === 1 ? ['1', '1', args[0]] : args.length === 2 ? [args[0], '1', args[1]] : args;
    const decimals = Math.max(...[first, step].map((a) => (a.includes('.') ? a.split('.')[1].length : 0)));
    const [a, s, b] = [first, step, last].map(Number);
    if (s === 0) return usageError(ctx, `invalid Zero increment value: '${step}'`);
    const items: string[] = [];
    for (let k = 0; ; k++) {
      const v = a + k * s;
      if (s > 0 ? v > b + 1e-10 : v < b - 1e-10) break;
      items.push(v.toFixed(decimals));
      if (items.length % 10000 === 0) {
        await out(ctx, items.splice(0).join(sep) + sep);
      }
    }
    if (wide) {
      const width = Math.max(...items.map((x) => x.length), (b.toFixed(decimals)).length);
      for (let i = 0; i < items.length; i++) items[i] = items[i].startsWith('-') ? `-${items[i].slice(1).padStart(width - 1, '0')}` : items[i].padStart(width, '0');
    }
    if (items.length) await out(ctx, `${items.join(sep)}\n`);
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

export const TEXT_COMMANDS: Command[] = [cat, head, tail, nl, tac, wc, sort, uniq, cut, tr, paste, echo, printf, seq, tee, base64, sha256sum, trueCmd, falseCmd, pwd];

