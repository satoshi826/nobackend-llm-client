// Commands on files and folders: ls, stat, tree, du, file, realpath, basename, dirname, touch, mkdir, cp, mv, rm,
// rmdir, test and [.
import { baseName, enoent, errno, fail, fileTest, human, intTest, joinPath, opts, resolvePath, statOf, strerror } from '../args';
import { text, usageError } from '../io';
import type { Command, CommandContext, ShellStat } from '../types';

const out = (ctx: CommandContext, s: string) => ctx.stdout.write(s);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const errOf = (code: string) => Object.assign(new Error(code), { code });

/** -rw-r--r-- */
export function modeString(s: ShellStat): string {
  const bits = 'rwxrwxrwx';
  let m = s.kind === 'dir' ? 'd' : '-';
  for (let i = 0; i < 9; i++) m += s.mode & (1 << (8 - i)) ? bits[i] : '-';
  return m;
}

/** 2026-12-01 10:02 in local time */
function date(ms: number, seconds = false): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}${seconds ? `:${p(d.getSeconds())}` : ''}`;
}

interface Item {
  name: string;
  stat: ShellStat;
}

const ls: Command = {
  name: 'ls',
  summary: 'list folders (-l long: mode, owner, size, time; -a hidden; -R recursive; -t by time; -S by size)',
  usage: 'ls [-1aAdFhlprRStr] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: '1aAdFhlpRrSt', code: 2, long: { all: 'a', 'almost-all': 'A', directory: 'd', classify: 'F', 'human-readable': 'h', recursive: 'R', reverse: 'r' } });
    if (typeof o === 'number') return o;
    const all = o.has('a');
    const hidden = all || o.has('A');
    const long = o.has('l');
    const columns = ctx.tty && !long && !o.has('1');
    const order = (items: Item[]) => {
      items.sort((a, b) => (o.has('t') ? b.stat.mtime - a.stat.mtime : 0) || (o.has('S') ? b.stat.size - a.stat.size : 0) || cmp(a.name, b.name));
      if (o.has('r')) items.reverse();
      return items;
    };
    const mark = (i: Item) => (i.stat.kind === 'dir' && (o.has('F') || o.has('p')) ? '/' : '');
    const notes = new Map<string, string>();
    const print = async (items: Item[]) => {
      for (const i of items) if (i.stat.note) notes.set(i.stat.owner, i.stat.note);
      if (long) {
        const rows = items.map((i) => ({ i, size: i.stat.kind === 'dir' ? '-' : o.has('h') ? human(i.stat.size) : String(i.stat.size) }));
        const ow = Math.max(0, ...items.map((i) => i.stat.owner.length));
        const sw = Math.max(0, ...rows.map((r) => r.size.length));
        await out(ctx, rows.map(({ i, size }) => `${modeString(i.stat)} ${i.stat.owner.padEnd(ow)} ${size.padStart(sw)} ${date(i.stat.mtime)} ${i.name}${mark(i)}\n`).join(''));
        return;
      }
      const names = items.map((i) => i.name + mark(i));
      if (!columns || !names.length) {
        await out(ctx, names.map((n) => `${n}\n`).join(''));
        return;
      }
      const width = Math.max(...names.map((n) => n.length)) + 2;
      const cols = Math.max(1, Math.floor(80 / width));
      const rows = Math.ceil(names.length / cols);
      for (let r = 0; r < rows; r++) {
        let line = '';
        for (let c = 0; c < cols; c++) {
          const n = names[c * rows + r];
          if (n !== undefined) line += (c * rows + r + rows < names.length ? n.padEnd(width) : n);
        }
        await out(ctx, `${line.trimEnd()}\n`);
      }
    };
    const args = o.args.length ? o.args : ['.'];
    let code = 0;
    const files: Item[] = [];
    const dirs: Item[] = [];
    for (const a of args) {
      let st: ShellStat | null;
      try {
        st = await statOf(ctx, a);
      } catch (e) {
        st = null;
        await fail(ctx, `cannot access '${a}': ${strerror(e)}`);
        code = 2;
        continue;
      }
      if (!st) {
        await fail(ctx, `cannot access '${a}': No such file or directory`);
        code = 2;
        continue;
      }
      (st.kind === 'dir' && !o.has('d') ? dirs : files).push({ name: a, stat: st });
    }
    await print(order(files));
    const many = args.length > 1 || o.has('R');
    let first = !files.length;
    const listDir = async (d: Item) => {
      const path = resolvePath(ctx.cwd, d.name);
      let entries: Item[];
      try {
        entries = (await ctx.fs.readdir(path)).filter((e) => hidden || !e.name.startsWith('.'));
      } catch (e) {
        await fail(ctx, `cannot open directory '${d.name}': ${strerror(e)}`);
        code = 2;
        return;
      }
      if (all) {
        const parent = path === '/' ? d.stat : ((await ctx.fs.stat(resolvePath(path, '..'))) ?? d.stat);
        entries.push({ name: '.', stat: d.stat }, { name: '..', stat: parent });
      }
      if (many) await out(ctx, `${first ? '' : '\n'}${d.name}:\n`);
      first = false;
      await print(order(entries));
      if (o.has('R'))
        for (const e of entries) if (e.stat.kind === 'dir' && e.name !== '.' && e.name !== '..') await listDir({ name: joinPath(d.name, e.name), stat: e.stat });
    };
    for (const d of order(dirs)) await listDir(d);
    // On a terminal, what the files whose owner word has a note allow
    if (ctx.tty) for (const [owner, note] of notes) await out(ctx, `# ${owner}: ${note}\n`);
    return code;
  }
};

