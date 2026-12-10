// What commands share: GNU-style options, paths, and the error texts coreutils print.
import type { CommandContext, ShellStat } from './types';
import { usageError } from './io';

const STRERROR: Record<string, string> = {
  ENOENT: 'No such file or directory',
  EEXIST: 'File exists',
  EISDIR: 'Is a directory',
  ENOTDIR: 'Not a directory',
  ENOTEMPTY: 'Directory not empty',
  EROFS: 'Read-only file system',
  EACCES: 'Permission denied',
  ENOSPC: 'No space left on device',
  EINVAL: 'Invalid argument'
};

/** Whether a text is one of a list's, and so of its type */
export const isOneOf = <T extends string>(list: readonly T[], v: string): v is T => list.some((x) => x === v);

/** The code of an error a ShellFs threw */
export const errno = (e: unknown): string | undefined => (e && typeof e === 'object' && 'code' in e && typeof e.code === 'string' ? e.code : undefined);

/** The text coreutils print for a filesystem error; a code it does not know prints the client's message */
export function strerror(e: unknown): string {
  const code = errno(e);
  if (code && code in STRERROR) return STRERROR[code];
  if (code) return e instanceof Error ? e.message : code;
  throw e;
}

/** A path made absolute and normal: '.' and '..' resolved, no trailing '/' */
export function resolvePath(cwd: string, p: string): string {
  const out: string[] = [];
  for (const part of (p.startsWith('/') ? p : `${cwd}/${p}`).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}

/** A file name as coreutils print it in a message: quoted for the shell when it has to be ('my file.txt') */
export function quoteName(name: string): string {
  if (/^[\p{L}\p{N}%+,\-./:=@^_]+$/u.test(name)) return name;
  return name.includes("'") && !/["$`\\]/.test(name) ? `"${name}"` : `'${name.replace(/'/g, "'\\''")}'`;
}

export const baseName = (p: string) => {
  const t = p.replace(/\/+$/, '');
  return t ? t.slice(t.lastIndexOf('/') + 1) : p ? '/' : '';
};

export const joinPath = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : `${dir}/${name}`);

/** The stat of a path as a command names it: a trailing '/' on a file is ENOTDIR */
export async function statOf(ctx: CommandContext, p: string): Promise<ShellStat | null> {
  const st = await ctx.fs.stat(resolvePath(ctx.cwd, p));
  if (st && st.kind === 'file' && /\/\.?$/.test(p)) throw Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' });
  return st;
}

/** A missing file as ENOENT, to print it the same way as other errors */
export const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });

export interface OptSpec {
  /** Short options without a value */
  flags?: string;
  /** Short options with a value */
  values?: string;
  /** Long options: name → the short option it is, or its own key; a name ending in '=' takes a value */
  long?: Record<string, string>;
  /** Options stop at the first operand (not permuted) */
  inOrder?: boolean;
  /** -NUM is -n NUM (head, tail) */
  numeric?: boolean;
  /** The status of a bad option (coreutils: 1; ls, grep, sort, diff: 2) */
  code?: number;
}

export interface Opts {
  args: string[];
  has(k: string): boolean;
  get(k: string): string | undefined;
  all(k: string): string[];
  /** The options in the order given */
  order: { k: string; v?: string }[];
}

/** Reads GNU-style options; on a bad one prints the error and gives its status */
export async function opts(ctx: CommandContext, spec: OptSpec): Promise<Opts | number> {
  const order: { k: string; v?: string }[] = [];
  const args: string[] = [];
  const argv = ctx.argv.slice(1);
  const code = spec.code ?? 1;
  const flags = spec.flags ?? '';
  const values = spec.values ?? '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      args.push(...argv.slice(i + 1));
      break;
    }
    if (spec.numeric && /^-[0-9]+$/.test(a)) {
      order.push({ k: 'n', v: a.slice(1) });
      continue;
    }
    if (a.startsWith('--') && spec.long) {
      const body = a.slice(2);
      const at = body.indexOf('=');
      const name = at < 0 ? body : body.slice(0, at);
      const eq = at < 0 ? undefined : body.slice(at + 1);
      const keys = Object.keys(spec.long).filter((k) => k.replace(/=$/, '').startsWith(name));
      const key = keys.find((k) => k.replace(/=$/, '') === name) ?? (keys.length === 1 ? keys[0] : undefined);
      if (!key) return usageError(ctx, `unrecognized option '${a}'`, code);
      const k = spec.long[key];
      if (key.endsWith('=')) {
        const v = eq ?? argv[++i];
        if (v === undefined) return usageError(ctx, `option '--${key.slice(0, -1)}' requires an argument`, code);
        order.push({ k, v });
      } else order.push({ k });
      continue;
    }
    if (a.startsWith('-') && a.length > 1 && a !== '-') {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if (values.includes(c)) {
          const v = j + 1 < a.length ? a.slice(j + 1) : argv[++i];
          if (v === undefined) return usageError(ctx, `option requires an argument -- '${c}'`, code);
          order.push({ k: c, v });
          break;
        }
        if (!flags.includes(c)) return usageError(ctx, `invalid option -- '${c}'`, code);
        order.push({ k: c });
      }
      continue;
    }
    args.push(a);
    if (spec.inOrder) {
      args.push(...argv.slice(i + 1));
      break;
    }
  }
  return {
    args,
    order,
    has: (k) => order.some((o) => o.k === k),
    get: (k) => order.findLast((o) => o.k === k)?.v,
    all: (k) => order.flatMap((o) => (o.k === k && o.v !== undefined ? [o.v] : []))
  };
}

/** Prints "name: message" to stderr; gives 1 */
export async function fail(ctx: CommandContext, message: string, code = 1): Promise<number> {
  await ctx.stderr.write(`${ctx.argv[0]}: ${message}\n`);
  return code;
}

/** Sizes as -h prints them (1K, 2.5M) */
export function human(n: number): string {
  const units = ['', 'K', 'M', 'G', 'T'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  if (!i) return String(n);
  return v < 10 ? `${(Math.ceil(v * 10) / 10).toFixed(1)}${units[i]}` : `${Math.ceil(v)}${units[i]}`;
}

/** test's and [[ ]]'s checks of a file */
export function fileTest(op: string, s: { kind: string; size: number; mode: number } | null): boolean {
  switch (op) {
    case '-e':
    case '-a':
      return !!s;
    case '-f':
      return s?.kind === 'file';
    case '-d':
      return s?.kind === 'dir';
    case '-s':
      return !!s && s.size > 0;
    case '-r':
      return !!s && !!(s.mode & 0o444);
    case '-w':
      return !!s && !!(s.mode & 0o222);
    case '-x':
      return !!s && !!(s.mode & 0o111);
    default:
      return false;
  }
}

export function intTest(op: string, a: number, b: number): boolean {
  switch (op) {
    case '-eq':
      return a === b;
    case '-ne':
      return a !== b;
    case '-lt':
      return a < b;
    case '-le':
      return a <= b;
    case '-gt':
      return a > b;
    case '-ge':
      return a >= b;
  }
  return false;
}
