// jq: reading, reshaping and changing JSON as jq 1.7 does it, its language whole but for modules, `?//`, $__loc__, dates
// in a local zone and a few functions (LEFT_OUT); --seq and colors are not here either. What finds a place in a text
// counts characters (jq 1.7 counts bytes in some).
import { strerror } from '../args';
import { text, usageError } from '../io';
import type { Command } from '../types';
import { fieldsOf, formatDate, UTC } from './date';
import { readInput } from './text';

type J = null | boolean | number | Spelled | string | J[] | JObj;
type JObj = Map<string, J>;

/** A number nobody computed that prints otherwise than its value would: 1.0, or an id above 2^53 */
class Spelled {
  readonly n: number;
  readonly as: string;
  constructor(n: number, as: string) {
    this.n = n;
    this.as = as;
  }
}

/** An error a filter raised (error(), a type error): its value */
class JqError extends Error {
  readonly value: J;
  constructor(value: J) {
    super('a filter failed');
    this.value = value;
  }
}
/** A filter that does not compile (exit 3) */
class CompileError extends Error {}
const unsupported = (what: string) => new CompileError(`not supported in this shell: ${what}`);

const isObj = (v: J): v is JObj => v instanceof Map;
const isNum = (v: J): v is number | Spelled => typeof v === 'number' || v instanceof Spelled;
const typeOf = (v: J) => (v === null ? 'null' : typeof v === 'boolean' ? 'boolean' : isNum(v) ? 'number' : typeof v === 'string' ? 'string' : Array.isArray(v) ? 'array' : 'object');
const iterable = (v: J) => Array.isArray(v) || isObj(v);
const truthy = (v: J) => v !== null && v !== false;
/** A value's JSON as an error shows it: its start, when longer than `max` */
const clip = (v: J, max = 14) => {
  const s = dump(v, '');
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
};
const desc = (v: J) => `${typeOf(v)} (${clip(v)})`;
const fail = (m: string): never => {
  throw new JqError(m);
};
/** The value of what must be a number */
const num = (v: J, what?: string): number => (typeof v === 'number' ? v : v instanceof Spelled ? v.n : fail(what ?? `${desc(v)} number required`));

// ---- JSON in and out ----

/** A number as jq prints one it computed: the shortest that reads back, in exponent form when far from 1 */
function numText(n: number): string {
  if (Number.isNaN(n)) return 'null';
  if (!Number.isFinite(n)) return n < 0 ? '-1.7976931348623157e+308' : '1.7976931348623157e+308';
  if (Object.is(n, -0)) return '-0';
  const exp = Math.abs(n).toExponential();
  const at = exp.indexOf('e');
  const digits = exp.slice(0, at).replace('.', '');
  const point = Number(exp.slice(at + 1)) + 1;
  const sign = n < 0 ? '-' : '';
  if (point <= -4 || point > digits.length + 15) {
    const x = point - 1;
    return `${sign}${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ''}e${x < 0 ? '-' : '+'}${String(Math.abs(x)).padStart(2, '0')}`;
  }
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return sign + digits + '0'.repeat(point - digits.length);
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** The number a text spells: one unchanged, jq prints with all the digits it had, and an exponent if it is above 0 or far below */
function numberOf(s: string): number | Spelled {
  const n = Number(s);
  // Most numbers: short ones print as they are written, longer ones when String agrees, as it does with numText between these
  if ((n === 0 || (Math.abs(n) >= 1e-3 && Math.abs(n) < 1e15)) && ((s.length < 16 && /^-?\d+(?:\.\d*[1-9])?$/.test(s)) || String(n) === s)) return n;
  const [, sign = '', int = '', frac = '', e = '0'] = /^(-?)(\d*)\.?(\d*)(?:e(.*))?$/i.exec(s) ?? [];
  const digits = (int + frac).replace(/^0+(?=\d)/, '');
  const exp = Number(e) - frac.length;
  const first = exp + digits.length - 1;
  const all = digits.padStart(1 - exp, '0');
  const as = sign + (exp > 0 || first < -6 ? `${digits.charAt(0)}${digits.length > 1 ? '.' : ''}${digits.slice(1)}E${first < 0 ? '' : '+'}${first}` : exp ? `${all.slice(0, exp)}.${all.slice(exp)}` : digits);
  return as === numText(n) ? n : new Spelled(n, as);
}

const quote = (s: string) => JSON.stringify(s).replace(/\u007f/g, '\\u007f');

/** JSON text: compact for no indent, else one item a line */
function dump(v: J, indent: string, sortKeys = false, level = ''): string {
  if (v === null || typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return numText(v);
  if (v instanceof Spelled) return v.as;
  if (typeof v === 'string') return quote(v);
  const inner = level + indent;
  const [open, close, items] = Array.isArray(v)
    ? ['[', ']', v.map((x) => dump(x, indent, sortKeys, inner))]
    : ['{', '}', (sortKeys ? [...v].sort(([a], [b]) => codeCmp(a, b)) : [...v]).map(([k, x]) => `${quote(k)}:${indent ? ' ' : ''}${dump(x, indent, sortKeys, inner)}`)];
  if (!items.length) return open + close;
  return indent ? `${open}\n${inner}${items.join(`,\n${inner}`)}\n${level}${close}` : open + items.join(',') + close;
}

const STRING = /"(?:[^"\\]|\\.)*"/y;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?/y;
const SPACE = /[ \t\n\r]*/y;

/** The JSON texts one after another in a text, as far as they read; then what stopped them */
function parseAll(src: string): { values: J[]; error?: string } {
  let i = 0;
  const out: J[] = [];
  const ws = () => {
    SPACE.lastIndex = i;
    SPACE.test(src);
    i = SPACE.lastIndex;
  };
  const error = (m: string): never => {
    const before = src.slice(0, i);
    if (i >= src.length) m = 'Unfinished JSON term at EOF';
    throw new SyntaxError(`${m} at line ${before.split('\n').length}, column ${i - before.lastIndexOf('\n') - 1}`);
  };
  const sticky = (re: RegExp) => {
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) return null;
    i = re.lastIndex;
    return m[0];
  };
  /** A string, read as JSON reads it (it refuses control characters and bad escapes) */
  const str = (): string | null => {
    const at = i;
    const s = sticky(STRING);
    if (s === null) return null;
    let v: unknown;
    try {
      v = JSON.parse(s);
    } catch {
      v = undefined;
    }
    // A JSON string literal reads as a string, or not at all
    if (typeof v === 'string') return v;
    i = at;
    return error('Invalid string: control characters from U+0000 through U+001F must be escaped');
  };
  const value = (depth: number): J => {
    if (depth > 10000) error('Exceeds depth limit for parsing');
    ws();
    const c = src[i];
    if (c === '{') {
      i++;
      const o: JObj = new Map();
      ws();
      if (src[i] === '}') return i++, o;
      for (;;) {
        ws();
        const k = str() ?? error('Object keys must be strings');
        ws();
        if (src[i++] !== ':') error("Objects must consist of key:value pairs");
        o.set(k, value(depth + 1));
        ws();
        if (src[i] === ',') i++;
        else if (src[i++] === '}') return o;
        else error("Expected separator between values");
      }
    }
    if (c === '[') {
      i++;
      const a: J[] = [];
      ws();
      if (src[i] === ']') return i++, a;
      for (;;) {
        a.push(value(depth + 1));
        ws();
        if (src[i] === ',') i++;
        else if (src[i++] === ']') return a;
        else error('Expected separator between values');
      }
    }
    if (c === '"') return str() ?? error('Invalid string');
    for (const [w, v] of [['true', true], ['false', false], ['null', null]] as const) if (src.startsWith(w, i)) return (i += w.length), v;
    const n = sticky(NUMBER);
    if (n !== null) return numberOf(n);
    return error('Invalid literal');
  };
  try {
    for (ws(); i < src.length; ws()) out.push(value(0));
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    return { values: out, error: e.message };
  }
  return { values: out };
}

// ---- Written in place ----

/**
 * The arrays and objects a change or a fold (reduce, foreach) made itself and alone holds. It writes those in place, so
 * that a thousand changes to one object do not copy it a thousand times. Nothing but the state holds one, and each is in
 * one place there; when one may come to a second place, none is own any more, and the next change copies again
 */
class Own {
  /** Whether there are any */
  any = false;
  private made = new WeakSet<object>();
  /** Values found to hold none, now and for good: what is not own is never written */
  private free = new WeakSet<object>();

  /** `v` to write in: itself when own, else a copy that is */
  of(v: J[]): J[];
  of(v: JObj): JObj;
  of(v: J[] | JObj) {
    return this.made.has(v) ? v : this.add(Array.isArray(v) ? [...v] : new Map(v));
  }
  add<C extends J[] | JObj>(v: C): C {
    this.any = true;
    this.made.add(v);
    return v;
  }
  lose() {
    if (this.any) this.made = new WeakSet();
    this.any = false;
  }
  /** `v` is to be held by something else than the state, or in a second place in it */
  share(v: J) {
    if (this.any && this.holds(v)) this.lose();
  }
  *shared(it: Iterable<J>): Generator<J> {
    for (const v of it) {
      this.share(v);
      yield v;
    }
  }
  private holds(v: J): boolean {
    if (!(Array.isArray(v) || isObj(v)) || this.free.has(v)) return false;
    if (this.made.has(v)) return true;
    for (const y of v.values()) if (this.holds(y)) return true;
    this.free.add(v);
    return false;
  }
  /** What `it` gives, each to be used on the state: with a second to come, the first must not write in it */
  *once<T>(it: Iterable<T>): Generator<T> {
    const from = it[Symbol.iterator]();
    const one = from.next();
    if (one.done) return;
    let r: IteratorResult<T>;
    try {
      r = from.next();
    } catch (e) {
      yield one.value;
      throw e;
    }
    if (!r.done) this.lose();
    yield one.value;
    for (; !r.done; r = from.next()) yield r.value;
  }
}

// ---- Order and arithmetic ----

const codeCmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const rank = (v: J) => (v === null ? 0 : v === false ? 1 : v === true ? 2 : isNum(v) ? 3 : typeof v === 'string' ? 4 : Array.isArray(v) ? 5 : 6);

/** jq's order: null < false < true < numbers < strings < arrays < objects */
function compare(a: J, b: J): number {
  if (typeof a === 'number' && typeof b === 'number') return a < b || Number.isNaN(a) ? -1 : a === b ? 0 : 1;
  const d = rank(a) - rank(b);
  if (d) return d;
  // Of one rank, so of one type
  if (isNum(a) && isNum(b)) {
    const [x, y] = [num(a), num(b)];
    if (x !== y) return x < y || Number.isNaN(x) ? -1 : 1;
    // Integers too large for a number to tell apart
    const [m, n] = [dump(a, ''), dump(b, '')];
    return /^-?\d+$/.test(m) && /^-?\d+$/.test(n) ? Number(BigInt(m) - BigInt(n)) : 0;
  }
  if (typeof a === 'string' && typeof b === 'string') return codeCmp(a, b);
  if (Array.isArray(a) && Array.isArray(b)) {
    for (const [i, x] of a.entries()) {
      const y = b[i];
      if (y === undefined) break;
      const c = compare(x, y);
      if (c) return c;
    }
    return a.length - b.length;
  }
  if (isObj(a) && isObj(b)) {
    const [ka, kb] = [[...a.keys()].sort(codeCmp), [...b.keys()].sort(codeCmp)];
    const c = compare(ka, kb);
    if (c) return c;
    // The same keys
    for (const k of ka) {
      const c2 = compare(a.get(k) ?? null, b.get(k) ?? null);
      if (c2) return c2;
    }
  }
  return 0;
}