const stat: Command = {
  name: 'stat',
  summary: 'print what is known of files: size, type, mode, owner, time, and what it allows (-c FORMAT: %n %s %F %a %A %U %y %Y)',
  usage: 'stat [-c FORMAT] FILE...',
  async run(ctx) {
    const o = await opts(ctx, { values: 'c', long: { 'format=': 'c', 'printf=': 'c' } });
    if (typeof o === 'number') return o;
    if (!o.args.length) return usageError(ctx, 'missing operand');
    let code = 0;
    for (const f of o.args) {
      let s: ShellStat | null;
      try {
        s = await statOf(ctx, f);
        if (!s) throw enoent();
      } catch (e) {
        code = await fail(ctx, `cannot statx '${f}': ${strerror(e)}`);
        continue;
      }
      const type = s.kind === 'dir' ? 'directory' : s.size ? 'regular file' : 'regular empty file';
      const format = o.get('c');
      if (format !== undefined) {
        const fields: Record<string, string> = { n: f, s: String(s.size), F: type, a: s.mode.toString(8), A: modeString(s), U: s.owner, G: s.owner, y: date(s.mtime, true), Y: String(Math.floor(s.mtime / 1000)), '%': '%' };
        await out(ctx, `${format.replace(/%(.)/g, (m, c: string) => fields[c] ?? m)}\n`);
        continue;
      }
      await out(
        ctx,
        `  File: ${f}\n  Size: ${s.size}\tType: ${type}\nAccess: (${s.mode.toString(8).padStart(4, '0')}/${modeString(s)})  Owner: ${s.owner}\nModify: ${date(s.mtime, true)}\nRelation: ${s.owner}${s.note ? ` (${s.note})` : ''}\n`
      );
    }
    return code;
  }
};

const tree: Command = {
  name: 'tree',
  summary: 'draw folders as a tree (-L depth, -a hidden files)',
  usage: 'tree [-a] [-L LEVEL] [DIR]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'ad', values: 'L' });
    if (typeof o === 'number') return o;
    const depth = o.get('L') === undefined ? Infinity : Number(o.get('L'));
    if (!(depth > 0)) return fail(ctx, 'Invalid level, must be greater than 0.');
    let dirs = 0;
    let files = 0;
    let code = 0;
    const walk = async (path: string, prefix: string, level: number) => {
      if (level > depth) return;
      let entries = (await ctx.fs.readdir(path)).filter((e) => o.has('a') || !e.name.startsWith('.'));
      if (o.has('d')) entries = entries.filter((e) => e.stat.kind === 'dir');
      entries.sort((a, b) => cmp(a.name, b.name));
      for (const [i, e] of entries.entries()) {
        const last = i === entries.length - 1;
        await out(ctx, `${prefix}${last ? '└── ' : '├── '}${e.name}\n`);
        if (e.stat.kind === 'dir') {
          dirs++;
          await walk(joinPath(path, e.name), prefix + (last ? '    ' : '│   '), level + 1);
        } else files++;
      }
    };
    for (const a of o.args.length ? o.args : ['.']) {
      const s = await statOf(ctx, a).catch(() => null);
      if (s?.kind !== 'dir') {
        await out(ctx, `${a}  [error opening dir]\n`);
        code = 2;
        continue;
      }
      await out(ctx, `${a}\n`);
      await walk(resolvePath(ctx.cwd, a), '', 1);
    }
    await out(ctx, `\n${dirs} director${dirs === 1 ? 'y' : 'ies'}${o.has('d') ? '' : `, ${files} file${files === 1 ? '' : 's'}`}\n`);
    return code;
  }
};

