// jq: reading and reshaping JSON with the filters models use, as jq 1.7 does them: paths, pipes and commas, select,
// map, sorting and grouping, object and array construction, string interpolation, //, if, reduce, `as $x`, @csv and
// @tsv. Not here: def, assignment (=, |=, +=), paths (path, del, getpath, paths), foreach, label, input and inputs,
// dates and modules. Numbers print as computed (jq keeps an unchanged input number's own spelling, as 1.50).
import { strerror } from '../args';
import { text, usageError } from '../io';
import type { Command } from '../types';
import { readInput } from './text';

type J = null | boolean | number | string | J[] | JObj;
type JObj = Map<string, J>;

/** An error a filter raised (error(), a type error): its value */
class JqError extends Error {
  readonly value: J;
  constructor(value: J) {
    super(typeof value === 'string' ? value : dump(value, ''));
    this.value = value;
  }
}
/** A filter that does not compile (exit 3) */
class CompileError extends Error {}
const unsupported = (what: string) => new CompileError(`not supported in this shell: ${what}`);

const isObj = (v: J): v is JObj => v instanceof Map;
const typeOf = (v: J) => (v === null ? 'null' : typeof v === 'boolean' ? 'boolean' : typeof v === 'number' ? 'number' : typeof v === 'string' ? 'string' : Array.isArray(v) ? 'array' : 'object');
const truthy = (v: J) => v !== null && v !== false;
/** A value as jq names it in an error: its type and its start */
const desc = (v: J) => {
  const s = dump(v, '');
  return `${typeOf(v)} (${s.length > 11 ? `${s.slice(0, 10)}...` : s})`;
};
const fail = (m: string): never => {
  throw new JqError(m);
};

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

const quote = (s: string) => JSON.stringify(s).replace(/\u007f/g, '\\u007f');