function plus(a: J, b: J, own?: Own): J {
  if (a === null) return b;
  if (b === null) return a;
  if (isNum(a) && isNum(b)) return num(a) + num(b);
  if (typeof a === 'string' && typeof b === 'string') return a + b;
  own ??= new Own();
  if (Array.isArray(a) && Array.isArray(b)) {
    const out = own.of(a);
    for (const y of b) out.push(y);
    return out;
  }
  if (isObj(a) && isObj(b)) {
    const out = own.of(a);
    for (const [k, y] of b) out.set(k, y);
    return out;
  }
  return fail(`${desc(a)} and ${desc(b)} cannot be added`);
}

function deepMerge(a: JObj, b: JObj, own = new Own()): JObj {
  const out = own.of(a);
  for (const [k, v] of b) {
    const old = out.get(k);
    out.set(k, old !== undefined && isObj(old) && isObj(v) ? deepMerge(old, v, own) : v);
  }
  return out;
}

const repeat = (s: string, n: number): J => (n >= 0 ? s.repeat(Math.trunc(n)) : null);

/** `a OP b`; a sum or a merge is written in `a` when that is in `own` */
function arith(op: string, a: J, b: J, own?: Own): J {
  switch (op) {
    case '+':
      return plus(a, b, own);
    case '-':
      if (isNum(a) && isNum(b)) return num(a) - num(b);
      if (Array.isArray(a) && Array.isArray(b)) return a.filter((x) => !b.some((y) => !compare(x, y)));
      return fail(`${desc(a)} and ${desc(b)} cannot be subtracted`);
    case '*':
      if (isNum(a) && isNum(b)) return num(a) * num(b);
      if (typeof a === 'string' && isNum(b)) return repeat(a, num(b));
      if (isNum(a) && typeof b === 'string') return repeat(b, num(a));
      if (isObj(a) && isObj(b)) return deepMerge(a, b, own);
      return fail(`${desc(a)} and ${desc(b)} cannot be multiplied`);
    case '/':
      if (isNum(a) && isNum(b)) return num(b) ? num(a) / num(b) : fail(`${desc(a)} and ${desc(b)} cannot be divided because the divisor is zero`);
      if (typeof a === 'string' && typeof b === 'string') return splitStr(a, b);
      return fail(`${desc(a)} and ${desc(b)} cannot be divided`);
    case '%': {
      if (!isNum(a) || !isNum(b)) return fail(`${desc(a)} and ${desc(b)} cannot be divided`);
      const [x, y] = [Math.trunc(num(a)), Math.trunc(num(b))];
      return y ? x % y : fail(`${desc(a)} and ${desc(b)} cannot be divided because the divisor is zero`);
    }
    case '==':
      return !compare(a, b);
    case '!=':
      return !!compare(a, b);
    case '<':
      return compare(a, b) < 0;
    case '<=':
      return compare(a, b) <= 0;
    case '>':
      return compare(a, b) > 0;
    default:
      return compare(a, b) >= 0;
  }
}

const splitStr = (s: string, sep: string): J[] => (s === '' ? [] : s.split(sep));

/** Where a slice (a key such as {"start": 1, "end": null}) lies in a text or an array of `size` */
function bounds(size: number, k: JObj): [number, number] {
  const at = (name: string, none: number) => {
    const v = k.get(name);
    if (v === null) return none;
    const n = v !== undefined && isNum(v) ? num(v) : fail('Array/string slice indices must be integers');
    return Math.min(size, Math.max(0, n < 0 ? size + n : n));
  };
  const from = Math.floor(at('start', 0));
  return [from, Math.max(from, Math.ceil(at('end', size)))];
}

/** An array's place a number names: from its end when below 0 */
const place = (a: J[], n: number) => Math.trunc(n) + (n <= -1 ? a.length : 0);

/** What `.[k]` gives */
function index(v: J, k: J): J {
  if (typeof k === 'string') return v === null ? null : isObj(v) ? (v.get(k) ?? null) : fail(`Cannot index ${typeOf(v)} with string "${k}"`);
  if (v === null && (isNum(k) || isObj(k))) return null;
  if (Array.isArray(v)) {
    if (isNum(k)) return v[place(v, num(k))] ?? null;
    if (Array.isArray(k)) return indices(v, k);
  }
  if (isObj(k)) {
    if (Array.isArray(v)) return v.slice(...bounds(v.length, k));
    if (typeof v === 'string') return [...v].slice(...bounds([...v].length, k)).join('');
  }
  return fail(`Cannot index ${typeOf(v)} with ${typeOf(k)}`);
}

/** Where `part`, not empty, begins in a list */
const indices = (list: J[], part: J[]): number[] => (part.length ? list.flatMap((_, i) => (part.every((y, j) => i + j < list.length && !compare(list[i + j] ?? null, y)) ? [i] : [])) : []);

function each(v: J): J[] {
  if (Array.isArray(v)) return v;
  if (isObj(v)) return [...v.values()];
  return fail(`Cannot iterate over ${v === null ? 'null' : desc(v)}`);
}

// ---- Changes ----

/** A place in a value: the keys that lead there, a slice's being an object */
type Path = J[];
const asPath = (p: J): Path => (Array.isArray(p) ? p : fail('Path must be specified as an array'));

/** `v` with `y` at a path. `v` stays as it was, but for what is in `own` */
function set(v: J, path: Path, y: J, own: Own): J {
  const [k, ...rest] = path;
  if (k === undefined) return y;
  const inner = set(index(v, k), rest, y, own);
  if (typeof k === 'string' && (v === null || isObj(v))) return own.of(v ?? new Map()).set(k, inner);
  if (v !== null && !Array.isArray(v)) return fail(typeof v === 'string' ? 'Cannot update string slices' : `Cannot update field at ${typeOf(k)} index of ${typeOf(v)}`);
  const list = v ?? [];
  if (isNum(k)) {
    const at = Number.isNaN(num(k)) ? fail('Cannot set array element at NaN index') : place(list, num(k));
    if (at < 0) return fail('Out of bounds negative array index');
    if (at > 536870911) return fail('Array index too large');
    const a = own.of(list);
    while (a.length < at) a.push(null);
    a[at] = inner;
    return a;
  }
  if (!isObj(k)) return fail(`Cannot update field at ${typeOf(k)} index of array`);
  const [from, to] = bounds(list.length, k);
  if (!Array.isArray(inner)) return fail('A slice of an array can only be assigned another array');
  return own.add([...list.slice(0, from), ...inner, ...list.slice(to)]);
}

/** `v` without what is at some paths, all of them as they are in `v` */
function without(v: J, paths: Path[]): J {
  if (paths.some((p) => !p.length)) return null;
  const parts = new Map<string, { key: J; rest: Path[] }>();
  for (const [key = null, ...rest] of paths) {
    const id = dump(isNum(key) ? num(key) : key, '');
    const part = parts.get(id);
    if (part) part.rest.push(rest);
    else parts.set(id, { key, rest: [rest] });
  }
  const own = new Own();
  const gone: J[] = [];
  for (const { key, rest } of parts.values()) {
    if (rest.some((p) => !p.length)) gone.push(key);
    else if (index(v, key) !== null) v = set(v, [key], without(index(v, key), rest), own);
  }
  if (!gone.length || v === null) return v;
  if (isObj(v)) {
    const o = new Map(v);
    for (const k of gone) o.delete(typeof k === 'string' ? k : fail(`Cannot delete ${typeOf(k)} field of object`));
    return o;
  }
  if (!Array.isArray(v)) return fail(`Cannot delete fields from ${typeOf(v)}`);
  const a = v;
  const out = new Set<number>();
  for (const k of gone) {
    const [from, to] = isNum(k) ? [place(a, num(k)), place(a, num(k)) + 1] : isObj(k) ? bounds(a.length, k) : fail(`Cannot delete ${typeOf(k)} element of array`);
    for (let i = from; i < to; i++) out.add(i);
  }
  return a.filter((_, i) => !out.has(i));
}

// ---- What the builtins do ----

function length(v: J): J {
  if (v === null) return 0;
  if (typeof v === 'boolean') return fail(`${desc(v)} has no length`);
  if (isNum(v)) return Math.abs(num(v));
  if (typeof v === 'string') return [...v].length;
  return Array.isArray(v) ? v.length : v.size;
}

function keys(v: J, sorted: boolean): J {
  if (isObj(v)) return sorted ? [...v.keys()].sort(codeCmp) : [...v.keys()];
  if (Array.isArray(v)) return v.map((_, i) => i);
  return fail(`${desc(v)} has no keys`);
}

function has(v: J, k: J): boolean {
  if (isObj(v) && typeof k === 'string') return v.has(k);
  if (Array.isArray(v) && isNum(k)) return num(k) >= 0 && num(k) < v.length;
  return fail(`Cannot check whether ${typeOf(v)} has a ${typeOf(k)} key`);
}

function contains(a: J, b: J): boolean {
  if (typeOf(a) !== typeOf(b)) return fail(`${desc(a)} and ${desc(b)} cannot have their containment checked`);
  if (typeof a === 'string' && typeof b === 'string') return a.includes(b);
  if (Array.isArray(a) && Array.isArray(b)) return b.every((y) => a.some((x) => typeOf(x) === typeOf(y) && contains(x, y)));
  if (isObj(a) && isObj(b))
    return [...b].every(([k, y]) => {
      const x = a.get(k);
      return x !== undefined && typeOf(x) === typeOf(y) && contains(x, y);
    });
  return !compare(a, b);
}

function flatten(v: J, depth: number): J[] {
  if (depth < 0) return fail('flatten depth must not be negative');
  return each(v).flatMap((x) => (Array.isArray(x) && depth > 0 ? flatten(x, depth - 1) : [x]));
}

const toString = (v: J) => (typeof v === 'string' ? v : dump(v, ''));

function utf8(s: string) {
  return new TextEncoder().encode(s);
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TSV_ESCAPES: Record<string, string> = { '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' };
const HTML_ESCAPES: Record<string, string> = { '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' };

/** @name applied to a value */
function formatted(name: string, v: J): string {
  switch (name) {
    case 'text':
      return toString(v);
    case 'json':
      return dump(v, '');
    case 'csv':
    case 'tsv': {
      if (!Array.isArray(v)) return fail(`${desc(v)} cannot be ${name}-formatted, only an array can be`);
      return v
        .map((x) => {
          if (x === null) return '';
          if (typeof x === 'boolean' || isNum(x)) return dump(x, '');
          if (typeof x !== 'string') return fail(`${desc(x)} is not valid in a ${name} row`);
          return name === 'csv' ? `"${x.replace(/"/g, '""')}"` : x.replace(/[\\\t\n\r]/g, (c) => TSV_ESCAPES[c] ?? c);
        })
        .join(name === 'csv' ? ',' : '\t');
    }
    case 'html':
      return toString(v).replace(/[<>&'"]/g, (c) => HTML_ESCAPES[c] ?? c);
    case 'uri':
      return Array.from(utf8(toString(v)), (b) => (/[A-Za-z0-9\-_.~]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, '0')}`)).join('');
    case 'sh': {
      const one = (x: J) => (typeof x === 'string' ? `'${x.replace(/'/g, "'\\''")}'` : Array.isArray(x) || isObj(x) ? fail(`${desc(x)} can not be escaped for shell`) : dump(x, ''));
      return Array.isArray(v) ? v.map(one).join(' ') : one(v);
    }
    case 'base32': {
      const bits = Array.from(utf8(toString(v)), (b) => b.toString(2).padStart(8, '0')).join('');
      const s = Array.from(bits.match(/.{1,5}/g) ?? [], (b) => BASE32.charAt(parseInt(b.padEnd(5, '0'), 2))).join('');
      return s.padEnd(Math.ceil(s.length / 8) * 8, '=');
    }
    case 'base32d': {
      const s = toString(v).replace(/=+$/, '');
      const bits = Array.from(s, (c) => BASE32.indexOf(c).toString(2).padStart(5, '0')).join('');
      if (bits.includes('-')) return fail(`${desc(v)} is not valid base32 data`);
      return new TextDecoder().decode(Uint8Array.from(bits.match(/.{8}/g) ?? [], (b) => parseInt(b, 2)));
    }
    case 'base64': {
      let s = '';
      for (const b of utf8(toString(v))) s += String.fromCharCode(b);
      return btoa(s);
    }
    case 'base64d': {
      const s = toString(v).replace(/=+$/, '');
      try {
        return new TextDecoder().decode(Uint8Array.from(atob(s + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0)));
      } catch {
        return fail(`${desc(v)} is not valid base64 data`);
      }
    }
  }
  throw new CompileError(`${name} is not a valid format`);
}
const FORMATS = new Set(['text', 'json', 'csv', 'tsv', 'html', 'uri', 'sh', 'base32', 'base32d', 'base64', 'base64d']);