const du: Command = {
  name: 'du',
  summary: 'print the size of folders (in 1K blocks; -h readable, -s only the totals, -a files too, -c a grand total)',
  usage: 'du [-achs] [FILE]...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'achsb', long: { all: 'a', total: 'c', 'human-readable': 'h', summarize: 's', 'apparent-size': 'A' } });
    if (typeof o === 'number') return o;
    const show = (n: number) => (o.has('h') ? human(n) : o.has('b') ? String(n) : String(Math.ceil(n / 1024)));
    let code = 0;
    let grand = 0;
    const walk = async (path: string, name: string, top: boolean): Promise<number> => {
      const s = await ctx.fs.stat(path);
      if (!s) return 0;
      let size = s.kind === 'file' ? (o.has('b') ? s.size : Math.ceil(s.size / 1024) * 1024) : 0;
      if (s.kind === 'dir')
        for (const e of await ctx.fs.readdir(path)) size += await walk(joinPath(path, e.name), joinPath(name, e.name), false);
      if (top || (!o.has('s') && (s.kind === 'dir' || o.has('a')))) await out(ctx, `${show(size)}\t${name}\n`);
      return size;
    };
    for (const a of o.args.length ? o.args : ['.']) {
      if (!(await statOf(ctx, a).catch(() => null))) {
        code = await fail(ctx, `cannot access '${a}': No such file or directory`);
        continue;
      }
      grand += await walk(resolvePath(ctx.cwd, a), a, true);
    }
    if (o.has('c')) await out(ctx, `${show(grand)}\ttotal\n`);
    return code;
  }
};

/** What `file` says of a file's content */
function kindOf(d: Uint8Array): string {
  const head = (sig: number[]) => sig.every((b, i) => d[i] === b);
  if (!d.length) return 'empty';
  if (head([0x89, 0x50, 0x4e, 0x47])) {
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    return d.length >= 24 ? `PNG image data, ${v.getUint32(16)} x ${v.getUint32(20)}` : 'PNG image data';
  }
  if (head([0xff, 0xd8, 0xff])) return 'JPEG image data';
  if (head([0x47, 0x49, 0x46, 0x38])) return 'GIF image data';
  if (head([0x52, 0x49, 0x46, 0x46]) && text(d.subarray(8, 12)) === 'WEBP') return 'RIFF (little-endian) data, Web/P image';
  if (head([0x25, 0x50, 0x44, 0x46])) return 'PDF document';
  if (head([0x50, 0x4b, 0x03, 0x04])) return 'Zip archive data';
  if (head([0x1f, 0x8b])) return 'gzip compressed data';
  if (d.includes(0)) return 'data';
  const s = text(d);
  if (s.includes('�')) return 'data';
  const charset = /^\p{ASCII}*$/u.test(s) ? 'ASCII text' : 'Unicode text, UTF-8 text';
  if (/^\s*<svg[\s>]/i.test(s) || /^<\?xml[^>]*>\s*<svg/i.test(s)) return 'SVG Scalable Vector Graphics image';
  if (/^\s*(<!doctype html|<html)/i.test(s)) return `HTML document, ${charset}`;
  if (/^\s*[[{]/.test(s)) {
    try {
      JSON.parse(s);
      return 'JSON text data';
    } catch {
      /* not JSON */
    }
  }
  return charset;
}

const file: Command = {
  name: 'file',
  summary: 'say what kind of content files have (text, PNG image, PDF …)',
  usage: 'file [-b] FILE...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'bL', long: { brief: 'b' } });
    if (typeof o === 'number') return o;
    if (!o.args.length) return usageError(ctx, 'missing operand');
    for (const f of o.args) {
      let kind: string;
      try {
        const s = await statOf(ctx, f);
        if (!s) throw enoent();
        kind = s.kind === 'dir' ? 'directory' : kindOf(await ctx.fs.read(resolvePath(ctx.cwd, f)));
      } catch (e) {
        kind = `cannot open \`${f}' (${strerror(e)})`;
      }
      await out(ctx, o.has('b') ? `${kind}\n` : `${f}: ${kind}\n`);
    }
    return 0;
  }
};

const realpath: Command = {
  name: 'realpath',
  summary: 'print the absolute path of files',
  usage: 'realpath [-em] FILE...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'emsq', long: { 'canonicalize-existing': 'e', 'canonicalize-missing': 'm', 'no-symlinks': 's', quiet: 'q' } });
    if (typeof o === 'number') return o;
    if (!o.args.length) return usageError(ctx, 'missing operand');
    let code = 0;
    for (const f of o.args) {
      const p = resolvePath(ctx.cwd, f);
      if (!o.has('m')) {
        const need = o.has('e') ? p : resolvePath(p, '..');
        const s = await ctx.fs.stat(need).catch(() => null);
        if (!s || (need !== p && s.kind !== 'dir')) {
          code = await fail(ctx, `${f}: No such file or directory`);
          continue;
        }
      }
      await out(ctx, `${p}\n`);
    }
    return code;
  }
};