/** JSON text: compact for no indent, else one item a line */
function dump(v: J, indent: string, sortKeys = false, level = ''): string {
  if (v === null || typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return numText(v);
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
    if (n !== null) return Number(n);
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

// ---- Order and arithmetic ----

const codeCmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const rank = (v: J) => (v === null ? 0 : v === false ? 1 : v === true ? 2 : typeof v === 'number' ? 3 : typeof v === 'string' ? 4 : Array.isArray(v) ? 5 : 6);

/** jq's order: null < false < true < numbers < strings < arrays < objects */
function compare(a: J, b: J): number {
  const d = rank(a) - rank(b);
  if (d) return d;
  // Of one rank, so of one type
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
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

function plus(a: J, b: J): J {
  if (a === null) return b;
  if (b === null) return a;
  if (typeof a === 'number' && typeof b === 'number') return a + b;
  if (typeof a === 'string' && typeof b === 'string') return a + b;
  if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
  if (isObj(a) && isObj(b)) return new Map([...a, ...b]);
  return fail(`${desc(a)} and ${desc(b)} cannot be added`);
}

function deepMerge(a: JObj, b: JObj): JObj {
  const out = new Map(a);
  for (const [k, v] of b) {
    const old = out.get(k);
    out.set(k, old !== undefined && isObj(old) && isObj(v) ? deepMerge(old, v) : v);
  }
  return out;
}

const repeat = (s: string, n: number): J => (n > 0 ? s.repeat(Math.max(1, Math.trunc(n))) : null);

function arith(op: string, a: J, b: J): J {
  switch (op) {
    case '+':
      return plus(a, b);
    case '-':
      if (typeof a === 'number' && typeof b === 'number') return a - b;
      if (Array.isArray(a) && Array.isArray(b)) return a.filter((x) => !b.some((y) => !compare(x, y)));
      return fail(`${desc(a)} and ${desc(b)} cannot be subtracted`);
    case '*':
      if (typeof a === 'number' && typeof b === 'number') return a * b;
      if (typeof a === 'string' && typeof b === 'number') return repeat(a, b);
      if (typeof a === 'number' && typeof b === 'string') return repeat(b, a);
      if (isObj(a) && isObj(b)) return deepMerge(a, b);
      return fail(`${desc(a)} and ${desc(b)} cannot be multiplied`);
    case '/':
      if (typeof a === 'number' && typeof b === 'number') return b ? a / b : fail(`${desc(a)} and ${desc(b)} cannot be divided because the divisor is zero`);
      if (typeof a === 'string' && typeof b === 'string') return splitStr(a, b);
      return fail(`${desc(a)} and ${desc(b)} cannot be divided`);
    case '%': {
      if (typeof a !== 'number' || typeof b !== 'number') return fail(`${desc(a)} and ${desc(b)} cannot be divided`);
      const [x, y] = [Math.trunc(a), Math.trunc(b)];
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

function index(v: J, k: J): J {
  if (typeof k === 'string') {
    if (v === null) return null;
    if (isObj(v)) return v.get(k) ?? null;
    return fail(`Cannot index ${typeOf(v)} with string "${k}"`);
  }
  if (typeof k === 'number') {
    if (v === null) return null;
    if (Array.isArray(v)) {
      const i = Math.floor(k);
      return v[i < 0 ? v.length + i : i] ?? null;
    }
    return fail(`Cannot index ${typeOf(v)} with number`);
  }
  if (k === null && isObj(v)) return fail('Cannot index object with null');
  return fail(`Cannot index ${typeOf(v)} with ${typeOf(k)}`);
}

function slice(v: J, from: J, to: J): J {
  if (v === null) return null;
  if ((from !== null && typeof from !== 'number') || (to !== null && typeof to !== 'number')) return fail('Start and end indices of an array slice must be numbers');
  if (typeof v !== 'string' && !Array.isArray(v)) return fail(`Cannot index ${typeOf(v)} with object`);
  const items = typeof v === 'string' ? [...v] : v;
  const at = (n: number | null, d: number) => {
    if (n === null) return d;
    const i = n < 0 ? items.length + n : n;
    return Math.min(items.length, Math.max(0, i));
  };
  const part = items.slice(Math.floor(at(from, 0)), Math.ceil(at(to, items.length)));
  return typeof v === 'string' ? part.join('') : part;
}

function each(v: J): J[] {
  if (Array.isArray(v)) return v;
  if (isObj(v)) return [...v.values()];
  return fail(`Cannot iterate over ${v === null ? 'null' : desc(v)}`);
}

function length(v: J): J {
  if (v === null) return 0;
  if (typeof v === 'boolean') return fail(`${desc(v)} has no length`);
  if (typeof v === 'number') return Math.abs(v);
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
  if (Array.isArray(v) && typeof k === 'number') return k >= 0 && k < v.length;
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
          if (typeof x === 'boolean') return String(x);
          if (typeof x === 'number') return numText(x);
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
const FORMATS = new Set(['text', 'json', 'csv', 'tsv', 'html', 'uri', 'sh', 'base64', 'base64d']);

function regex(re: J, flags: J): { re: RegExp; global: boolean } {
  if (typeof re !== 'string') return fail(`${desc(re)} cannot be matched, as it is not a string`);
  const f = typeof flags === 'string' ? flags : '';
  const js = `g${f.includes('i') ? 'i' : ''}${f.includes('s') ? 's' : ''}`;
  // With u where it compiles (code points, \p{…}); without where u is stricter than Oniguruma ([\w-])
  for (const u of ['u', ''])
    try {
      return { re: new RegExp(re, js + u), global: f.includes('g') };
    } catch (e) {
      if (!u) return fail(`${re} (at offset 0) is not a valid regex: ${e instanceof Error ? e.message : String(e)}`);
    }
  return fail(`${re} is not a valid regex`);
}

// ---- Lexer ----

type Tok =
  | { t: 'num'; v: number }
  | { t: 'str'; parts: (string | Tok[])[] }
  | { t: 'field' | 'var' | 'fmt' | 'ident' | 'op'; v: string }
  | { t: 'eof' };

const OPS = ['?//', '|=', '+=', '-=', '*=', '/=', '%=', '//=', '==', '!=', '<=', '>=', '//', '..', '|', ',', '+', '-', '*', '/', '%', '=', '<', '>', '(', ')', '[', ']', '{', '}', ':', ';', '?', '.'];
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
      toks.push({ t: 'num', v: Number(m[0]) });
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
  | { k: 'id' | 'recurse' }
  | { k: 'index'; of: F; key: F }
  | { k: 'slice'; of: F; from?: F; to?: F }
  | { k: 'iter'; of: F }
  | { k: 'try'; body: F; catch?: F }
  | { k: 'lit'; v: J }
  | { k: 'str'; parts: (string | F)[]; fmt?: string }
  | { k: 'fmt'; name: string }
  | { k: 'arr'; e?: F }
  | { k: 'obj'; entries: { key: F; value: F }[] }
  | { k: 'neg'; e: F }
  | { k: 'pipe' | 'comma' | 'and' | 'or' | 'alt'; a: F; b: F }
  | { k: 'bin'; op: string; a: F; b: F }
  | { k: 'if'; c: F; yes: F; no?: F }
  | { k: 'reduce'; src: F; v: string; init: F; up: F }
  | { k: 'as'; src: F; v: string; body: F }
  | { k: 'var'; name: string }
  | { k: 'call'; fn: Builtin; args: F[] };

const ID: F = { k: 'id' };
const EOF: Tok = { t: 'eof' };
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'end', 'as', 'reduce', 'foreach', 'try', 'catch', 'label', 'def', 'import', 'include', 'and', 'or', '__loc__']);

class Parser {
  private i = 0;
  private toks: Tok[];
  /** The variables in scope */
  private vars: string[];
  constructor(toks: Tok[], vars: string[]) {
    this.toks = toks;
    this.vars = vars;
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
    if (this.is('def', 'ident')) throw unsupported('def (defining functions)');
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
    if (this.is('?//')) throw unsupported('?// (destructuring alternatives)');
    return this.eat('//') ? { k: 'alt', a, b: this.alt() } : a;
  }

  private assign(): F {
    const a = this.or();
    if (this.p.t === 'op' && ['=', '|=', '+=', '-=', '*=', '/=', '%=', '//='].includes(this.p.v)) throw unsupported(`assignment (${this.p.v}); build the changed value instead, e.g. with + or {…}`);
    return a;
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
    let t = this.term();
    for (;;) {
      const p = this.p;
      if (p.t === 'field') {
        this.i++;
        t = { k: 'index', of: t, key: { k: 'lit', v: p.v } };
      } else if (p.t === 'op' && p.v === '.' && this.at(1).t === 'str') {
        this.i++;
        t = { k: 'index', of: t, key: this.term() };
      } else if (this.is('[') || (this.is('.') && this.is('[', 'op', 1))) {
        if (this.is('.')) this.i++;
        t = this.bracket(t);
      } else if (this.eat('?')) t = { k: 'try', body: t };
      else if (!noAs && this.is('as', 'ident')) {
        this.i++;
        const v = this.varName();
        this.expect('|');
        this.vars.push(v);
        const body = this.pipe();
        this.vars.pop();
        return { k: 'as', src: t, v, body };
      } else return t;
    }
  }

  private varName(): string {
    const p = this.p;
    if (this.is('[') || this.is('{')) throw unsupported('destructuring (as [$a, $b] or as {$a})');
    if (p.t !== 'var') this.error();
    this.i++;
    return p.v;
  }

  /** [ ] after a term: .[], .[i], .[a:b] */
  private bracket(of: F): F {
    this.expect('[');
    if (this.eat(']')) return { k: 'iter', of };
    if (this.eat(':')) {
      const to = this.pipe();
      this.expect(']');
      return { k: 'slice', of, to };
    }
    const key = this.pipe();
    if (this.eat(':')) {
      const to = this.is(']') ? undefined : this.pipe();
      this.expect(']');
      return { k: 'slice', of, from: key, to };
    }
    this.expect(']');
    return { k: 'index', of, key };
  }

  private str(t: Extract<Tok, { t: 'str' }>, fmt?: string): F {
    const parts = t.parts.map((p) => (typeof p === 'string' ? p : new Parser(p, this.vars).all()));
    return parts.every((p) => typeof p === 'string') && !fmt ? { k: 'lit', v: parts.join('') } : { k: 'str', parts, fmt };
  }

  private term(): F {
    const p = this.p;
    this.i++;
    switch (p.t) {
      case 'num':
        return { k: 'lit', v: p.v };
      case 'str':
        return this.str(p);
      case 'field':
        return { k: 'index', of: ID, key: { k: 'lit', v: p.v } };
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
        if (p.v !== 'ENV' && !this.vars.includes(p.v)) throw new CompileError(`$${p.v} is not defined`);
        return { k: 'var', name: p.v };
      case 'op':
        switch (p.v) {
          case '.':
            if (this.p.t === 'str') return { k: 'index', of: ID, key: this.term() };
            return ID;
          case '..':
            return { k: 'recurse' };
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
            return { k: 'lit', v: p.v === 'true' };
          case 'null':
            return { k: 'lit', v: null };
          case 'if':
            return this.ifRest();
          case 'try': {
            const body = this.postfix(true);
            return { k: 'try', body, catch: this.eat('catch', 'ident') ? this.postfix(true) : undefined };
          }
          case 'reduce': {
            const src = this.postfix(true);
            this.expect('as', 'ident');
            const v = this.varName();
            this.vars.push(v);
            this.expect('(');
            const init = this.pipe();
            this.expect(';');
            const up = this.pipe();
            this.expect(')');
            this.vars.pop();
            return { k: 'reduce', src, v, init, up };
          }
          case 'foreach':
          case 'label':
          case 'import':
          case 'include':
            throw unsupported(p.v);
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
    const key = `${name}/${args.length}`;
    if (key === 'env/0') return { k: 'var', name: 'ENV' };
    const fn = BUILTINS[key];
    if (!fn) throw LEFT_OUT.has(name) ? unsupported(name) : new CompileError(`${key} is not defined`);
    return { k: 'call', fn, args };
  }

  private object(): F {
    const entries: { key: F; value: F }[] = [];
    if (this.eat('}')) return { k: 'obj', entries };
    do {
      const p = this.p;
      let key: F;
      let short: F | undefined;
      this.i++;
      if (p.t === 'ident' || p.t === 'field') {
        key = { k: 'lit', v: p.v };
        short = { k: 'index', of: ID, key };
      } else if (p.t === 'var') {
        this.i--;
        short = this.term();
        key = { k: 'lit', v: p.v };
      } else if (p.t === 'str') {
        key = this.str(p);
        short = { k: 'index', of: ID, key };
      } else if (p.t === 'fmt' && this.p.t === 'str') {
        const s = this.p;
        this.i++;
        key = this.str(s, p.v);
      } else if (p.t === 'op' && p.v === '(') {
        key = this.pipe();
        this.expect(')');
      } else {
        this.i--;
        this.error();
      }
      if (this.eat(':')) entries.push({ key, value: this.pipe(true) });
      else if (short) entries.push({ key, value: short });
      else this.error();
    } while (this.eat(','));
    this.expect('}');
    return { k: 'obj', entries };
  }
}

// ---- Evaluation ----

/** The variables bound where a filter runs */
interface Env {
  name: string;
  value: J;
  up?: Env;
}

/** A builtin's argument: the filter, run on an input where the builtin was called */
type Arg = (x: J) => Iterable<J>;
/** A builtin: its input and its arguments' filters */
type Builtin = (x: J, ...a: Arg[]) => Iterable<J>;

const first = (it: Iterable<J>): J | undefined => {
  for (const v of it) return v;
  return undefined;
};
const typed = (t: string) => function* (x: J) {
  if (t === 'iterables' ? Array.isArray(x) || isObj(x) : t === 'scalars' ? !(Array.isArray(x) || isObj(x)) : t === 'values' ? x !== null : `${typeOf(x)}s` === t) yield x;
};
/** The items of an array sorted by f's outputs */
function sortedBy(x: J, f: Arg): { key: J[]; v: J }[] {
  if (!Array.isArray(x)) return fail(`${desc(x)} cannot be sorted, as it is not an array`);
  return x.map((v) => ({ key: [...f(v)], v })).sort((a, b) => compare(a.key, b.key));
}
function* sub(x: J, re: Arg, rep: Arg, flags: Arg | undefined, all: boolean): Generator<J> {
  if (typeof x !== 'string') return fail(`${desc(x)} cannot be matched, as it is not a string`);
  for (const f of flags ? flags(x) : [null])
    for (const r of re(x)) {
      const { re: g, global } = regex(r, f);
      let out = '';
      let pos = 0;
      for (const m of x.matchAll(g)) {
        const caps: JObj = new Map(Object.entries(m.groups ?? {}).map(([k, v]) => [k, v ?? null]));
        const s = first(rep(caps));
        if (typeof s !== 'string') return fail(`${desc(s ?? null)} cannot be added to a string`);
        out += x.slice(pos, m.index) + s;
        pos = m.index + m[0].length;
        if (!all && !global) break;
      }
      yield out + x.slice(pos);
    }
}
const math = (fn: (n: number) => number) =>
  function* (x: J) {
    if (typeof x !== 'number') return fail(`${desc(x)} number required`);
    yield fn(x);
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

const toEntries = (x: J): JObj[] => (isObj(x) ? [...x].map(([k, v]) => new Map<string, J>([['key', k], ['value', v]])) : fail(`${desc(x)} has no keys`));

/** A number a builtin takes */
const num = (v: J, what?: string): number => (typeof v === 'number' ? v : fail(what ?? `${desc(v)} number required`));
const BOUNDS = 'Range bounds must be numeric';

// The builtins that others are made of
function* recurse(x: J): Generator<J> {
  yield x;
  if (Array.isArray(x) || isObj(x)) for (const v of each(x)) yield* recurse(v);
}
function fromEntries(x: J): J[] {
  const o: JObj = new Map();
  for (const e of each(x)) {
    if (!isObj(e)) return fail(`Cannot index ${typeOf(e)} with "key"`);
    const k = ['key', 'k', 'name', 'Name', 'K', 'Key'].map((n) => e.get(n) ?? null).find(truthy) ?? null;
    const v = ['value', 'v', 'Value'].map((n) => e.get(n)).find((y) => y !== undefined) ?? null;
    o.set(typeof k === 'string' ? k : typeof k === 'number' || typeof k === 'boolean' ? dump(k, '') : fail(`Cannot use ${desc(k)} as object key`), v);
  }
  return [o];
}
function* test(x: J, re: Arg, flags: Arg): Generator<J> {
  for (const f of flags(x))
    for (const r of re(x)) {
      if (typeof x !== 'string') return fail(`${desc(x)} cannot be matched, as it is not a string`);
      yield regex(r, f).re.test(x);
    }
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

const BUILTINS: Record<string, Builtin> = {
  'empty/0': () => [],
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
  'select/1': function* (x, f) {
    for (const c of f(x)) if (truthy(c)) yield x;
  },
  'recurse/0': recurse,
  'recurse/1': function* r(x, f): Generator<J> {
    yield x;
    for (const v of f(x)) yield* r(v, f);
  },
  'walk/1': function* w(x, f): Generator<J> {
    const inner = Array.isArray(x) ? x.flatMap((v) => [...w(v, f)]) : isObj(x) ? entriesMap(x, (v) => first(w(v, f))) : x;
    yield* f(inner);
  },
  'to_entries/0': (x) => [toEntries(x)],
  'from_entries/0': fromEntries,
  'with_entries/1': (x, f) => fromEntries(toEntries(x).flatMap((e) => [...f(e)])),
  'add/0': (x) => [each(x).reduce<J>((a, b) => plus(a, b), null)],
  'any/0': (x) => [each(x).some(truthy)],
  'all/0': (x) => [each(x).every(truthy)],
  'any/1': (x, f) => [each(x).some((v) => [...f(v)].some(truthy))],
  'all/1': (x, f) => [each(x).every((v) => [...f(v)].every(truthy))],
  'any/2': (x, g, f) => [[...g(x)].some((v) => [...f(v)].some(truthy))],
  'all/2': (x, g, f) => [[...g(x)].every((v) => [...f(v)].every(truthy))],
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
  'floor/0': math(Math.floor),
  'ceil/0': math(Math.ceil),
  'round/0': math((n) => Math.sign(n) * Math.round(Math.abs(n))),
  'sqrt/0': math(Math.sqrt),
  'fabs/0': math(Math.abs),
  'log/0': math(Math.log),
  'log10/0': math(Math.log10),
  'log2/0': math(Math.log2),
  'exp/0': math(Math.exp),
  'exp10/0': math((n) => 10 ** n),
  'pow/2': function* (x, a, b) {
    for (const e of b(x)) for (const n of a(x)) yield num(n) ** num(e);
  },
  'tostring/0': (x) => [toString(x)],
  'tonumber/0': (x) => {
    if (typeof x === 'number') return [x];
    if (typeof x === 'string' && /^\s*-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*$/.test(x)) return [Number(x)];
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
  'split/1': str1(splitStr, 'split'),
  'split/2': function* (x, re, flags) {
    for (const f of flags(x))
      for (const r of re(x)) {
        if (typeof x !== 'string') return fail(`${desc(x)} cannot be matched, as it is not a string`);
        yield x.split(regex(r, f).re);
      }
  },
  'join/1': function* (x, sep) {
    for (const s of sep(x)) {
      if (typeof s !== 'string') return fail(`${desc(s)} and ${desc('')} cannot be added`);
      yield each(x)
        .map((v) => (v === null ? '' : typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? dump(v, '') : fail(`Cannot join with ${typeOf(v)}`)))
        .join(s);
    }
  },
  'test/1': (x, re) => test(x, re, () => [null]),
  'test/2': test,
  'capture/1': function* (x, re) {
    for (const r of re(x)) {
      if (typeof x !== 'string') return fail(`${desc(x)} cannot be matched, as it is not a string`);
      const m = regex(r, null).re.exec(x);
      if (m) yield new Map(Object.entries(m.groups ?? {}).map(([k, v]) => [k, v ?? null]));
    }
  },
  'sub/2': (x, re, rep) => sub(x, re, rep, undefined, false),
  'sub/3': (x, re, rep, flags) => sub(x, re, rep, flags, false),
  'gsub/2': (x, re, rep) => sub(x, re, rep, undefined, true),
  'gsub/3': (x, re, rep, flags) => sub(x, re, rep, flags, true),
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
  'first/0': (x) => [index(x, 0)],
  'last/0': (x) => [index(x, -1)],
  'nth/1': function* (x, n) {
    for (const i of n(x)) yield index(x, i);
  },
  'first/1': (x, f) => {
    const v = first(f(x));
    return v === undefined ? [] : [v];
  },
  'last/1': (x, f) => {
    let last: J | undefined;
    for (const v of f(x)) last = v;
    return last === undefined ? [] : [last];
  },
  'nth/2': function* (x, n, f) {
    for (const i of n(x)) {
      if (num(i) < 0) return fail("Out of bounds negative array index");
      let c = 0;
      for (const v of f(x))
        if (c++ === i) {
          yield v;
          break;
        }
    }
  },
  'limit/2': function* (x, n, f) {
    for (const max of n(x)) {
      const m = num(max);
      if (m <= 0) continue;
      let c = 0;
      for (const v of f(x)) {
        yield v;
        if (++c >= m) break;
      }
    }
  },
  'isempty/1': (x, f) => [first(f(x)) === undefined],
  'flatten/0': (x) => [flatten(x, 1e9)],
  'flatten/1': function* (x, d) {
    for (const n of d(x)) yield flatten(x, num(n));
  },
  'error/0': (x) => {
    throw new JqError(x);
  },
  'error/1': (x, m) => {
    for (const v of m(x)) throw new JqError(v);
    return [];
  },
  'getpath/1': function* (x, p) {
    for (const path of p(x)) {
      if (!Array.isArray(path)) return fail('Path must be specified as an array');
      let v: J = x;
      for (const k of path) v = v === null ? null : index(v, k);
      yield v;
    }
  },
  ...Object.fromEntries(['values', 'nulls', 'booleans', 'numbers', 'strings', 'arrays', 'objects', 'iterables', 'scalars'].map((t) => [`${t}/0`, typed(t)]))
};
/** jq builtins this one leaves out */
const LEFT_OUT = new Set(['path', 'paths', 'leaf_paths', 'pick', 'setpath', 'delpaths', 'del', 'tostream', 'fromstream', 'truncate_stream', 'input', 'inputs', 'debug', 'stderr', 'input_filename', 'input_line_number', 'splits', 'scan', 'match', 'ascii', 'implode', 'explode', 'indices', 'index', 'rindex', 'combinations', 'halt', 'halt_error', 'until', 'while', 'repeat', 'todate', 'fromdate', 'now', 'strftime', 'strptime', 'mktime', 'gmtime', 'localtime', 'date', 'dateadd', 'datesub', 'IN', 'INDEX', 'significand', 'gamma', 'frexp', 'ldexp', 'infinite', 'nan', 'isinfinite', 'isnan', 'isnormal', 'isvalid', 'builtins', 'get_search_list', 'have_literal_numbers', 'have_decnum']);


function lookup(env: Env | undefined, name: string): J {
  for (let e = env; e; e = e.up) if (e.name === name) return e.value;
  return null;
}

function* ev(f: F, x: J, env: Env | undefined): Generator<J> {
  switch (f.k) {
    case 'id':
      yield x;
      return;
    case 'recurse':
      yield* recurse(x);
      return;
    case 'index':
      for (const k of ev(f.key, x, env)) for (const v of ev(f.of, x, env)) yield index(v, k);
      return;
    case 'slice':
      for (const to of f.to ? ev(f.to, x, env) : [null]) for (const from of f.from ? ev(f.from, x, env) : [null]) for (const v of ev(f.of, x, env)) yield slice(v, from, to);
      return;
    case 'iter':
      for (const v of ev(f.of, x, env)) yield* each(v);
      return;
    case 'try': {
      const it = ev(f.body, x, env);
      for (;;) {
        let r: IteratorResult<J>;
        try {
          r = it.next();
        } catch (e) {
          if (!(e instanceof JqError)) throw e;
          if (f.catch) yield* ev(f.catch, e.value, env);
          return;
        }
        if (r.done) return;
        yield r.value;
      }
    }
    case 'lit':
      yield f.v;
      return;
    case 'str': {
      // From the end, so that the first interpolation varies fastest, as in jq
      const go = function* (i: number, rest: string): Generator<J> {
        const p = f.parts[i];
        if (p === undefined) {
          yield rest;
          return;
        }
        if (typeof p === 'string') {
          yield* go(i - 1, p + rest);
          return;
        }
        for (const v of ev(p, x, env)) yield* go(i - 1, (f.fmt ? formatted(f.fmt, v) : toString(v)) + rest);
      };
      yield* go(f.parts.length - 1, '');
      return;
    }
    case 'fmt':
      yield formatted(f.name, x);
      return;
    case 'arr':
      yield f.e ? [...ev(f.e, x, env)] : [];
      return;
    case 'obj': {
      const go = function* (i: number, acc: JObj): Generator<J> {
        const entry = f.entries[i];
        if (!entry) {
          yield new Map(acc);
          return;
        }
        const { key, value } = entry;
        for (const k of ev(key, x, env)) {
          if (typeof k !== 'string') return fail(`Object keys must be strings`);
          for (const v of ev(value, x, env)) {
            const next = new Map(acc);
            next.set(k, v);
            yield* go(i + 1, next);
          }
        }
      };
      yield* go(0, new Map());
      return;
    }
    case 'neg':
      for (const v of ev(f.e, x, env)) yield typeof v === 'number' ? -v : fail(`${desc(v)} cannot be negated`);
      return;
    case 'pipe':
      for (const v of ev(f.a, x, env)) yield* ev(f.b, v, env);
      return;
    case 'comma':
      yield* ev(f.a, x, env);
      yield* ev(f.b, x, env);
      return;
    case 'and':
    case 'or':
      for (const a of ev(f.a, x, env)) {
        if (truthy(a) === (f.k === 'or')) yield f.k === 'or';
        else for (const b of ev(f.b, x, env)) yield truthy(b);
      }
      return;
    case 'alt': {
      const vals: J[] = [];
      try {
        for (const v of ev(f.a, x, env)) if (truthy(v)) vals.push(v);
      } catch (e) {
        if (!(e instanceof JqError)) throw e;
      }
      if (vals.length) yield* vals;
      else yield* ev(f.b, x, env);
      return;
    }
    case 'bin':
      for (const b of ev(f.b, x, env)) for (const a of ev(f.a, x, env)) yield arith(f.op, a, b);
      return;
    case 'if':
      for (const c of ev(f.c, x, env)) {
        if (truthy(c)) yield* ev(f.yes, x, env);
        else if (f.no) yield* ev(f.no, x, env);
        else yield x;
      }
      return;
    case 'reduce':
      for (let acc of ev(f.init, x, env)) {
        for (const v of ev(f.src, x, env)) {
          let last: J = null;
          for (const y of ev(f.up, acc, { name: f.v, value: v, up: env })) last = y;
          acc = last;
        }
        yield acc;
      }
      return;
    case 'as':
      for (const v of ev(f.src, x, env)) yield* ev(f.body, x, { name: f.v, value: v, up: env });
      return;
    case 'var':
      yield lookup(env, f.name);
      return;
    case 'call':
      yield* f.fn(x, ...f.args.map((a) => (y: J) => ev(a, y, env)));
  }
}

// ---- The command ----

const USAGE = 'jq [-cnrsjSeR] [--arg NAME VALUE] [--argjson NAME JSON] [--tab | --indent N] [FILTER] [FILE]...';

const jq: Command = {
  name: 'jq',
  summary: 'filter and reshape JSON (-r raw strings, -c compact, -s slurp, --arg; no def, assignment such as |=, or paths such as del)',
  usage: USAGE,
  async run(ctx) {
    const flags = new Set<string>();
    // $ENV (and env): the shell's exported variables
    let env: Env = { name: 'ENV', value: new Map(ctx.env) };
    const names: string[] = [];
    const operands: string[] = [];
    let indent = '  ';
    // Options take their parameters from the words after them
    const argv = ctx.argv.values();
    argv.next();
    const LONG = new Map([['compact-output', 'c'], ['null-input', 'n'], ['raw-output', 'r'], ['slurp', 's'], ['join-output', 'j'], ['sort-keys', 'S'], ['exit-status', 'e'], ['raw-input', 'R'], ['tab', 'T']]);
    for (const a of argv) {
      if (a === '--') {
        operands.push(...argv);
        break;
      }
      if (a === '--arg' || a === '--argjson') {
        const name = argv.next().value;
        const value = argv.next().value;
        if (name === undefined || value === undefined) return usageError(ctx, `${a} takes two parameters (e.g. ${a} varname value)`, 2);
        let v: J = value;
        if (a === '--argjson') {
          const vs = parseAll(value);
          const [one, ...more] = vs.values;
          if (vs.error || one === undefined || more.length) {
            await ctx.stderr.write(`jq: Invalid JSON text passed to --argjson\n`);
            return 2;
          }
          v = one;
        }
        env = { name, value: v, up: env };
        names.push(name);
      } else if (a === '--indent') {
        const n = Number(argv.next().value);
        if (!(n >= 0 && n <= 7)) return usageError(ctx, 'Cannot indent more than 7 characters', 2);
        indent = ' '.repeat(n);
      } else if (a.startsWith('--')) {
        const k = LONG.get(a.slice(2));
        if (!k) {
          await ctx.stderr.write(['--from-file', '--args', '--jsonargs', '--rawfile', '--slurpfile', '--stream', '--seq', '--ascii-output', '--color-output'].includes(a) ? `jq: not supported in this shell: ${a}\n` : `jq: Unknown option: ${a}\nUse jq --help for help with command-line options,\nor see the jq manpage, or online docs  at https://jqlang.github.io/jq\n`);
          return 2;
        }
        flags.add(k);
      } else if (a.startsWith('-') && a.length > 1) {
        for (const c of a.slice(1)) {
          if (c === 'M') continue;
          if (!'cnrsjSeR'.includes(c)) {
            await ctx.stderr.write('fCa'.includes(c) ? `jq: not supported in this shell: -${c}\n` : `jq: Unknown option: ${a}\nUse jq --help for help with command-line options,\nor see the jq manpage, or online docs  at https://jqlang.github.io/jq\n`);
            return 2;
          }
          flags.add(c);
        }
      } else operands.push(a);
    }
    if (flags.has('T')) indent = '\t';
    let filter: F;
    try {
      // No filter is `.`, as jq takes it when its input is not a terminal
      filter = new Parser(lex(operands[0] ?? '.').toks, names).all();
    } catch (e) {
      if (!(e instanceof CompileError)) throw e;
      await ctx.stderr.write(`jq: error: ${e.message}\njq: 1 compile error\n`);
      return 3;
    }
    // The inputs: JSON texts (or lines with -R), from the files in turn, up to one that does not read
    const inputs: { v: J; from: string }[] = [];
    let parseError: string | undefined;
    if (!flags.has('n')) {
      for (const f of operands.length > 1 ? operands.slice(1) : ['-']) {
        const from = f === '-' ? '<stdin>' : f;
        let src: string;
        try {
          // As jq, not the byte order mark
          src = text(await readInput(ctx, f)).replace(/^\ufeff/, '');
        } catch (e) {
          await ctx.stderr.write(`jq: error: Could not open ${f}: ${strerror(e)}\n`);
          return 2;
        }
        if (flags.has('R')) {
          if (flags.has('s')) inputs.push({ v: src, from });
          else for (const l of src.split('\n').slice(0, src.endsWith('\n') ? -1 : undefined)) inputs.push({ v: l, from });
          continue;
        }
        const r = parseAll(src);
        inputs.push(...r.values.map((v) => ({ v, from })));
        if ((parseError = r.error)) break;
      }
    }
    const slurp = flags.has('s') && !flags.has('R');
    const runs = flags.has('n') ? [{ v: null, from: '<unknown>' }] : slurp ? (parseError ? [] : [{ v: inputs.map((i) => i.v), from: inputs.at(-1)?.from ?? '<stdin>' }]) : inputs;
    const ind = flags.has('c') ? '' : indent;
    let code = 0;
    let last: J | undefined;
    let out = '';
    for (const run of runs) {
      // The status is the last input's, as jq's: 5 when its filter failed
      code = 0;
      try {
        for (const v of ev(filter, run.v, env)) {
          last = v;
          out += (flags.has('r') || flags.has('j')) && typeof v === 'string' ? v : dump(v, ind, flags.has('S'));
          if (!flags.has('j')) out += '\n';
          if (out.length > 1 << 16) {
            await ctx.stdout.write(out);
            out = '';
          }
        }
      } catch (e) {
        if (!(e instanceof JqError)) {
          if (e instanceof RangeError) {
            await ctx.stdout.write(out);
            await ctx.stderr.write('jq: error: the filter recursed too deeply\n');
            return 5;
          }
          throw e;
        }
        await ctx.stdout.write(out);
        out = '';
        await ctx.stderr.write(`jq: error (at ${run.from}): ${typeof e.value === 'string' ? e.value : `${dump(e.value, '')} (not a string)`}\n`);
        code = 5;
      }
    }
    await ctx.stdout.write(out);
    if (parseError) {
      await ctx.stderr.write(`jq: parse error: ${parseError}\n`);
      return 5;
    }
    if (code || !flags.has('e')) return code;
    return last === undefined ? 4 : truthy(last) ? 0 : 1;
  }
};

export const JQ_COMMANDS: Command[] = [jq];