/** A text's matches of a regex: the first, or with the flag g each */
function* matches(x: J, re: J, flags: J): Generator<RegExpExecArray> {
  if (typeof x !== 'string') return fail(`${desc(x)} cannot be matched, as it is not a string`);
  if (typeof re !== 'string') return fail(`${desc(re)} cannot be matched, as it is not a string`);
  if (flags !== null && typeof flags !== 'string') return fail(`${desc(flags)} is not a string`);
  const f = flags ?? '';
  if (/[^gimnpslx]/.test(f)) return fail(`${f} is not a valid modifier string`);
  // x: spaces and comments out, but for those escaped or in a [class]
  const src = f.includes('x') ? re.replace(/\\.|\[(?:\\.|[^\]])*\]|\s+|#[^\n]*/gs, (part) => (/^[\s#]/.test(part) ? '' : part)) : re;
  for (const m of x.matchAll(compiled(src, `dg${f.includes('i') ? 'i' : ''}${/[sp]/.test(f) ? 's' : ''}`))) {
    if (!m[0] && /[np]/.test(f)) continue;
    yield m;
    if (!f.includes('g')) return;
  }
}
/** With u where it compiles (code points, \p{…}); without where u is stricter than Oniguruma ([\w-]) */
function compiled(re: string, flags: string): RegExp {
  try {
    return new RegExp(re, `${flags}u`);
  } catch {
    try {
      return new RegExp(re, flags);
    } catch (e) {
      return fail(`${re} (at offset 0) is not a valid regex: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
/** The names of a regex's groups in their order, those without one as null */
const groupNames = (re: string) => Array.from(re.matchAll(/\\.|\[(?:\\.|[^\]])*\]|\((?:\?<([A-Za-z_]\w*)>|(?!\?))/gs)).flatMap((m) => (m[0].startsWith('(') ? [m[1] ?? null] : []));

// ---- Lexer ----

type Tok =
  | { t: 'num'; v: number | Spelled }
  | { t: 'str'; parts: (string | Tok[])[] }
  | { t: 'field' | 'var' | 'fmt' | 'ident' | 'op'; v: string }
  | { t: 'eof' };

const OPS = ['|=', '+=', '-=', '*=', '/=', '%=', '//=', '==', '!=', '<=', '>=', '//', '..', '|', ',', '+', '-', '*', '/', '%', '=', '<', '>', '(', ')', '[', ']', '{', '}', ':', ';', '?', '.'];
const ESC: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

/** Tokens from src[i]; inside a string's \( … ) they stop at its closing parenthesis */
function lex(src: string, i = 0, nested = false): { toks: Tok[]; end: number } {
  const toks: Tok[] = [];
  let depth = 0;
  const error = (m: string): never => {
    throw new CompileError(`syntax error: ${m}`);
  };
  while (i < src.length) {
    const c = src.charAt(i);
    const rest = src.slice(i);
    let m: RegExpExecArray | null;
    if (/\s/.test(c)) i++;
    else if (c === '#') while (i < src.length && src[i] !== '\n') i++;
    else if (c === '"') {
      // The literal text read since the last interpolation
      const parts: (string | Tok[])[] = [];
      let lit = '';
      for (i++; src[i] !== '"'; ) {
        if (i >= src.length) error('unterminated string');
        if (src[i] !== '\\') {
          lit += src.charAt(i++);
          continue;
        }
        const e = src.charAt(i + 1);
        if (e === '(') {
          const inner = lex(src, i + 2, true);
          parts.push(lit, inner.toks);
          lit = '';
          i = inner.end + 1;
        } else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) {
          lit += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16));
          i += 6;
        } else {
          lit += ESC[e] ?? error(`invalid escape \\${e}`);
          i += 2;
        }
      }
      i++;
      parts.push(lit);
      toks.push({ t: 'str', parts });
    } else if ((m = /^\.([A-Za-z_]\w*)/.exec(rest))) {
      toks.push({ t: 'field', v: m[0].slice(1) });
      i += m[0].length;
    } else if ((m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(rest))) {
      toks.push({ t: 'num', v: numberOf(m[0]) });
      i += m[0].length;
    } else if ((m = /^([$@]?)([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)/.exec(rest))) {
      // The name always takes part in a match
      const [, sigil, name = ''] = m;
      if (name.includes('::')) throw unsupported('modules');
      toks.push({ t: sigil === '$' ? 'var' : sigil === '@' ? 'fmt' : 'ident', v: name });
      i += m[0].length;
    } else {
      const op = OPS.find((o) => src.startsWith(o, i)) ?? error(`unexpected ${c}`);
      if (nested && op === '(') depth++;
      if (nested && op === ')' && !depth--) return { toks: [...toks, { t: 'eof' }], end: i };
      toks.push({ t: 'op', v: op });
      i += op.length;
    }
  }
  if (nested) error('unterminated string interpolation');
  toks.push({ t: 'eof' });
  return { toks, end: i };
}

// ---- Parser ----

type F =
  | { k: 'id' }
  // opt: with a ? after it, which leaves out what this step cannot take, and only that
  | { k: 'index'; of: F; key: F; opt?: boolean }
  | { k: 'iter'; of: F; opt?: boolean }
  | { k: 'try'; body: F; catch?: F }
  | { k: 'lit'; v: J }
  | { k: 'str'; parts: (string | F)[]; fmt?: string }
  | { k: 'fmt'; name: string }
  | { k: 'arr'; e?: F }
  | { k: 'obj'; entries: { key: F; value: F }[] }
  | { k: 'neg'; e: F }
  | { k: 'pipe' | 'comma' | 'and' | 'or' | 'alt'; a: F; b: F }
  | { k: 'bin'; op: string; a: F; b: F }
  | { k: 'assign'; op: string; a: F; b: F }
  | { k: 'if'; c: F; yes: F; no?: F }
  | { k: 'reduce'; src: F; to: Pattern; init: F; up: F }
  | { k: 'foreach'; src: F; to: Pattern; init: F; up: F; out: F }
  | { k: 'as'; src: F; to: Pattern; body: F }
  | { k: 'var' | 'break'; name: string }
  | { k: 'label'; name: string; body: F }
  | { k: 'def'; name: string; fn: Fn; body: F }
  /** A call of a function that a filter defines or is given; `env` when it is one of DEFS */
  | { k: 'call'; name: string; args: F[]; env?: Env }
  | { k: 'value'; fn: Builtin; args: F[] }
  | { k: 'filter'; fn: Filter; args: F[] };

/** A function: its parameters as in scope (`f/0`, or `$x` for one given by value) and what it does */
interface Fn {
  params: string[];
  body: F;
}
/** What `as` binds: a variable, or variables to the parts at some keys */
type Pattern = string | { key: F; to: Pattern }[];

const ID: F = { k: 'id' };
const lit = (v: J): F => ({ k: 'lit', v });
const ASSIGN = new Set(['=', '|=', '+=', '-=', '*=', '/=', '%=', '//=']);
const EOF: Tok = { t: 'eof' };
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'end', 'as', 'reduce', 'foreach', 'try', 'catch', 'label', 'def', 'import', 'include', 'and', 'or', '__loc__']);

class Parser {
  private i = 0;
  private toks: Tok[];
  /** The names in scope: `$x`, `f/1` with the number of its parameters, `*out` of a label */
  private scope: string[];
  /** What the command gives besides the builtins, by name */
  private host: Host;
  constructor(toks: Tok[], scope: string[], host: Host) {
    this.toks = toks;
    this.scope = scope;
    this.host = host;
  }

  /** The token `ahead` of here; past the last one, the end */
  private at(ahead = 0): Tok {
    return this.toks[this.i + ahead] ?? EOF;
  }
  private get p() {
    return this.at();
  }
  /** Whether the token here (or `ahead` of here) is this one */
  private is(v: string, t: 'op' | 'ident' = 'op', ahead = 0) {
    const p = this.at(ahead);
    return p.t === t && p.v === v;
  }
  private eat(v: string, t: 'op' | 'ident' = 'op') {
    if (!this.is(v, t)) return false;
    this.i++;
    return true;
  }
  private inScope<R>(names: string[], parse: () => R): R {
    const outer = this.scope.length;
    this.scope.push(...names);
    const r = parse();
    this.scope.length = outer;
    return r;
  }
  private expect(v: string, t: 'op' | 'ident' = 'op') {
    if (!this.eat(v, t)) this.error();
  }
  private error(): never {
    const p = this.p;
    throw new CompileError(`syntax error, unexpected ${p.t === 'eof' ? 'end of file' : p.t === 'str' ? 'string' : p.t === 'num' ? String(p.v) : p.t === 'var' ? `$${p.v}` : p.v}`);
  }

  all(): F {
    const f = this.pipe();
    if (this.p.t !== 'eof') this.error();
    return f;
  }

  private pipe(noComma = false): F {
    const a = this.comma(noComma);
    return this.eat('|') ? { k: 'pipe', a, b: this.pipe(noComma) } : a;
  }

  private comma(noComma: boolean): F {
    let a = this.alt();
    while (!noComma && this.eat(',')) a = { k: 'comma', a, b: this.alt() };
    return a;
  }

  private alt(): F {
    const a = this.assign();
    return this.eat('//') ? { k: 'alt', a, b: this.alt() } : a;
  }

  private assign(): F {
    const a = this.or();
    const p = this.p;
    if (p.t !== 'op' || !ASSIGN.has(p.v)) return a;
    this.i++;
    return { k: 'assign', op: p.v, a, b: this.or() };
  }

  private or(): F {
    let a = this.and();
    while (this.eat('or', 'ident')) a = { k: 'or', a, b: this.and() };
    return a;
  }

  private and(): F {
    let a = this.cmp();
    while (this.eat('and', 'ident')) a = { k: 'and', a, b: this.cmp() };
    return a;
  }

  private cmp(): F {
    const a = this.add();
    const p = this.p;
    if (p.t === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(p.v)) {
      this.i++;
      return { k: 'bin', op: p.v, a, b: this.add() };
    }
    return a;
  }

  private add(): F {
    let a = this.mul();
    for (let p = this.p; p.t === 'op' && (p.v === '+' || p.v === '-'); p = this.p) {
      this.i++;
      a = { k: 'bin', op: p.v, a, b: this.mul() };
    }
    return a;
  }

  private mul(): F {
    let a = this.postfix();
    for (let p = this.p; p.t === 'op' && (p.v === '*' || p.v === '/' || p.v === '%'); p = this.p) {
      this.i++;
      a = { k: 'bin', op: p.v, a, b: this.postfix() };
    }
    return a;
  }

  /** A term with its suffixes (.a, [i], [], ?) and `as $x | …` */
  private postfix(noAs = false): F {
    /** Whether `t` ends in a step a ? may stand behind; behind ( ) it takes the whole */
    let step = !this.is('(');
    let t = this.term();
    for (;; step = true) {
      const p = this.p;
      if (p.t === 'field') {
        this.i++;
        t = { k: 'index', of: t, key: lit(p.v) };
      } else if (p.t === 'op' && p.v === '.' && this.at(1).t === 'str') {
        this.i++;
        t = { k: 'index', of: t, key: this.term() };
      } else if (this.is('[') || (this.is('.') && this.is('[', 'op', 1))) {
        if (this.is('.')) this.i++;
        t = this.bracket(t);
      } else if (this.eat('?')) t = step && (t.k === 'index' || t.k === 'iter') && !t.opt ? { ...t, opt: true } : { k: 'try', body: t };
      else if (!noAs && this.is('as', 'ident')) {
        this.i++;
        const { to, names } = this.pattern();
        if (this.is('?')) throw unsupported('?// (patterns to try in turn; look at the type with if instead)');
        this.expect('|');
        return { k: 'as', src: t, to, body: this.inScope(names, () => this.pipe()) };
      } else return t;
    }
  }

  /** What follows `as`, and the names it binds */
  private pattern(): { to: Pattern; names: string[] } {
    const names: string[] = [];
    const variable = (v: string) => {
      this.i++;
      names.push(`$${v}`);
      return `$${v}`;
    };
    const read = (): Pattern => {
      if (this.p.t === 'var') return variable(this.p.v);
      const parts: { key: F; to: Pattern }[] = [];
      if (this.eat('[')) {
        do parts.push({ key: lit(parts.length), to: read() });
        while (this.eat(','));
        this.expect(']');
        return parts;
      }
      this.expect('{');
      do {
        const p = this.p;
        const key = p.t === 'var' ? lit(p.v) : this.key().key;
        if (p.t === 'var') parts.push({ key, to: variable(p.v) });
        // {$a} binds; {$a: [$b]} does, and reads on
        if (p.t === 'var' && !this.is(':')) continue;
        this.expect(':');
        parts.push({ key, to: read() });
      } while (this.eat(','));
      this.expect('}');
      return parts;
    };
    return { to: read(), names };
  }

  /** `reduce` and `foreach`: SRC as $x (INIT; UPDATE[; OUT]) */
  private fold(k: 'reduce' | 'foreach'): F {
    const src = this.postfix(true);
    this.expect('as', 'ident');
    const { to, names } = this.pattern();
    this.expect('(');
    const init = this.pipe();
    this.expect(';');
    return this.inScope(names, () => {
      const up = this.pipe();
      const out = k === 'foreach' && this.eat(';') ? this.pipe() : ID;
      this.expect(')');
      return k === 'reduce' ? { k, src, to, init, up } : { k, src, to, init, up, out };
    });
  }

  /** `def f(g; $x): BODY;` and the filter after it that may use it */
  private def(): F {
    const word = () => {
      const p = this.p;
      if (p.t !== 'ident' && p.t !== 'var') this.error();
      this.i++;
      return p.t === 'var' ? `$${p.v}` : p.v;
    };
    const f = word();
    const params: string[] = [];
    if (this.eat('(')) {
      do {
        const w = word();
        params.push(w.startsWith('$') ? w : `${w}/0`);
      } while (this.eat(';'));
      this.expect(')');
    }
    const name = `${f}/${params.length}`;
    this.expect(':');
    const body = this.inScope([name, ...params, ...params.map(asFunction)], () => this.pipe());
    this.expect(';');
    return { k: 'def', name, fn: { params, body }, body: this.inScope([name], () => this.pipe()) };
  }

  /** [ ] after a term: .[], .[i], .[a:b] */
  private bracket(of: F): F {
    this.expect('[');
    if (this.eat(']')) return { k: 'iter', of };
    const slice = (start: F, end: F): F => {
      this.expect(']');
      return { k: 'index', of, key: { k: 'obj', entries: [{ key: lit('start'), value: start }, { key: lit('end'), value: end }] } };
    };
    if (this.eat(':')) return slice(lit(null), this.pipe());
    const key = this.pipe();
    if (this.eat(':')) return slice(key, this.is(']') ? lit(null) : this.pipe());
    this.expect(']');
    return { k: 'index', of, key };
  }

  private str(t: Extract<Tok, { t: 'str' }>, fmt?: string): F {
    const parts = t.parts.map((p) => (typeof p === 'string' ? p : new Parser(p, this.scope, this.host).all()));
    return parts.every((p) => typeof p === 'string') && !fmt ? lit(parts.join('')) : { k: 'str', parts, fmt };
  }

  private term(): F {
    const p = this.p;
    this.i++;
    switch (p.t) {
      case 'num':
        return lit(p.v);
      case 'str':
        return this.str(p);
      case 'field':
        return { k: 'index', of: ID, key: lit(p.v) };
      case 'fmt':
        if (!FORMATS.has(p.v)) throw new CompileError(`${p.v} is not a valid format`);
        if (this.p.t === 'str') {
          const s = this.p;
          this.i++;
          return this.str(s, p.v);
        }
        return { k: 'fmt', name: p.v };
      case 'var':
        if (p.v === '__loc__') throw unsupported('$__loc__');
        if (!this.scope.includes(`$${p.v}`)) throw new CompileError(`$${p.v} is not defined`);
        return { k: 'var', name: `$${p.v}` };
      case 'op':
        switch (p.v) {
          case '.':
            if (this.p.t === 'str') return { k: 'index', of: ID, key: this.term() };
            return ID;
          case '..':
            return this.named('recurse/0', []);
          case '(': {
            const e = this.pipe();
            this.expect(')');
            return e;
          }
          case '[': {
            if (this.eat(']')) return { k: 'arr' };
            const e = this.pipe();
            this.expect(']');
            return { k: 'arr', e };
          }
          case '{':
            return this.object();
          case '-':
            return { k: 'neg', e: this.postfix() };
        }
        break;
      case 'ident':
        switch (p.v) {
          case 'true':
          case 'false':
            return lit(p.v === 'true');
          case 'null':
            return lit(null);
          case 'if':
            return this.ifRest();
          case 'try': {
            const body = this.postfix(true);
            return { k: 'try', body, catch: this.eat('catch', 'ident') ? this.postfix(true) : undefined };
          }
          case 'reduce':
          case 'foreach':
            return this.fold(p.v);
          case 'def':
            return this.def();
          case 'label':
          case 'break': {
            const v = this.p;
            if (v.t !== 'var') this.error();
            this.i++;
            const name = `*${v.v}`;
            if (p.v === 'label') {
              this.expect('|');
              return { k: 'label', name, body: this.inScope([name], () => this.pipe()) };
            }
            if (!this.scope.includes(name)) throw new CompileError(`$*label-${v.v} is not defined`);
            return { k: 'break', name };
          }
          case 'import':
          case 'include':
            throw unsupported(`${p.v} (modules; write the functions in the filter with def)`);
        }
        if (KEYWORDS.has(p.v)) break;
        return this.call(p.v);
      case 'eof':
        break;
    }
    this.i--;
    this.error();
  }

  /** if's condition and branches, after `if` or `elif` */
  private ifRest(): F {
    const c = this.pipe();
    this.expect('then', 'ident');
    const yes = this.pipe();
    if (this.eat('elif', 'ident')) return { k: 'if', c, yes, no: this.ifRest() };
    const no = this.eat('else', 'ident') ? this.pipe() : undefined;
    this.expect('end', 'ident');
    return { k: 'if', c, yes, no };
  }

  private call(name: string): F {
    const args: F[] = [];
    if (this.eat('(')) {
      do args.push(this.pipe());
      while (this.eat(';'));
      this.expect(')');
    }
    return this.named(`${name}/${args.length}`, args);
  }

  /** The call of a function by its name and number of parameters: the filter's own, a builtin, or the command's */
  private named(name: string, args: F[]): F {
    if (this.scope.includes(name)) return { k: 'call', name, args };
    const filter = FILTERS[name];
    if (filter) return { k: 'filter', fn: filter, args };
    const fn = BUILTINS[name] ?? this.host(name);
    if (fn) return { k: 'value', fn, args };
    const env = defined(name);
    if (env) return { k: 'call', name, args, env };
    const word = name.slice(0, name.indexOf('/'));
    const instead = LEFT_OUT.get(word);
    throw instead ? unsupported(`${word} (${instead})`) : new CompileError(`${name} is not defined`);
  }

  private object(): F {
    const entries: { key: F; value: F }[] = [];
    if (this.eat('}')) return { k: 'obj', entries };
    do {
      const { key, short } = this.key();
      if (this.eat(':')) entries.push({ key, value: this.pipe(true) });
      else if (short) entries.push({ key, value: short });
      else this.error();
    } while (this.eat(','));
    this.expect('}');
    return { k: 'obj', entries };
  }

  /** An object's key, and its value when it stands alone */
  private key(): { key: F; short?: F } {
    const p = this.p;
    this.i++;
    const field = (key: F) => ({ key, short: { k: 'index', of: ID, key } satisfies F });
    if (p.t === 'ident' || p.t === 'field') return field(lit(p.v));
    if (p.t === 'str') return field(this.str(p));
    if (p.t === 'fmt' && this.p.t === 'str') {
      const s = this.p;
      this.i++;
      return field(this.str(s, p.v));
    }
    if (p.t === 'op' && p.v === '(') {
      const key = this.pipe();
      this.expect(')');
      return { key };
    }
    this.i--;
    if (p.t === 'var') return { key: lit(p.v), short: this.term() };
    this.error();
  }
}

// ---- Evaluation ----

/** What the names in scope stand for where a filter runs */
interface Env {
  name: string;
  /** A variable's */
  value?: J;
  /** A function's, and for a filter given as an argument where it was written */
  fn?: Fn;
  from?: Env;
  up?: Env;
}
const lookup = (env: Env | undefined, name: string): Env => {
  for (let e = env; e; e = e.up) if (e.name === name) return e;
  // The parser lets no other name through
  throw new Error(`jq: ${name} has no value`);
};
/** The name a parameter's filter is called by: `x/0` for `$x` too */
const asFunction = (param: string) => (param.startsWith('$') ? `${param.slice(1)}/0` : param);

/**
 * How a filter's results go from step to step: as values alone, or (for path() and what changes a part) with the place
 * in the input each came from. One evaluator serves both, and what needs no places pays nothing for them
 */
interface Mode<T> {
  value(t: T): J;
  /** A value that is no part of the input */
  made(v: J): T;
  index(t: T, k: J): T;
  each(t: T): Iterable<T>;
  /**
   * In a change or a fold, what its state holds alone: the filter's input is that state, and its result the next. ONCE
   * are the filters that take care of it
   */
  own?: Own;
}
const VALUES: Mode<J> = { value: (v) => v, made: (v) => v, index, each };

/** A value and its place; no path for one that is no part of the input */
interface Placed {
  v: J;
  path?: Path;
}
const NOT_PLACED = 'Invalid path expression';
/** A step from what is no part of the input, where its place is asked for: a mistake in the filter, which a ? does not hide */
class NoPlace extends JqError {}
const noPlace = (attempt: string): never => {
  throw new NoPlace(`${NOT_PLACED} near attempt to ${attempt}`);
};
const PLACES: Mode<Placed> = {
  value: (t) => t.v,
  made: (v) => ({ v }),
  index: ({ v, path }, k) => ({ path: [...(path ?? noPlace(`access element ${clip(k)} of ${clip(v, 29)}`)), k], v: index(v, k) }),
  each: ({ v, path }) => {
    if (!path) return noPlace(`iterate through ${clip(v, 29)}`);
    return isObj(v) ? Array.from(v, ([k, y]) => ({ v: y, path: [...path, k] })) : each(v).map((y, i) => ({ v: y, path: [...path, i] }));
  }
};
/** The places in `x` a filter leads to */
function* places(f: F, x: J, env: Env | undefined): Generator<Path> {
  for (const { v, path } of ev(f, { v: x, path: [] }, PLACES, env)) yield path ?? fail(`${NOT_PLACED} with result ${clip(v, 29)}`);
}

/** `x` with each place a filter leads to changed to the first of what `to` gives for it; it goes when that is nothing */
function change(x: J, at: F, env: Env | undefined, own: Own, to: (old: J) => Iterable<J>): J {
  const gone: Path[] = [];
  let out = x;
  const paths = places(at, x, env);
  // Found before the first change when that may write in `x`
  for (const path of own.any ? [...paths] : paths) {
    const v = first(to(path.reduce(index, out)));
    if (v === undefined) gone.push(path);
    else out = set(out, path, v, own);
  }
  return without(out, gone);
}

/** A builtin's argument: the filter, run on an input where the builtin was called */
type Arg = (x: J) => Iterable<J>;
/** A builtin that gives values: its input and its arguments' filters */
type Builtin = (x: J, ...a: Arg[]) => Iterable<J>;
/** A builtin whose results are parts of its input */
type Filter = <T>(x: T, m: Mode<T>, env: Env | undefined, ...a: F[]) => Iterable<T>;
/** The builtins of a command line: input, debug and those that end it */
type Host = (name: string) => Builtin | undefined;

const first = <T>(it: Iterable<T>): T | undefined => {
  for (const v of it) return v;
  return undefined;
};
/** `x`, then what `next` gives for it, and for each of those: depth first, however deep */
function* descend<T>(x: T, next: (t: T) => Iterable<T>): Generator<T> {
  const open: Iterator<T>[] = [[x][Symbol.iterator]()];
  for (let it = open.at(-1); it; it = open.at(-1)) {
    const r = it.next();
    if (r.done) open.pop();
    else {
      yield r.value;
      open.push(next(r.value)[Symbol.iterator]());
    }
  }
}
/** The items of an array sorted by f's outputs */
function sortedBy(x: J, f: Arg): { key: J[]; v: J }[] {
  if (!Array.isArray(x)) return fail(`${desc(x)} cannot be sorted, as it is not an array`);
  return x.map((v) => ({ key: [...f(v)], v })).sort((a, b) => compare(a.key, b.key));
}
/** A match's named groups; one that took no part is null */
const captured = (m: RegExpExecArray): JObj => new Map(Object.entries(m.groups ?? {}).map(([k, v]) => [k, v ?? null]));
function* sub(x: J, re: Arg, to: Arg, flags: Arg, g: string): Generator<J> {
  for (const r of re(x))
    for (const f of flags(x)) {
      // One text for each of what `to` gives
      const out: J[] = [];
      let at = 0;
      const rest = (end?: number) => toString(x).slice(at, end);
      for (const m of matches(x, r, plus(f, g))) {
        let i = 0;
        for (const s of to(captured(m))) {
          out[i] = plus(out[i] ?? null, plus(rest(m.index), s));
          i++;
        }
        at = m.index + m[0].length;
      }
      yield* out.length ? out.map((s) => plus(s, rest())) : [x];
    }
}
/** NAME/1, given a regex or [regex, flags], and NAME/2, given both */
const byRegex = (name: string, run: (x: J, re: J, flags: J) => Iterable<J>): Record<string, Builtin> => ({
  [`${name}/1`]: function* (x, re) {
    for (const r of re(x)) {
      const [src = null, flags = null] = Array.isArray(r) ? r : typeof r === 'string' ? [r] : fail(`${typeOf(r)} not a string or array`);
      yield* run(x, src, flags);
    }
  },
  [`${name}/2`]: function* (x, re, flags) {
    for (const r of re(x)) for (const f of flags(x)) yield* run(x, r, f);
  }
});
/** What match gives for each match */
function* matchObjects(x: J, re: J, flags: J): Generator<J> {
  const names = groupNames(toString(re));
  // Places count characters
  const chars = (t: string) => (/[\ud800-\udbff]/.test(t) ? [...t].length : t.length);
  const group = (string: string | undefined, start = 0): [string, J][] =>
    string === undefined
      ? [['offset', -1], ['string', null], ['length', 0]]
      : [['offset', chars(toString(x).slice(0, start))], ['length', chars(string)], ['string', string]];
  for (const m of matches(x, re, flags)) yield new Map<string, J>([...group(m[0], m.index), ['captures', m.slice(1).map((s, i) => new Map<string, J>([...group(s, m.indices?.[i + 1]?.[0]), ['name', names[i] ?? null]]))]]);
}
function pieces(x: J, re: J, flags: J): string[] {
  const out: string[] = [];
  let at = 0;
  for (const m of matches(x, re, plus(flags, 'g'))) {
    out.push(toString(x).slice(at, m.index));
    at = m.index + m[0].length;
  }
  return [...out, toString(x).slice(at)];
}

const math = (fn: (n: number) => number | boolean) =>
  function* (x: J) {
    yield fn(num(x));
  };
const math2 = (fn: (a: number, b: number) => number) =>
  function* (x: J, a: Arg, b: Arg) {
    for (const n of b(x)) for (const v of a(x)) yield fn(num(v), num(n));
  };
const str1 = (fn: (s: string, a: string) => J, name: string) =>
  function* (x: J, a: Arg) {
    for (const v of a(x)) yield typeof x === 'string' && typeof v === 'string' ? fn(x, v) : fail(`${name}() requires string inputs`);
  };

/** An object with each value mapped; a key whose value maps to nothing is left out */
function entriesMap(o: JObj, f: (v: J) => J | undefined): JObj {
  const out: JObj = new Map();
  for (const [k, v] of o) {
    const y = f(v);
    if (y !== undefined) out.set(k, y);
  }
  return out;
}

const toEntries = (x: J): JObj[] => each(keys(x, false)).map((k) => new Map([['key', k], ['value', index(x, k)]]));

const BOUNDS = 'Range bounds must be numeric';

function fromEntries(x: J): J[] {
  const o: JObj = new Map();
  for (const e of each(x)) {
    if (!isObj(e)) return fail(`Cannot index ${typeOf(e)} with "key"`);
    const k = ['key', 'k', 'name', 'Name', 'K', 'Key'].map((n) => e.get(n) ?? null).find(truthy) ?? null;
    const v = ['value', 'v', 'Value'].map((n) => e.get(n)).find((y) => y !== undefined) ?? null;
    o.set(typeof k === 'string' ? k : isNum(k) || typeof k === 'boolean' ? dump(k, '') : fail(`Cannot use ${desc(k)} as object key`), v);
  }
  return [o];
}
const uniqueBy = (x: J, f: Arg): J[] => [
  sortedBy(x, f)
    .filter((e, i, all) => {
      const before = all[i - 1];
      return !before || compare(before.key, e.key);
    })
    .map((e) => e.v)
];
const minBy = (x: J, f: Arg): J[] => [sortedBy(x, f)[0]?.v ?? null];
// The last of equal keys, as jq gives
const maxBy = (x: J, f: Arg): J[] => [sortedBy(x, f).at(-1)?.v ?? null];
/** Whether any of what a filter gives for some values is true */
const some = (xs: Iterable<J>, f: Arg): boolean => {
  for (const x of xs) for (const v of f(x)) if (truthy(v)) return true;
  return false;
};
const every = (xs: Iterable<J>, f: Arg): boolean => {
  for (const x of xs) for (const v of f(x)) if (!truthy(v)) return false;
  return true;
};
/** Seconds since 1970 as jq's broken down time (its month from 0, then the days of the week and the year), and back */
const brokenDown = (x: J): J[] => {
  const ms = num(x, 'gmtime() requires numeric inputs') * 1000;
  const f = fieldsOf(ms, UTC);
  return [f.y, f.mo - 1, f.d, f.h, f.mi, f.s + (ms - Math.floor(ms / 1000) * 1000) / 1000, new Date(ms).getUTCDay(), Math.floor((ms - Date.UTC(f.y, 0)) / 86400000)];
};
const seconds = (x: J, what: string): number => {
  if (!Array.isArray(x) || x.length < 6) return fail(`${what} requires parsed datetime inputs`);
  const [y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0] = x.map((n) => num(n, `${what} requires parsed datetime inputs`));
  return Math.floor(Date.UTC(y, mo, d, h, mi, s) / 1000);
};
/** What strptime reads for each letter: its form, and where in the broken down time it goes */
const DATE_PARTS: Record<string, [string, number]> = { Y: ['\\d{4}', 0], m: ['\\d\\d?', 1], b: ['[A-Za-z]{3}', 1], B: ['[A-Za-z]+', 1], d: ['\\d\\d?', 2], e: [' ?\\d\\d?', 2], H: ['\\d\\d?', 3], M: ['\\d\\d?', 4], S: ['\\d\\d?', 5], Z: ['[A-Za-z]+', 6], z: ['Z|[-+]\\d\\d:?\\d\\d', 6], a: ['[A-Za-z]{3}', 6], A: ['[A-Za-z]+', 6] };

const BUILTINS: Record<string, Builtin> = {
  'not/0': (x) => [!truthy(x)],
  'length/0': (x) => [length(x)],
  'utf8bytelength/0': (x) => [typeof x === 'string' ? utf8(x).length : fail(`${desc(x)} only strings have UTF-8 byte length`)],
  'keys/0': (x) => [keys(x, true)],
  'keys_unsorted/0': (x) => [keys(x, false)],
  'has/1': function* (x, k) {
    for (const v of k(x)) yield has(x, v);
  },
  'in/1': function* (x, o) {
    for (const v of o(x)) yield has(v, x);
  },
  'contains/1': function* (x, b) {
    for (const v of b(x)) yield contains(x, v);
  },
  'inside/1': function* (x, b) {
    for (const v of b(x)) yield contains(v, x);
  },
  'map/1': (x, f) => [each(x).flatMap((v) => [...f(v)])],
  'map_values/1': (x, f) => {
    if (Array.isArray(x)) return [x.flatMap((v) => [first(f(v))].filter((y) => y !== undefined))];
    if (isObj(x)) return [entriesMap(x, (v) => first(f(v)))];
    return fail(`Cannot iterate over ${desc(x)}`);
  },
  'walk/1': function* w(x, f): Generator<J> {
    const inner = Array.isArray(x) ? x.flatMap((v) => [...w(v, f)]) : isObj(x) ? entriesMap(x, (v) => first(w(v, f))) : x;
    yield* f(inner);
  },
  'to_entries/0': (x) => [toEntries(x)],
  'from_entries/0': fromEntries,
  'with_entries/1': (x, f) => fromEntries(toEntries(x).flatMap((e) => [...f(e)])),
  'add/0': (x) => {
    const own = new Own();
    return [each(x).reduce<J>((a, b) => plus(a, b, own), null)];
  },
  'any/0': (x) => [each(x).some(truthy)],
  'all/0': (x) => [each(x).every(truthy)],
  'any/1': (x, f) => [some(each(x), f)],
  'all/1': (x, f) => [every(each(x), f)],
  'any/2': (x, g, f) => [some(g(x), f)],
  'all/2': (x, g, f) => [every(g(x), f)],
  'range/1': function* (x, n) {
    for (const to of n(x)) for (let i = 0, end = num(to, BOUNDS); i < end; i++) yield i;
  },
  'range/2': function* (x, a, b) {
    for (const from of a(x)) for (const to of b(x)) for (let i = num(from, BOUNDS), end = num(to, BOUNDS); i < end; i++) yield i;
  },
  'range/3': function* (x, a, b, s) {
    for (const from of a(x))
      for (const to of b(x))
        for (const by of s(x)) {
          const [f, t, d] = [num(from, BOUNDS), num(to, BOUNDS), num(by, BOUNDS)];
          if (d > 0) for (let i = f; i < t; i += d) yield i;
          else if (d < 0) for (let i = f; i > t; i += d) yield i;
        }
  },
  ...Object.fromEntries((['acos', 'acosh', 'asin', 'asinh', 'atan', 'atanh', 'cbrt', 'ceil', 'cos', 'cosh', 'exp', 'expm1', 'floor', 'log', 'log10', 'log1p', 'log2', 'sin', 'sinh', 'sqrt', 'tan', 'tanh', 'trunc'] as const).map((n) => [`${n}/0`, math(Math[n])])),
  'fabs/0': math(Math.abs),
  'round/0': math((n) => Math.sign(n) * Math.round(Math.abs(n))),
  'exp2/0': math((n) => 2 ** n),
  'exp10/0': math((n) => 10 ** n),
  'pow/2': math2((a, b) => a ** b),
  'atan2/2': math2(Math.atan2),
  'fmin/2': math2(Math.min),
  'fmax/2': math2(Math.max),
  'fmod/2': math2((a, b) => a % b),
  'ldexp/2': math2((a, b) => a * 2 ** b),
  'infinite/0': () => [Infinity],
  'nan/0': () => [NaN],
  'isinfinite/0': math((n) => Math.abs(n) === Infinity),
  'isnan/0': math(Number.isNaN),
  'isnormal/0': math((n) => Number.isFinite(n) && Math.abs(n) >= 2 ** -1022),
  'tostring/0': (x) => [toString(x)],
  'tonumber/0': (x) => {
    if (isNum(x)) return [x];
    if (typeof x === 'string' && /^\s*-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*$/.test(x)) return [numberOf(x.trim())];
    return fail(`Cannot parse ${typeof x === 'string' ? `'${x}'` : desc(x)} as JSON`);
  },
  'type/0': (x) => [typeOf(x)],
  'tojson/0': (x) => [dump(x, '')],
  'fromjson/0': (x) => {
    if (typeof x !== 'string') return fail(`${desc(x)} cannot be parsed as JSON`);
    const { values, error } = parseAll(x);
    if (error) return fail(`${error} (while parsing '${x}')`);
    return values.length === 1 ? values : fail(`Unexpected extra JSON values (while parsing '${x}')`);
  },
  'ascii_downcase/0': (x) => [typeof x === 'string' ? x.replace(/[A-Z]/g, (c) => c.toLowerCase()) : fail('ascii_downcase input must be a string')],
  'ascii_upcase/0': (x) => [typeof x === 'string' ? x.replace(/[a-z]/g, (c) => c.toUpperCase()) : fail('ascii_upcase input must be a string')],
  'ltrimstr/1': function* (x, a) {
    for (const v of a(x)) yield typeof x === 'string' && typeof v === 'string' && x.startsWith(v) ? x.slice(v.length) : x;
  },
  'rtrimstr/1': function* (x, a) {
    for (const v of a(x)) yield typeof x === 'string' && typeof v === 'string' && x.endsWith(v) && v ? x.slice(0, -v.length) : x;
  },
  'startswith/1': str1((s, a) => s.startsWith(a), 'startswith'),
  'endswith/1': str1((s, a) => s.endsWith(a), 'endswith'),
  'trim/0': (x) => [typeof x === 'string' ? x.trim() : fail(`${desc(x)} cannot be trimmed`)],
  'ltrim/0': (x) => [typeof x === 'string' ? x.trimStart() : fail(`${desc(x)} cannot be trimmed`)],
  'rtrim/0': (x) => [typeof x === 'string' ? x.trimEnd() : fail(`${desc(x)} cannot be trimmed`)],
  'explode/0': (x) => [typeof x === 'string' ? Array.from(x, (c) => c.codePointAt(0) ?? 0) : fail('explode input must be a string')],
  'implode/0': (x) => [Array.isArray(x) ? x.map((c) => (isNum(c) && num(c) >= 0 && num(c) <= 0x10ffff ? String.fromCodePoint(Math.trunc(num(c))) : fail('Unicode codepoint must be numeric'))).join('') : fail('implode input must be an array')],
  'indices/1': function* (x, i) {
    for (const v of i(x)) yield typeof x === 'string' && typeof v === 'string' ? indices([...x], [...v]) : Array.isArray(x) && !Array.isArray(v) ? indices(x, [v]) : index(x, v);
  },
  'join/1': function* (x, sep) {
    for (const s of sep(x)) {
      if (typeof s !== 'string') return fail(`${desc(s)} and ${desc('')} cannot be added`);
      yield each(x)
        .map((v) => (v === null ? '' : typeof v === 'string' ? v : isNum(v) || typeof v === 'boolean' ? dump(v, '') : fail(`Cannot join with ${typeOf(v)}`)))
        .join(s);
    }
  },
  ...byRegex('test', (x, re, flags) => [first(matches(x, re, flags)) !== undefined]),
  ...byRegex('match', matchObjects),
  ...byRegex('capture', function* (x, re, flags) {
    for (const m of matches(x, re, flags)) yield captured(m);
  }),
  ...byRegex('scan', function* (x, re, flags) {
    for (const m of matches(x, re, plus(flags, 'g'))) yield m.length > 1 ? m.slice(1).map((s) => s ?? null) : m[0];
  }),
  ...byRegex('splits', pieces),
  ...byRegex('split', (x, re, flags) => [pieces(x, re, flags)]),
  // Of one argument, by a text and not a regex
  'split/1': str1(splitStr, 'split'),
  'sub/2': (x, re, to) => sub(x, re, to, () => [null], ''),
  'sub/3': (x, re, to, flags) => sub(x, re, to, flags, ''),
  'gsub/2': (x, re, to) => sub(x, re, to, () => [null], 'g'),
  'gsub/3': (x, re, to, flags) => sub(x, re, to, flags, 'g'),
  'sort/0': (x) => [Array.isArray(x) ? [...x].sort(compare) : fail(`${desc(x)} cannot be sorted, as it is not an array`)],
  'sort_by/1': (x, f) => [sortedBy(x, f).map((e) => e.v)],
  'group_by/1': (x, f) => {
    const groups: { key: J[]; vs: J[] }[] = [];
    for (const e of sortedBy(x, f)) {
      const last = groups.at(-1);
      if (last && !compare(last.key, e.key)) last.vs.push(e.v);
      else groups.push({ key: e.key, vs: [e.v] });
    }
    return [groups.map((g) => g.vs)];
  },
  'unique/0': (x) => uniqueBy(x, (v) => [v]),
  'unique_by/1': uniqueBy,
  'min/0': (x) => minBy(x, (v) => [v]),
  'max/0': (x) => maxBy(x, (v) => [v]),
  'min_by/1': minBy,
  'max_by/1': maxBy,
  'reverse/0': (x) => [x === null ? [] : typeof x === 'string' ? [...x].reverse().join('') : Array.isArray(x) ? [...x].reverse() : fail(`Cannot reverse ${desc(x)}`)],
  'isempty/1': (x, f) => [first(f(x)) === undefined],
  'flatten/0': (x) => [flatten(x, 1e9)],
  'flatten/1': function* (x, d) {
    for (const n of d(x)) yield flatten(x, num(n));
  },
  'error/0': (x) => {
    throw new JqError(x);
  },
  'delpaths/1': function* (x, ps) {
    for (const paths of ps(x)) yield without(x, Array.isArray(paths) ? paths.map((p) => (Array.isArray(p) ? p : fail(`Path must be specified as array, not ${typeOf(p)}`))) : fail('Paths must be specified as an array'));
  },
  'format/1': function* (x, name) {
    for (const n of name(x)) yield typeof n === 'string' && FORMATS.has(n) ? formatted(n, x) : fail(`${toString(n)} is not a valid format`);
  },
  'now/0': () => [Date.now() / 1000],
  'gmtime/0': (x) => [brokenDown(x)],
  'mktime/0': (x) => [seconds(x, 'mktime')],
  'strftime/1': function* (x, f) {
    for (const format of f(x)) yield typeof format === 'string' ? formatDate(format, (isNum(x) ? num(x) : seconds(x, 'strftime/1')) * 1000, UTC) : fail('strftime/1 requires a string format');
  },
  'strptime/1': function* (x, f) {
    for (const format of f(x)) {
      if (typeof x !== 'string' || typeof format !== 'string') return fail(`strptime/1 requires string inputs and arguments`);
      const parts: number[] = [];
      const re = format
        .replace(/%T/g, '%H:%M:%S')
        .replace(/%F/g, '%Y-%m-%d')
        .replace(/%(.)|[\\^$.*+?()[\]{}|/]/g, (c, letter?: string) => {
          if (!letter) return `\\${c}`;
          const [form, part] = DATE_PARTS[letter] ?? fail(`not supported in this shell: %${letter} in strptime`);
          parts.push(part);
          return `(${form})`;
        });
      const m = new RegExp(`^${re}$`).exec(x) ?? fail(`date "${x}" does not match format "${format}"`);
      const t = [1900, 0, 1, 0, 0, 0, 0];
      for (const [i, part] of parts.entries()) {
        const word = m[i + 1] ?? '';
        t[part] = part !== 1 ? Number(word) : /\d/.test(word) ? Number(word) - 1 : 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(word.slice(0, 3).toLowerCase()) / 3;
      }
      yield brokenDown(seconds(t.slice(0, 6), 'strptime/1'));
    }
  }
};

const FILTERS: Record<string, Filter> = {
  'empty/0': () => [],
  'select/1': function* (x, m, env, f) {
    for (const c of ev(f, m.value(x), VALUES, env)) if (truthy(c)) yield x;
  },
  'values/0': (x, m) => (m.value(x) === null ? [] : [x]),
  'iterables/0': (x, m) => (iterable(m.value(x)) ? [x] : []),
  'scalars/0': (x, m) => (iterable(m.value(x)) ? [] : [x]),
  ...Object.fromEntries(['null', 'boolean', 'number', 'string', 'array', 'object'].map((type): [string, Filter] => [`${type}s/0`, (x, m) => (typeOf(m.value(x)) === type ? [x] : [])])),
  'recurse/0': (x, m) => descend(x, (t) => (iterable(m.value(t)) ? m.each(t) : [])),
  'recurse/1': (x, m, env, f) => descend(x, (t) => ev(f, t, m, env)),
  // The same input each time, as jq does
  'repeat/1': function* (x, m, env, f) {
    for (;;) yield* ev(f, x, m, env);
  },
  'limit/2': function* (x, m, env, n, f) {
    for (const max of ev(n, m.value(x), VALUES, env)) {
      let left = num(max);
      if (!left) continue;
      for (const v of ev(f, x, m, env)) {
        yield v;
        if (!--left) break;
      }
    }
  },
  'getpath/1': function* (x, m, env, p) {
    for (const path of ev(p, m.value(x), VALUES, env)) yield asPath(path).reduce((t, k) => m.index(t, k), x);
  },
  'path/1': function* (x, m, env, f) {
    for (const path of places(f, m.value(x), env)) yield m.made(path);
  }
};

/** The builtins written in jq, one a line; each is read when a filter first calls it */
const DEFS = new Map(
  String.raw`
def error(msg): msg | error;
def add(f): reduce f as $x (null; . + $x);
def abs: if . < 0 then -. else . end;
def toarray: if type == "array" then . else [.] end;
def setpath($p; $v): getpath($p) = $v;
def del(f): delpaths([path(f)]);
def paths: path(..) | select(length > 0);
def paths(f): path(.. | select(f)) | select(length > 0);
def leaf_paths: paths(scalars);
def pick(f): . as $in | reduce path(f) as $p (null; setpath($p; $in | getpath($p)));
def recurse(f; cond): recurse(f | select(cond));
def while(cond; f): select(cond) | recurse(f | select(cond));
def until(cond; f): recurse(select(cond | not) | f) | select(cond);
def first: .[0];
def last: .[-1];
def nth($n): .[$n];
def first(f): limit(1; f);
def last(f): reduce f as $x (null; $x);
def nth($n; f): if $n < 0 then error("nth doesn't support negative indices") else label $out | foreach f as $x ($n + 1; . - 1; if . <= 0 then $x, break $out else empty end) end;
def index($i): indices($i) | .[0];
def rindex($i): indices($i) | .[-1:][0];
def combinations: if length == 0 then [] else .[0][] as $x | (.[1:] | combinations) as $rest | [$x] + $rest end;
def combinations(n): . as $in | [range(n) | $in] | combinations;
def transpose: [range(0; map(length) | max // 0) as $i | [.[][$i]]];
def bsearch($x): (map(select(. < $x)) | length) as $i | if $i < length and .[$i] == $x then $i else -1 - $i end;
def ascii: [.] | implode;
def isfinite: type == "number" and (isinfinite | not);
def finites: select(isfinite);
def normals: numbers | select(isnormal);
def tostream: path(def r: (.[]? | r), .; r) as $p | getpath($p) | reduce path(.[]?) as $q ([$p, .]; [$p + $q]);
def fromstream(f): {x: null, e: false} as $init | foreach f as $i ($init; if .e then $init else . end | if $i | length == 2 then setpath(["e"]; $i[0] | length == 0) | setpath(["x"] + $i[0]; $i[1]) else setpath(["e"]; $i[0] | length == 1) end; if .e then .x else empty end);
def truncate_stream(f): . as $n | null | f | . as $in | if (.[0] | length) > $n then setpath([0]; $in[0][$n:]) else empty end;
def INDEX(rows; f): reduce rows as $row ({}; .[$row | f | tostring] = $row);
def INDEX(f): INDEX(.[]; f);
def IN(s): any(s == .; .);
def IN(src; s): any(src == s; .);
def JOIN($idx; f): [.[] | [., $idx[f]]];
def JOIN($idx; s; f): s | [., $idx[f]];
def JOIN($idx; s; f; g): s | [., $idx[f]] | g;
def todate: strftime("%Y-%m-%dT%H:%M:%SZ");
def todateiso8601: todate;
def fromdateiso8601: strptime("%Y-%m-%dT%H:%M:%SZ") | mktime;
def fromdate: fromdateiso8601;
`
    .trim()
    .split('\n')
    .map((def): [string, string] => {
      const [, name = '', params] = /^def (\w+)(?:\((.*?)\))?:/.exec(def) ?? [];
      return [`${name}/${params ? params.split(';').length : 0}`, def];
    })
);
const read = new Map<string, Env>();
/** One of DEFS as a function in scope of itself alone */
function defined(name: string): Env | undefined {
  const def = DEFS.get(name);
  let env = read.get(name);
  if (env || !def) return env;
  const f = new Parser(lex(`${def} .`).toks, [], () => undefined).all();
  if (f.k === 'def') read.set(name, (env = { name, fn: f.fn }));
  return env;
}

/** jq's functions this one leaves out, and what to do instead */
const LEFT_OUT = new Map([
  ...['localtime', 'strflocaltime'].map((name): [string, string] => [name, 'use gmtime and strftime, which are in UTC']),
  ...['frexp', 'modf', 'logb', 'significand', 'nearbyint', 'rint', 'copysign', 'drem', 'remainder', 'scalb', 'scalbln', 'gamma', 'lgamma', 'tgamma', 'hypot', 'fma'].map((name): [string, string] => [name, 'use floor, round, trunc, sqrt, pow, log2 and the operators']),
  ['input_line_number', 'number the lines with -n and foreach inputs as $line (0; . + 1; …)']
]);

/** What a filter gives for `x` */
function ev<T>(f: F, x: T, m: Mode<T>, env: Env | undefined): Iterable<T> {
  return f.k === 'id' ? [x] : f.k === 'lit' ? [m.made(f.v)] : new Results(steps(f, x, m, env));
}

/** Results still to come from another filter, which steps() gives in the place of its own */
class Rest<T> {
  readonly of: Iterable<T | Rest<T>>;
  constructor(of: Iterable<T | Rest<T>>) {
    this.of = of;
  }
}
const rest = <T>(f: F, x: T, m: Mode<T>, env: Env | undefined) => new Rest<T>(f.k === 'id' || f.k === 'lit' ? ev(f, x, m, env) : steps(f, x, m, env));

/** The results of steps(), each Rest's in its place: kept in a list, so that a function calls itself however often */
class Results<T> implements Iterable<T>, Iterator<T, undefined> {
  private open: Iterator<T | Rest<T>>[];
  constructor(of: Iterator<T | Rest<T>>) {
    this.open = [of];
  }
  [Symbol.iterator]() {
    return this;
  }
  next(): IteratorResult<T, undefined> {
    for (;;) {
      const it = this.open.at(-1);
      if (!it) return { done: true, value: undefined };
      const r = it.next();
      if (r.done) this.open.pop();
      else if (r.value instanceof Rest) this.open.push(r.value.of[Symbol.iterator]());
      else return { done: false, value: r.value };
    }
  }
}

/** The mode in which a filter runs on a value of a state */
const within = (own: Own | undefined): Mode<J> => (own ? { ...VALUES, own } : VALUES);
const once = <T>(it: Iterable<T>, own: Own | undefined) => own?.once(it) ?? it;
const shared = (it: Iterable<J>, own: Own | undefined) => own?.shared(it) ?? it;

/** The filters that use their input once for each result, or call own.once; for any other, a fold's state is no longer its own */
const ONCE = new Set<F['k']>(['pipe', 'try', 'label', 'def', 'if', 'as', 'call', 'bin', 'assign', 'reduce']);

/** What a step with a ? after it gives; nothing when it fails */
function tried<T>(step: () => T): T | undefined {
  try {
    return step();
  } catch (e) {
    if (e instanceof JqError && !(e instanceof NoPlace)) return undefined;
    throw e;
  }
}

function* steps<T>(f: Exclude<F, { k: 'id' | 'lit' }>, x: T, m: Mode<T>, env: Env | undefined): Generator<T | Rest<T>> {
  /** The input's value, for the filters whose results are not parts of it */
  const dot = m.value(x);
  const { own } = m;
  if (own && !ONCE.has(f.k)) own.lose();
  switch (f.k) {
    case 'index':
      for (const k of ev(f.key, dot, VALUES, env)) for (const t of ev(f.of, x, m, env)) {
        const y = f.opt ? tried(() => m.index(t, k)) : m.index(t, k);
        if (y !== undefined) yield y;
      }
      return;
    case 'iter':
      for (const t of ev(f.of, x, m, env)) yield* (f.opt ? tried(() => m.each(t)) : m.each(t)) ?? [];
      return;
    case 'try': {
      const it = ev(f.body, x, m, env)[Symbol.iterator]();
      for (;;) {
        let r: IteratorResult<T>;
        try {
          r = it.next();
        } catch (e) {
          if (!(e instanceof JqError)) throw e;
          if (f.catch) yield rest(f.catch, m.made(e.value), m, env);
          return;
        }
        if (r.done) return;
        yield r.value;
      }
    }
    case 'str': {
      // From the end, so that the first interpolation varies fastest, as in jq
      const go = function* (i: number, rest: string): Generator<string> {
        const p = f.parts[i];
        if (p === undefined) yield rest;
        else if (typeof p === 'string') yield* go(i - 1, p + rest);
        else for (const v of ev(p, dot, VALUES, env)) yield* go(i - 1, (f.fmt ? formatted(f.fmt, v) : toString(v)) + rest);
      };
      for (const s of go(f.parts.length - 1, '')) yield m.made(s);
      return;
    }
    case 'fmt':
      yield m.made(formatted(f.name, dot));
      return;
    case 'arr':
      yield m.made(f.e ? [...ev(f.e, dot, VALUES, env)] : []);
      return;
    case 'obj': {
      const go = function* (i: number, acc: JObj): Generator<JObj> {
        const entry = f.entries[i];
        if (!entry) {
          yield acc;
          return;
        }
        for (const k of ev(entry.key, dot, VALUES, env)) {
          if (typeof k !== 'string') return fail(`Object keys must be strings`);
          for (const v of ev(entry.value, dot, VALUES, env)) yield* go(i + 1, new Map(acc).set(k, v));
        }
      };
      for (const o of go(0, new Map())) yield m.made(o);
      return;
    }
    case 'neg':
      for (const v of ev(f.e, dot, VALUES, env)) yield m.made(isNum(v) ? -num(v) : fail(`${desc(v)} cannot be negated`));
      return;
    case 'pipe':
      for (const t of ev(f.a, x, m, env)) yield rest(f.b, t, m, env);
      return;
    case 'comma':
      yield rest(f.a, x, m, env);
      yield rest(f.b, x, m, env);
      return;
    case 'and':
    case 'or':
      for (const a of ev(f.a, dot, VALUES, env)) {
        if (truthy(a) === (f.k === 'or')) yield m.made(f.k === 'or');
        else for (const b of ev(f.b, dot, VALUES, env)) yield m.made(truthy(b));
      }
      return;
    case 'alt': {
      let any = false;
      for (const t of ev(f.a, x, m, env))
        if (truthy(m.value(t))) {
          any = true;
          yield t;
        }
      if (!any) yield rest(f.b, x, m, env);
      return;
    }
    case 'bin':
      for (const b of once(shared(ev(f.b, dot, VALUES, env), own), own)) for (const a of ev(f.a, dot, within(own), env)) yield m.made(arith(f.op, a, b, own));
      return;
    case 'assign':
      if (f.op === '|=') {
        const mine = own ?? new Own();
        yield m.made(change(dot, f.a, env, mine, (old) => ev(f.b, old, within(mine), env)));
      } else
        for (const v of once(shared(ev(f.b, dot, VALUES, env), own), own)) {
          const mine = own ?? new Own();
          yield m.made(change(dot, f.a, env, mine, (old) => [f.op === '=' ? v : f.op === '//=' ? (truthy(old) ? old : v) : arith(f.op.charAt(0), old, v, mine)]));
        }
      return;
    case 'if':
      for (const c of once(ev(f.c, dot, VALUES, env), own)) {
        if (truthy(c)) yield rest(f.yes, x, m, env);
        else if (f.no) yield rest(f.no, x, m, env);
        else yield x;
      }
      return;
    case 'reduce':
    case 'foreach': {
      // A reduce on a fold's state goes on with that; foreach also gives it out
      const mine = (f.k === 'reduce' && own) || new Own();
      const inner = { ...m, own: mine };
      const src = () => shared(ev(f.src, dot, VALUES, env), own);
      // Read before the first change when that may write in the input
      const items = own?.any ? [...src()] : undefined;
      for (let acc of ev(f.init, x, m, env)) {
        for (const v of items ?? src())
          for (const e of bound(f.to, v, env, env)) {
            let next = m.made(null);
            for (const t of ev(f.up, acc, inner, e)) {
              next = t;
              if (f.k === 'foreach')
                for (const r of ev(f.out, t, m, e)) {
                  mine.share(m.value(r));
                  yield r;
                }
            }
            acc = next;
          }
        if (f.k === 'reduce') yield acc;
      }
      return;
    }
    case 'as': {
      const scopes = function* () {
        for (const v of shared(ev(f.src, dot, VALUES, env), own)) yield* bound(f.to, v, env, env);
      };
      for (const e of once(scopes(), own)) yield rest(f.body, x, m, e);
      return;
    }
    case 'var':
      yield m.made(lookup(env, f.name).value ?? null);
      return;
    case 'label': {
      const label: Env = { name: f.name, up: env };
      try {
        for (const t of ev(f.body, x, m, label)) yield t;
      } catch (e) {
        if (!(e instanceof Break && e.label === label)) throw e;
      }
      return;
    }
    case 'break':
      throw new Break(lookup(env, f.name));
    case 'def':
      yield rest(f.body, x, m, { name: f.name, fn: f.fn, up: env });
      return;
    case 'call': {
      const def = f.env ?? lookup(env, f.name);
      if (def.fn) for (const e of once(given(def.fn, f.args, dot, env, def.from ?? def, own), own)) yield rest(def.fn.body, x, m, e);
      return;
    }
    case 'value':
      for (const v of f.fn(dot, ...f.args.map((a) => (y: J) => ev(a, y, VALUES, env)))) yield m.made(v);
      return;
    case 'filter':
      yield new Rest(f.fn(x, m, env, ...f.args));
  }
}

/** Thrown by `break $out` to the label it names */
class Break extends Error {
  readonly label: Env;
  constructor(label: Env) {
    super('break');
    this.label = label;
  }
}

/** The scopes a pattern makes of a value, one for each of what its keys give (run on that value, in `outer`) */
function* bound(to: Pattern, v: J, outer: Env | undefined, up: Env | undefined, i = 0): Generator<Env | undefined> {
  if (typeof to === 'string') yield { name: to, value: v, up };
  else {
    const part = to[i];
    if (!part) yield up;
    else for (const k of ev(part.key, v, VALUES, outer)) for (const e of bound(part.to, index(v, k), outer, up)) yield* bound(to, v, outer, e, i + 1);
  }
}

/** The scopes a function runs in: its arguments' filters, or for `$x` each value of its argument in turn */
function* given(fn: Fn, args: F[], dot: J, env: Env | undefined, up: Env, own: Own | undefined, i = 0): Generator<Env> {
  const [param, arg] = [fn.params[i], args[i]];
  if (param === undefined || !arg) {
    yield up;
    return;
  }
  const filter: Env = { name: asFunction(param), fn: { params: [], body: arg }, from: env, up };
  if (!param.startsWith('$')) yield* given(fn, args, dot, env, filter, own, i + 1);
  else for (const value of shared(ev(arg, dot, VALUES, env), own)) yield* given(fn, args, dot, env, { name: param, value, up: filter }, own, i + 1);
}

// ---- The command ----

const USAGE = 'jq [-acefjnrsRS] [--tab | --indent N] [--arg | --argjson | --rawfile | --slurpfile NAME VALUE]... [--stream] [--raw-output0] FILTER [FILE]... [--args | --jsonargs VALUE...]';

/** The long options that take nothing, by the letter they are kept under; '' for those that change nothing here */
const LONG = new Map([['ascii-output', 'a'], ['compact-output', 'c'], ['exit-status', 'e'], ['from-file', 'f'], ['join-output', 'j'], ['null-input', 'n'], ['raw-output', 'r'], ['raw-output0', '0'], ['raw-input', 'R'], ['slurp', 's'], ['sort-keys', 'S'], ['stream', 'stream'], ['tab', 'tab'], ['monochrome-output', ''], ['unbuffered', '']]);
const NO_OPTION = new Map([
  ['--seq', 'not supported in this shell: --seq'],
  ['--stream-errors', 'not supported in this shell: --stream-errors (use --stream)'],
  ...['-C', '--color-output'].map((o): [string, string] => [o, `not supported in this shell: ${o} (leave it out)`]),
  ['-L', 'not supported in this shell: -L (modules; write the functions in the filter with def)'],
  ...['-i', '--in-place'].map((o): [string, string] => [o, `Unknown option ${o} (jq changes no file: write to another, then mv it over the first)`])
]);

/** An input, or what stopped its reading */
type Input = { from: string } & ({ v: J } | { error: string });

/** Thrown by halt and halt_error */
class Halt extends Error {
  readonly code: number;
  constructor(code: number) {
    super('halt');
    this.code = code;
  }
}

const jq: Command = {
  name: 'jq',
  summary: 'filter and reshape JSON, or change it with =, |= and del (-r raw strings, -c compact, -s slurp, -n no input, --arg)',
  usage: USAGE,
  async run(ctx) {
    const refuse = async (message: string) => {
      await ctx.stderr.write(`jq: ${message}\n`);
      return 2;
    };
    const flags = new Set<string>();
    const named: JObj = new Map();
    const positional: J[] = [];
    let filterText: string | undefined;
    const files: string[] = [];
    let indent = '  ';
    let words: '--files' | '--args' | '--jsonargs' = '--files';
    let options = true;
    // Options take their parameters from the words after them
    const argv = ctx.argv.values();
    argv.next();
    for (const a of argv) {
      // A filter may start with a minus: -1, -.a
      if (!options || !/^-[-A-Za-z]/.test(a)) {
        if (filterText === undefined) filterText = a;
        else if (words === '--files') files.push(a);
        else if (words === '--args') positional.push(a);
        else {
          const { values, error } = parseAll(a);
          if (error || values.length !== 1) return refuse('invalid JSON text passed to --jsonargs');
          positional.push(...values);
        }
      } else if (a === '--') options = false;
      else if (a === '--args' || a === '--jsonargs') words = a;
      else if (['--arg', '--argjson', '--rawfile', '--slurpfile'].includes(a)) {
        const name = argv.next().value;
        const value = argv.next().value;
        if (name === undefined || value === undefined) return usageError(ctx, `${a} takes two parameters (e.g. ${a} varname ${a.endsWith('file') ? 'filename' : 'value'})`, 2);
        let v: J = value;
        if (a.endsWith('file')) {
          try {
            v = text(await readInput(ctx, value));
          } catch (e) {
            return refuse(`Bad JSON in ${a} ${name} ${value}: Could not open ${value}: ${strerror(e)}`);
          }
        }
        if (a === '--argjson' || a === '--slurpfile') {
          const { values, error } = parseAll(v);
          if (a === '--slurpfile') v = values;
          else if (values[0] === undefined || values.length > 1) return refuse('invalid JSON text passed to --argjson');
          else v = values[0];
          if (error) return refuse(a === '--argjson' ? 'invalid JSON text passed to --argjson' : `Bad JSON in ${a} ${name} ${value}: ${error}`);
        }
        // The first of a name given twice, as jq
        if (!named.has(name)) named.set(name, v);
      } else if (a === '--indent') {
        const n = Number(argv.next().value);
        if (!(n >= 0 && n <= 7)) return usageError(ctx, '--indent takes a number between 0 and 7', 2);
        indent = ' '.repeat(n);
      } else {
        // -nr is -n -r
        for (const o of a.startsWith('--') ? [a] : Array.from(a.slice(1), (c) => `-${c}`)) {
          const flag = o.startsWith('--') ? LONG.get(o.slice(2)) : o === '-M' ? '' : 'acefjnrsRS'.includes(o.charAt(1)) ? o.charAt(1) : undefined;
          if (flag === undefined) return refuse(NO_OPTION.get(o) ?? `Unknown option ${a}\nUse jq --help for help with command-line options,\nor see the jq manpage, or online docs  at https://jqlang.github.io/jq`);
          if (flag === 'c') indent = '';
          else if (flag === 'tab') indent = '\t';
          else flags.add(flag);
        }
      }
    }
    if (flags.has('f')) {
      try {
        filterText = text(await readInput(ctx, filterText ?? '-'));
      } catch (e) {
        return refuse(`Could not open ${filterText}: ${strerror(e)}`);
      }
    }

    // The inputs in turn, taken by the filter's runs and by input
    const queue: Input[] = [];
    let taken = 0;
    let current: Input | undefined;
    const next = (): J | undefined => {
      const i = queue[taken++];
      if (!i) return undefined;
      current = i;
      return 'v' in i ? i.v : fail(i.error);
    };
    /** What goes to stderr with the next output */
    let err = '';
    const halt = (code: J, v: J): never => {
      const status = num(code, `${desc(v)} halt_error/1: number required`);
      err += v === null ? '' : typeof v === 'string' ? v : `${dump(v, '')}\n`;
      throw new Halt(status);
    };
    let takes = !flags.has('n');
    const exported: JObj = new Map(ctx.env);
    const host: Record<string, Builtin> = {
      'env/0': () => [exported],
      // The words jq 1.7 ends with, which filters look for
      'input/0': () => [next() ?? fail('break')],
      'inputs/0': function* () {
        for (let v = next(); v !== undefined; v = next()) yield v;
      },
      'input_filename/0': () => [!current || current.from === '<stdin>' ? null : current.from],
      'debug/0': (x) => {
        err += `["DEBUG:",${dump(x, '')}]\n`;
        return [x];
      },
      'debug/1': (x, f) => {
        for (const v of f(x)) err += `["DEBUG:",${dump(v, '')}]\n`;
        return [x];
      },
      'stderr/0': (x) => {
        err += toString(x);
        return [x];
      },
      'halt/0': () => {
        throw new Halt(0);
      },
      'halt_error/0': (x) => halt(5, x),
      'halt_error/1': (x, code) => [...code(x)].map((c) => halt(c, x))
    };
    let env: Env = { name: '$ENV', value: exported };
    env = { name: '$ARGS', value: new Map<string, J>([['positional', positional], ['named', named]]), up: env };
    for (const [name, value] of named) env = { name: `$${name}`, value, up: env };
    let filter: F;
    try {
      // No filter is `.`, as jq takes it when its input is not a terminal
      filter = new Parser(lex(filterText ?? '.').toks, ['$ENV', '$ARGS', ...[...named.keys()].map((n) => `$${n}`)], (name) => {
        takes ||= name === 'input/0' || name === 'inputs/0';
        return Object.hasOwn(host, name) ? host[name] : undefined;
      }).all();
    } catch (e) {
      if (!(e instanceof CompileError)) throw e;
      await ctx.stderr.write(`jq: error: ${e.message}\njq: 1 compile error\n`);
      return 3;
    }

    // JSON texts (or lines with -R) from the files, up to one that does not read
    let whole = '';
    for (const f of takes ? (files.length ? files : ['-']) : []) {
      const from = f === '-' ? '<stdin>' : f;
      let src: string;
      try {
        // As jq, not the byte order mark
        src = text(await readInput(ctx, f)).replace(/^\ufeff/, '');
      } catch (e) {
        err += `jq: error: Could not open file ${f}: ${strerror(e)}\n`;
        continue;
      }
      if (flags.has('R')) {
        if (flags.has('s')) whole += src;
        else for (const l of src.split('\n').slice(0, src.endsWith('\n') ? -1 : undefined)) queue.push({ v: l, from });
        continue;
      }
      const { values, error } = parseAll(src);
      for (const v of flags.has('stream') ? values.flatMap((x) => [...ev({ k: 'call', name: 'tostream/0', args: [], env: defined('tostream/0') }, x, VALUES, undefined)]) : values) queue.push({ v, from });
      if (error) {
        queue.push({ error, from });
        break;
      }
    }
    if (takes && flags.has('s')) {
      const from = current?.from ?? '<stdin>';
      const broken = queue.find((i) => 'error' in i);
      queue.splice(0, queue.length, broken ?? { v: flags.has('R') ? whole : queue.flatMap((i) => ('v' in i ? [i.v] : [])), from });
    }

    const missing = !!err;
    let code = 0;
    let last: J | undefined;
    let out = '';
    const flush = async () => {
      await ctx.stdout.write(out);
      await ctx.stderr.write(err);
      out = err = '';
    };
    const raw = flags.has('r') || flags.has('j') || flags.has('0');
    const end = flags.has('0') ? '\0' : flags.has('j') ? '' : '\n';
    const runs = function* () {
      if (flags.has('n')) yield null;
      else
        while (taken < queue.length) {
          const i = queue[taken];
          if (i && 'error' in i) return;
          const v = next();
          if (v !== undefined) yield v;
        }
    };
    for (const x of runs()) {
      // The status is the last input's, as jq's: 5 when its filter failed
      code = 0;
      try {
        for (const v of ev(filter, x, VALUES, env)) {
          last = v;
          const json = raw && typeof v === 'string' && !flags.has('a') ? v : dump(v, indent, flags.has('S'));
          out += (flags.has('a') ? json.replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) : json) + end;
          if (out.length > 1 << 16) await flush();
        }
      } catch (e) {
        if (e instanceof Halt) {
          await flush();
          return e.code;
        }
        if (e instanceof RangeError) err += 'jq: error: the filter recursed too deeply\n';
        else if (e instanceof JqError) err += `jq: error (at ${current?.from ?? '<unknown>'})${typeof e.value === 'string' ? `: ${e.value}` : ` (not a string): ${dump(e.value, '')}`}\n`;
        else throw e;
        code = 5;
        await flush();
        if (e instanceof RangeError) return code;
      }
    }
    const stopped = queue[taken];
    if (stopped && 'error' in stopped && !flags.has('n')) {
      err += `jq: parse error: ${stopped.error}\n`;
      code = 5;
    }
    await flush();
    if (missing) return 2;
    if (code || !flags.has('e')) return code;
    return last === undefined ? 4 : truthy(last) ? 0 : 1;
  }
};

export const JQ_COMMANDS: Command[] = [jq];