const basename: Command = {
  name: 'basename',
  summary: 'print a path without its folders (and without SUFFIX)',
  usage: 'basename NAME [SUFFIX] | basename -a [-s SUFFIX] NAME...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'az', values: 's', long: { multiple: 'a', 'suffix=': 's' } });
    if (typeof o === 'number') return o;
    const [name, suffixArg, extra] = o.args;
    if (name === undefined) return usageError(ctx, 'missing operand');
    const multi = o.has('a') || o.has('s');
    if (!multi && extra !== undefined) return usageError(ctx, `extra operand '${extra}'`);
    const suffix = o.get('s') ?? (multi ? undefined : suffixArg);
    for (const a of multi ? o.args : [name]) {
      let b = baseName(a);
      if (suffix && b !== suffix && b.endsWith(suffix)) b = b.slice(0, -suffix.length);
      await out(ctx, `${b}\n`);
    }
    return 0;
  }
};

const dirname: Command = {
  name: 'dirname',
  summary: 'print a path without its last part',
  usage: 'dirname NAME...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'z' });
    if (typeof o === 'number') return o;
    if (!o.args.length) return usageError(ctx, 'missing operand');
    for (const a of o.args) {
      const t = a.replace(/\/+$/, '');
      const i = t.lastIndexOf('/');
      await out(ctx, `${i < 0 ? (a.startsWith('/') ? '/' : '.') : t.slice(0, i).replace(/\/+$/, '') || '/'}\n`);
    }
    return 0;
  }
};

const touch: Command = {
  name: 'touch',
  summary: 'make empty files where there are none',
  usage: 'touch [-c] FILE...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'acm', long: { 'no-create': 'c' } });
    if (typeof o === 'number') return o;
    if (!o.args.length) return usageError(ctx, 'missing file operand');
    let code = 0;
    for (const f of o.args) {
      try {
        if ((await statOf(ctx, f)) || o.has('c')) continue;
        if (f.endsWith('/')) throw errOf('EISDIR');
        await ctx.fs.write(resolvePath(ctx.cwd, f), new Uint8Array());
      } catch (e) {
        code = await fail(ctx, `cannot touch '${f}': ${strerror(e)}`);
      }
    }
    return code;
  }
};

const mkdir: Command = {
  name: 'mkdir',
  summary: 'make folders (-p with their parents, no error if there)',
  usage: 'mkdir [-pv] DIR...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'pv', values: 'm', long: { parents: 'p', verbose: 'v', 'mode=': 'm' } });
    if (typeof o === 'number') return o;
    if (!o.args.length) return usageError(ctx, 'missing operand');
    let code = 0;
    for (const d of o.args) {
      const path = resolvePath(ctx.cwd, d);
      // The folder an error names: the one in the way, for -p
      let where = d;
      try {
        if (o.has('p')) {
          // Each folder on the way, as the path names it ('a', 'a/b', …) and where it is
          const names = d.split('/').filter((x) => x && x !== '.');
          for (let i = 1; i <= names.length; i++) {
            const shown = (d.startsWith('/') ? '/' : '') + names.slice(0, i).join('/');
            const p = resolvePath(ctx.cwd, shown);
            const s = await ctx.fs.stat(p);
            if (s?.kind === 'dir') continue;
            if (s) {
              where = shown;
              throw errOf(i === names.length ? 'EEXIST' : 'ENOTDIR');
            }
            await ctx.fs.mkdir(p);
            if (o.has('v')) await out(ctx, `mkdir: created directory '${shown}'\n`);
          }
        } else {
          await ctx.fs.mkdir(path);
          if (o.has('v')) await out(ctx, `mkdir: created directory '${d}'\n`);
        }
      } catch (e) {
        code = await fail(ctx, `cannot create directory '${where}': ${strerror(e)}`);
      }
    }
    return code;
  }
};

/** cp's and mv's target for each source: into DEST when it is a folder (or several sources), else DEST */
async function targets(ctx: CommandContext, args: string[]): Promise<{ pairs: [string, string][] } | number> {
  const dest = args.at(-1);
  if (dest === undefined) return usageError(ctx, 'missing file operand');
  const srcs = args.slice(0, -1);
  if (!srcs.length) return usageError(ctx, `missing destination file operand after '${dest}'`);
  let st: ShellStat | null = null;
  try {
    st = await ctx.fs.stat(resolvePath(ctx.cwd, dest));
  } catch {
    st = null;
  }
  if (srcs.length > 1 && st?.kind !== 'dir') return fail(ctx, `target '${dest}': ${st ? 'Not a directory' : 'No such file or directory'}`);
  return { pairs: srcs.map((s) => [s, st?.kind === 'dir' ? joinPath(dest, baseName(s)) : dest]) };
}

const inside = (dir: string, p: string) => p === dir || p.startsWith(`${dir}/`);

/**
 * Whether `b` is another spelling of `a`'s own name, in the same folder, on a filesystem that compares names with case
 * folded: `b` is there, yet its folder lists no entry of that exact name
 */
async function otherSpelling(ctx: CommandContext, a: string, b: string): Promise<boolean> {
  const src = resolvePath(ctx.cwd, a);
  const dst = resolvePath(ctx.cwd, b);
  const fold = (p: string) => p.normalize('NFC').toLowerCase();
  if (src === dst || fold(src) !== fold(dst)) return false;
  try {
    if (!(await ctx.fs.stat(dst))) return false;
    const names = await ctx.fs.readdir(dst.slice(0, dst.lastIndexOf('/')) || '/');
    return !names.some((e) => e.name === baseName(dst));
  } catch {
    return false;
  }
}

const cp: Command = {
  name: 'cp',
  summary: 'copy files (-r folders too; -n never over a file that is there)',
  usage: 'cp [-afnprRv] SOURCE... DEST',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'afnprRvT', long: { recursive: 'r', 'no-clobber': 'n', force: 'f', verbose: 'v', archive: 'a' } });
    if (typeof o === 'number') return o;
    const t = await targets(ctx, o.args);
    if (typeof t === 'number') return t;
    const recursive = o.has('r') || o.has('R') || o.has('a');
    let code = 0;
    const copyOne = async (src: string, dst: string, shownSrc: string, shownDst: string): Promise<void> => {
      const s = await ctx.fs.stat(src);
      if (!s) throw enoent();
      const d = await ctx.fs.stat(dst);
      if (s.kind === 'dir') {
        if (d && d.kind !== 'dir') {
          code = await fail(ctx, `cannot overwrite non-directory '${shownDst}' with directory '${shownSrc}'`);
          return;
        }
        if (!d) await ctx.fs.mkdir(dst);
        for (const e of (await ctx.fs.readdir(src)).sort((a, b) => cmp(a.name, b.name))) await copyOne(joinPath(src, e.name), joinPath(dst, e.name), joinPath(shownSrc, e.name), joinPath(shownDst, e.name));
        return;
      }
      if (d?.kind === 'dir') {
        code = await fail(ctx, `cannot overwrite directory '${shownDst}' with non-directory`);
        return;
      }
      if (d && o.has('n')) return;
      await ctx.fs.copy(src, dst);
      if (o.has('v')) await out(ctx, `'${shownSrc}' -> '${shownDst}'\n`);
    };
    for (const [a, b] of t.pairs) {
      const src = resolvePath(ctx.cwd, a);
      const dst = resolvePath(ctx.cwd, b);
      try {
        const s = await statOf(ctx, a);
        if (!s) {
          code = await fail(ctx, `cannot stat '${a}': No such file or directory`);
          continue;
        }
        if (s.kind === 'dir' && !recursive) {
          code = await fail(ctx, `-r not specified; omitting directory '${a}'`);
          continue;
        }
        if (src === dst) {
          code = await fail(ctx, `'${a}' and '${b}' are the same file`);
          continue;
        }
        if (s.kind === 'dir' && inside(src, dst)) {
          code = await fail(ctx, `cannot copy a directory, '${a}', into itself, '${b}'`);
          continue;
        }
        if (b.endsWith('/') && !(await ctx.fs.stat(dst))) {
          code = await fail(ctx, `cannot create ${s.kind === 'dir' ? 'directory' : 'regular file'} '${b}': Not a directory`);
          continue;
        }
        await copyOne(src, dst, a, b);
      } catch (e) {
        code = await fail(ctx, `cannot create regular file '${b}': ${strerror(e)}`);
      }
    }
    return code;
  }
};

const mv: Command = {
  name: 'mv',
  summary: 'move or rename files and folders (-n never over a file that is there)',
  usage: 'mv [-fnv] SOURCE... DEST',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'fnvT', long: { force: 'f', 'no-clobber': 'n', verbose: 'v' } });
    if (typeof o === 'number') return o;
    const t = await targets(ctx, o.args);
    if (typeof t === 'number') return t;
    // `mv dir Dir` where names compare with case folded: Dir is dir itself, so it is renamed, not moved into itself
    const [a0, b0, ...more] = o.args;
    if (a0 !== undefined && b0 !== undefined && !more.length && (await otherSpelling(ctx, a0, b0))) {
      try {
        await ctx.fs.rename(resolvePath(ctx.cwd, a0), resolvePath(ctx.cwd, b0));
      } catch (e) {
        return fail(ctx, `cannot move '${a0}' to '${b0}': ${strerror(e)}`);
      }
      if (o.has('v')) await out(ctx, `renamed '${a0}' -> '${b0}'\n`);
      return 0;
    }
    let code = 0;
    for (const [a, b] of t.pairs) {
      const src = resolvePath(ctx.cwd, a);
      const dst = resolvePath(ctx.cwd, b);
      try {
        const s = await statOf(ctx, a);
        if (!s) {
          code = await fail(ctx, `cannot stat '${a}': No such file or directory`);
          continue;
        }
        if (src === dst) {
          code = await fail(ctx, `'${a}' and '${b}' are the same file`);
          continue;
        }
        if (s.kind === 'dir' && inside(src, dst)) {
          code = await fail(ctx, `cannot move '${a}' to a subdirectory of itself, '${b}'`);
          continue;
        }
        const d = await ctx.fs.stat(dst);
        if (d && o.has('n')) {
          code = await fail(ctx, `not replacing '${b}'`);
          continue;
        }
        if (d?.kind === 'dir') {
          if (s.kind !== 'dir') {
            code = await fail(ctx, `cannot overwrite directory '${b}' with non-directory`);
            continue;
          }
          if ((await ctx.fs.readdir(dst)).length) {
            code = await fail(ctx, `cannot overwrite '${b}': Directory not empty`);
            continue;
          }
          await ctx.fs.remove(dst);
        } else if (d && s.kind === 'dir') {
          code = await fail(ctx, `cannot overwrite non-directory '${b}' with directory '${a}'`);
          continue;
        }
        await ctx.fs.rename(src, dst);
        if (o.has('v')) await out(ctx, `renamed '${a}' -> '${b}'\n`);
      } catch (e) {
        code = await fail(ctx, `cannot move '${a}' to '${b}': ${strerror(e)}`);
      }
    }
    return code;
  }
};

const rm: Command = {
  name: 'rm',
  summary: 'remove files (-r folders and all in them; -f no error for missing files)',
  usage: 'rm [-dfrRv] FILE...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'dfrRv', long: { recursive: 'r', force: 'f', dir: 'd', verbose: 'v' } });
    if (typeof o === 'number') return o;
    const force = o.has('f');
    const recursive = o.has('r') || o.has('R');
    if (!o.args.length) return force ? 0 : usageError(ctx, 'missing operand');
    let code = 0;
    const removeOne = async (path: string, shown: string): Promise<boolean> => {
      try {
        await ctx.fs.remove(path);
        if (o.has('v')) await out(ctx, `removed '${shown}'\n`);
        return true;
      } catch (e) {
        code = await fail(ctx, `cannot remove '${shown}': ${strerror(e)}`);
        return false;
      }
    };
    const removeTree = async (path: string, shown: string): Promise<boolean> => {
      let ok = true;
      for (const e of (await ctx.fs.readdir(path)).sort((a, b) => cmp(a.name, b.name))) {
        const p = joinPath(path, e.name);
        const s = joinPath(shown, e.name);
        ok = (e.stat.kind === 'dir' ? await removeTree(p, s) : await removeOne(p, s)) && ok;
      }
      if (!ok) return false;
      try {
        await ctx.fs.remove(path);
        if (o.has('v')) await out(ctx, `removed directory '${shown}'\n`);
        return true;
      } catch (e) {
        code = await fail(ctx, `cannot remove '${shown}': ${strerror(e)}`);
        return false;
      }
    };
    for (const a of o.args) {
      const path = resolvePath(ctx.cwd, a);
      if (recursive && /(^|\/)\.\.?\/*$/.test(a)) {
        code = await fail(ctx, `refusing to remove '.' or '..' directory: skipping '${a}'`);
        continue;
      }
      if (recursive && path === '/') {
        code = await fail(ctx, `it is dangerous to operate recursively on '${a}'\nrm: use --no-preserve-root to override this failsafe`);
        continue;
      }
      let s: ShellStat | null;
      try {
        s = await statOf(ctx, a);
      } catch (e) {
        if (!force || errno(e) !== 'ENOENT') code = await fail(ctx, `cannot remove '${a}': ${strerror(e)}`);
        continue;
      }
      if (!s) {
        if (!force) code = await fail(ctx, `cannot remove '${a}': No such file or directory`);
        continue;
      }
      if (s.kind === 'dir') {
        if (recursive) await removeTree(path, a);
        else if (o.has('d')) await removeOne(path, a);
        else code = await fail(ctx, `cannot remove '${a}': Is a directory`);
        continue;
      }
      await removeOne(path, a);
    }
    return code;
  }
};

const rmdir: Command = {
  name: 'rmdir',
  summary: 'remove empty folders (-p their empty parents too)',
  usage: 'rmdir [-p] DIR...',
  async run(ctx) {
    const o = await opts(ctx, { flags: 'pv', long: { parents: 'p', verbose: 'v' } });
    if (typeof o === 'number') return o;
    if (!o.args.length) return usageError(ctx, 'missing operand');
    let code = 0;
    for (const a of o.args) {
      const names = o.has('p') ? a.split('/').filter(Boolean).map((_, i, all) => (a.startsWith('/') ? '/' : '') + all.slice(0, all.length - i).join('/')) : [a];
      for (const [k, n] of names.entries()) {
        try {
          const s = await statOf(ctx, n);
          if (!s) throw enoent();
          if (s.kind !== 'dir') throw errOf('ENOTDIR');
          await ctx.fs.remove(resolvePath(ctx.cwd, n));
        } catch (e) {
          code = await fail(ctx, `failed to remove ${k ? 'directory ' : ''}'${n}': ${strerror(e)}`);
          break;
        }
      }
    }
    return code;
  }
};

/** test's expression over its arguments: true, false, or an error message (status 2) */
async function evaluate(ctx: CommandContext, args: string[]): Promise<boolean | string> {
  let i = 0;
  const UNARY = /^-[efdsrwxnzLhabcgkpGOStuv]$/;
  const BINARY = ['=', '==', '!=', '<', '>', '-eq', '-ne', '-lt', '-le', '-gt', '-ge', '-nt', '-ot', '-ef'];
  const int = (s: string) => {
    if (!/^\s*[-+]?[0-9]+\s*$/.test(s)) throw new Error(`${s}: integer expression expected`);
    return Number(s);
  };
  const statAt = (p: string) => ctx.fs.stat(resolvePath(ctx.cwd, p)).catch(() => null);
  const primary = async (): Promise<boolean> => {
    const a = args[i];
    if (a === '(' && args.length - i > 2) {
      i++;
      const v = await or();
      if (args[i++] !== ')') throw new Error("missing `)'");
      return v;
    }
    const [l, op, r] = args.slice(i, i + 3);
    if (l !== undefined && op !== undefined && r !== undefined && BINARY.includes(op)) {
      i += 3;
      if (op === '=' || op === '==') return l === r;
      if (op === '!=') return l !== r;
      if (op === '<') return l < r;
      if (op === '>') return l > r;
      if (op === '-nt' || op === '-ot' || op === '-ef') {
        const [x, y] = await Promise.all([statAt(l), statAt(r)]);
        if (op === '-ef') return !!x && !!y && resolvePath(ctx.cwd, l) === resolvePath(ctx.cwd, r);
        if (!x || !y) return op === '-nt' ? !!x : !!y;
        return op === '-nt' ? x.mtime > y.mtime : x.mtime < y.mtime;
      }
      return intTest(op, int(l), int(r));
    }
    const operand = args[i + 1];
    if (a !== undefined && operand !== undefined && UNARY.test(a)) {
      i += 2;
      if (a === '-n') return operand !== '';
      if (a === '-z') return operand === '';
      return fileTest(a, await statAt(operand));
    }
    i++;
    if (a === undefined) throw new Error('argument expected');
    return a !== '';
  };
  const not = async (): Promise<boolean> => {
    if (args[i] === '!' && i + 1 < args.length) {
      i++;
      return !(await not());
    }
    return primary();
  };
  const and = async (): Promise<boolean> => {
    let v = await not();
    while (args[i] === '-a') {
      i++;
      v = (await not()) && v;
    }
    return v;
  };
  const or = async (): Promise<boolean> => {
    let v = await and();
    while (args[i] === '-o') {
      i++;
      v = (await and()) || v;
    }
    return v;
  };
  try {
    if (!args.length) return false;
    // POSIX decides by the number of arguments up to 3: then a lone word is a text, and an operator in the middle binary
    const [a0 = '', a1 = ''] = args; // read only when args.length says they are there
    if (args.length === 2 && a0 !== '!' && !UNARY.test(a0)) return `${a0}: unary operator expected`;
    if (args.length === 3 && !BINARY.includes(a1) && a0 !== '!' && a0 !== '(' && a1 !== '-a' && a1 !== '-o') return `${a1}: binary operator expected`;
    const v = await or();
    if (i < args.length) return args.length - i === 1 ? `${args[i]}: unary operator expected` : 'too many arguments';
    return v;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const testRun = async (ctx: CommandContext, bracket: boolean): Promise<number> => {
  const args = ctx.argv.slice(1);
  if (bracket) {
    if (args.at(-1) !== ']') return fail(ctx, "missing `]'", 2);
    args.pop();
  }
  const v = await evaluate(ctx, args);
  if (typeof v === 'string') return fail(ctx, v, 2);
  return v ? 0 : 1;
};

const test: Command = {
  name: 'test',
  summary: 'check files (-e -f -d -s), texts (-n -z = !=) and numbers (-eq -lt …); status 0 when true',
  usage: 'test EXPRESSION',
  run: (ctx) => testRun(ctx, false)
};
const bracket: Command = { name: '[', summary: 'test, ended by ]', usage: '[ EXPRESSION ]', run: (ctx) => testRun(ctx, true) };

export const FILE_COMMANDS: Command[] = [ls, stat, tree, du, file, realpath, basename, dirname, touch, mkdir, cp, mv, rm, rmdir, test, bracket];

