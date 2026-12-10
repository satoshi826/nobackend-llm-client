// awk: the language as models use it on files and CSV/TSV — POSIX awk, where gawk and mawk agree. Text is taken as
// characters (as gawk does in a UTF-8 locale) and `for (k in a)` goes in the order the keys were made. Not here:
// getline, system(), close(), and output to files or commands from inside awk (the shell's > and | do that).
import { opts, strerror } from '../args';
import { TooBig, text } from '../io';
import { CLASSES } from '../pattern';
import type { Command, CommandContext } from '../types';
import { readInput } from './text';

class AwkError extends Error {}
const unsupported = (what: string) => new AwkError(`not supported in this shell: ${what}`);

// ---- Values ----

/** Text from input (fields, -v, split): a number when it looks like one, else a string */
class StrNum {
  readonly s: string;
  private n?: number | null;
  constructor(s: string) {
    this.s = s;
  }
  get num(): number | null {
    if (this.n === undefined) this.n = NUMERIC.test(this.s) ? Number(this.s.trim()) : null;
    return this.n;
  }
}
/** undefined: never set (both "" and 0) */
type Val = number | string | StrNum | undefined;
type AwkArray = Map<string, Val>;

const NUMERIC = /^[ \t\n\r\f\v]*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?[ \t\n\r\f\v]*$/;
const LEADING = /^[ \t\n\r\f\v]*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/;

const leading = (s: string) => {
  const m = LEADING.exec(s);
  return m ? Number(m[0].trim()) : 0;
};
const toNum = (v: Val): number => (typeof v === 'number' ? v : v === undefined ? 0 : v instanceof StrNum ? (v.num ?? leading(v.s)) : leading(v));

/** A number as text: integers whole, others by the format (CONVFMT, OFMT) */
function numText(n: number, fmt: string): string {
  if (Number.isInteger(n) && Math.abs(n) < 2 ** 63) return String(n);
  if (Number.isNaN(n)) return 'nan';
  if (!Number.isFinite(n)) return n < 0 ? '-inf' : 'inf';
  return format(fmt, [n]);
}

const toBool = (v: Val): boolean => (typeof v === 'number' ? v !== 0 : v === undefined ? false : v instanceof StrNum ? (v.num !== null ? v.num !== 0 : v.s !== '') : v !== '');

/** Numbers compare as numbers when both sides are numeric (a number, input text that looks like one, or unset) */
const numeric = (v: Val): number | null => (typeof v === 'number' ? v : v === undefined ? 0 : v instanceof StrNum ? v.num : null);

// ---- printf ----

/** A C floating-point conversion (e, f, g and their capitals) */
function floatText(n: number, conv: string, prec: number, alt: boolean): string {
  let s: string;
  const exp = (t: string) => t.replace(/e([+-])(\d)$/, 'e$10$2');
  if (!Number.isFinite(n)) s = Number.isNaN(n) ? 'nan' : n < 0 ? '-inf' : 'inf';
  else if (conv === 'f' || conv === 'F') {
    s = Math.abs(n) >= 1e21 ? `${BigInt(n)}${prec ? `.${'0'.repeat(prec)}` : ''}` : n.toFixed(Math.min(prec, 100));
    if (alt && !prec) s += '.';
  } else if (conv === 'e' || conv === 'E') {
    s = exp(n.toExponential(Math.min(prec, 100)));
    if (alt && !prec) s = s.replace('e', '.e');
  } else {
    const p = prec || 1;
    const x = n === 0 ? 0 : Number(n.toExponential(p - 1).split('e')[1]);
    s = x < -4 || x >= p ? exp(n.toExponential(p - 1)) : n.toFixed(p - 1 - x);
    if (!alt && s.includes('.')) s = s.replace(/\.?0+(?=e|$)/, '');
  }
  return conv === conv.toUpperCase() ? s.toUpperCase() : s;
}

/** printf's and sprintf's format applied to the values (C's conversions, flags, widths and precisions; * from the values) */
function format(fmt: string, args: Val[]): string {
  let out = '';
  let ai = 0;
  const next = (): Val => args[ai++];
  for (let i = 0; i < fmt.length; i++) {
    const c = fmt[i];
    const m = c === '%' ? /^%([-+ #0]*)(\*|\d+)?(?:\.(\*|\d*))?([cdiouxXeEfFgGs%])/.exec(fmt.slice(i)) : null;
    if (!m) {
      out += c;
      continue;
    }
    i += m[0].length - 1;
    // Both groups always take part: flags may be empty
    const [, flags = '', w, p, conv = ''] = m;
    if (conv === '%') {
      out += '%';
      continue;
    }
    let width = w === '*' ? Math.trunc(toNum(next())) : w ? Number(w) : 0;
    let left = flags.includes('-');
    if (width < 0) [left, width] = [true, -width];
    let prec = p === undefined ? undefined : p === '*' ? Math.trunc(toNum(next())) : Number(p || 0);
    if (prec !== undefined && prec < 0) prec = undefined;
    if (ai >= args.length) throw new AwkError(`not enough arguments passed to printf("${fmt}")`);
    const v = next();
    const n = toNum(v);
    let s: string;
    let prefix = '';
    let zeros = flags.includes('0') && !left;
    switch (conv) {
      case 'c':
        s = numeric(v) !== null && v !== undefined ? String.fromCodePoint(Math.max(0, Math.trunc(n)) % 0x110000) : str(v, '%.6g').slice(0, 1);
        zeros = false;
        break;
      case 's':
        s = str(v, '%.6g');
        if (prec !== undefined) s = s.slice(0, prec);
        zeros = false;
        break;
      case 'd':
      case 'i':
      case 'o':
      case 'u':
      case 'x':
      case 'X': {
        if (!Number.isFinite(n)) {
          s = floatText(n, 'f', 0, false);
          zeros = false;
          break;
        }
        const t = BigInt(Math.trunc(n));
        const signed = conv === 'd' || conv === 'i';
        s = signed ? (t < 0n ? -t : t).toString() : BigInt.asUintN(64, t).toString(conv === 'o' ? 8 : conv === 'u' ? 10 : 16);
        if (conv === 'X') s = s.toUpperCase();
        if (prec !== undefined) {
          s = prec === 0 && t === 0n ? '' : s.padStart(prec, '0');
          zeros = false;
        }
        if (signed) prefix = t < 0n ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
        else if (flags.includes('#') && t !== 0n) {
          if (conv === 'o' && !s.startsWith('0')) s = `0${s}`;
          else if (conv === 'x' || conv === 'X') prefix = conv === 'x' ? '0x' : '0X';
        }
        break;
      }
      default:
        s = floatText(Math.abs(n), conv, prec ?? 6, flags.includes('#'));
        prefix = n < 0 || Object.is(n, -0) ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
        if (!Number.isFinite(n)) zeros = false;
    }
    const len = prefix.length + s.length;
    if (len >= width) out += prefix + s;
    else if (left) out += (prefix + s).padEnd(width);
    else if (zeros) out += prefix + s.padStart(width - prefix.length, '0');
    else out += (prefix + s).padStart(width);
  }
  return out;
}

/** A value as text, numbers by `fmt` */
const str = (v: Val, fmt: string): string => (typeof v === 'string' ? v : v === undefined ? '' : v instanceof StrNum ? v.s : numText(v, fmt));

// ---- Regular expressions ----

/** An awk extended regular expression (with GNU's \< \> \y \s \w) as a JavaScript one; `.` takes newlines too */
function awkRegex(src: string): RegExp {
  let out = '';
  let atStart = true;
  const ESC: Record<string, string> = { n: '\\n', t: '\\t', r: '\\r', f: '\\f', v: '\\v', a: '\\x07', b: '\\x08', y: '\\b', '<': '\\b(?=\\w)', '>': '\\b(?<=\\w)', '`': '^', "'": '$' };
  const lit = (c: string) => (/[\\^$.*+?()[\]{}|/]/.test(c) ? `\\${c}` : c);
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const start = atStart;
    atStart = false;
    if (c === '\\') {
      const n = src[++i];
      if (n === undefined) out += '\\\\';
      else if (n in ESC) out += ESC[n];
      else if ('sSwWB'.includes(n)) out += `\\${n}`;
      else if (/[0-7]/.test(n)) {
        // n is a digit, so this always matches at least it
        const o = /^[0-7]{1,3}/.exec(src.slice(i))?.[0] ?? n;
        out += lit(String.fromCharCode(parseInt(o, 8)));
        i += o.length - 1;
      } else out += lit(n);
    } else if (c === '[') {
      let j = i + 1;
      let body = '';
      const neg = src[j] === '^';
      if (neg) j++;
      for (let first = true; j < src.length && (src[j] !== ']' || first); j++, first = false) {
        const d = src.charAt(j);
        if (d === '[' && src[j + 1] === ':') {
          const close = src.indexOf(':]', j + 2);
          const name = close > 0 ? src.slice(j + 2, close) : '';
          const cls = CLASSES.get(name);
          if (cls === undefined) throw new AwkError(`regular expression /${src}/: invalid character class`);
          body += cls;
          j = close + 1;
        } else if (d === '\\' && j + 1 < src.length) {
          const n = src.charAt(++j);
          body += 'ntrfvab'.includes(n) ? ESC[n] : '\\]^[-'.includes(n) ? `\\${n}` : n;
        } else body += /[\\\]^[]/.test(d) ? `\\${d}` : d;
      }
      if (j >= src.length) throw new AwkError(`regular expression /${src}/: unmatched [`);
      out += `[${neg ? '^' : ''}${body}]`;
      i = j;
    } else if (c === '{') out += /^\{\d+(,\d*)?\}/.test(src.slice(i)) && !start ? '{' : '\\{';
    else if (c === '}') out += /\{\d+(,\d*)?$/.test(src.slice(0, i)) ? '}' : '\\}';
    else if ((c === '*' || c === '+' || c === '?') && start) out += `\\${c}`;
    else {
      out += c === '/' ? '\\/' : c;
      atStart = c === '(' || c === '|';
    }
  }
  try {
    return new RegExp(out, 's');
  } catch {
    throw new AwkError(`regular expression /${src}/: invalid`);
  }
}

/** Text cut where the regex matches (empty matches cut nothing) */
function splitRe(s: string, re: RegExp): string[] {
  const g = new RegExp(re.source, 'gs');
  const out: string[] = [];
  let pos = 0;
  for (let m = g.exec(s); m; m = g.exec(s)) {
    if (!m[0]) {
      g.lastIndex++;
      continue;
    }
    out.push(s.slice(pos, m.index));
    pos = m.index + m[0].length;
  }
  out.push(s.slice(pos));
  return out;
}

/** sub's and gsub's replacement of the first or every match: & is the match, \& a plain & */
function substitute(s: string, re: RegExp, rep: string, global: boolean): { text: string; n: number } {
  const g = new RegExp(re.source, 'gs');
  const put = (m: string) => rep.replace(/\\\\|\\&|&/g, (t) => (t === '&' ? m : t.charAt(1)));
  let res = '';
  let pos = 0;
  let n = 0;
  let prevEnd = -1;
  while (pos <= s.length) {
    g.lastIndex = pos;
    const m = g.exec(s);
    if (!m) break;
    const at = m.index;
    const len = m[0].length;
    // An empty match right after a match is not one
    if (!len && at === prevEnd) {
      if (at >= s.length) break;
      res += s.slice(pos, at + 1);
      pos = at + 1;
      continue;
    }
    res += s.slice(pos, at) + put(m[0]);
    n++;
    prevEnd = at + len;
    if (len) pos = at + len;
    else {
      if (at < s.length) res += s[at];
      pos = at + 1;
    }
    if (!global) break;
  }
  return { text: res + s.slice(pos), n };
}

// ---- Lexer ----

type TokType = 'num' | 'str' | 're' | 'name' | 'call' | 'builtin' | 'kw' | 'op' | 'nl' | 'eof';
interface Tok {
  t: TokType;
  v: string;
  line: number;
}

const KEYWORDS = new Set(['BEGIN', 'END', 'function', 'func', 'if', 'else', 'while', 'for', 'do', 'break', 'continue', 'next', 'nextfile', 'exit', 'return', 'delete', 'in', 'print', 'printf']);
/** Built-in functions: the fewest and most arguments each takes */
const BUILTINS = new Map<string, readonly [number, number]>([
  ['length', [0, 1]],
  ['substr', [2, 3]],
  ['index', [2, 2]],
  ['split', [2, 3]],
  ['sub', [2, 3]],
  ['gsub', [2, 3]],
  ['match', [2, 2]],
  ['tolower', [1, 1]],
  ['toupper', [1, 1]],
  ['sprintf', [1, Infinity]],
  ['int', [1, 1]],
  ['sin', [1, 1]],
  ['cos', [1, 1]],
  ['atan2', [2, 2]],
  ['exp', [1, 1]],
  ['log', [1, 1]],
  ['sqrt', [1, 1]],
  ['rand', [0, 0]],
  ['srand', [0, 1]],
  ['fflush', [0, 1]]
]);
/** Functions of awk (and gawk) this one leaves out */
const LEFT_OUT = new Set(['system', 'close', 'gensub', 'strftime', 'systime', 'mktime', 'asort', 'asorti', 'patsplit', 'isarray', 'typeof', 'strtonum', 'and', 'or', 'xor', 'lshift', 'rshift', 'compl']);
const OPS = ['**=', '&&', '||', '==', '<=', '>=', '!=', '++', '--', '+=', '-=', '*=', '/=', '%=', '^=', '>>', '!~', '**', '{', '}', '(', ')', '[', ']', ';', ',', '+', '-', '*', '/', '%', '^', '!', '>', '<', '|', '?', ':', '~', '$', '='];
/** Tokens a newline after does not end a statement */
const JOINS = new Set([',', '{', '&&', '||', 'do', 'else']);

const STR_ESC: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', '/': '/', a: '\x07', b: '\b', f: '\f', v: '\v' };
/** A string's escapes (\n, \t, \", \\, \ooo …); others stay as written */
const escapes = (s: string) => s.replace(/\\([0-7]{1,3}|[\s\S]?)/g, (m, e: string) => (e === '' ? '\\' : /^[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8)) : (STR_ESC[e] ?? m)));

function lex(src: string): Tok[] {
  const toks: Tok[] = [];
  let line = 1;
  let i = 0;
  const push = (t: TokType, v: string) => toks.push({ t, v, line });
  const error = (near: string): never => {
    throw new AwkError(`line ${line}: syntax error at or near ${near}`);
  };
  /** Whether a / here divides (after a value) or starts a regular expression */
  const divides = () => {
    const p = toks.at(-1);
    return !!p && (p.t === 'num' || p.t === 'str' || p.t === 'name' || (p.t === 'builtin' && p.v === 'length') || (p.t === 'op' && [')', ']', '++', '--'].includes(p.v)));
  };
  while (i < src.length) {
    const c = src.charAt(i);
    if (c === '\n') {
      const p = toks.at(-1);
      if (p && p.t !== 'nl' && !JOINS.has(p.v)) push('nl', '\n');
      line++;
      i++;
    } else if (c === ' ' || c === '\t' || c === '\r') i++;
    else if (c === '\\' && /^\\\r?\n/.test(src.slice(i, i + 3))) {
      i += src[i + 1] === '\r' ? 3 : 2;
      line++;
    } else if (c === '#') while (i < src.length && src[i] !== '\n') i++;
    else if (c === '"') {
      let raw = '';
      for (i++; src[i] !== '"'; i++) {
        if (i >= src.length || src[i] === '\n') error('runaway string constant');
        if (src[i] === '\\' && i + 1 < src.length) raw += src[i++];
        raw += src[i];
      }
      i++;
      push('str', escapes(raw));
    } else if (c === '/' && !divides()) {
      let raw = '';
      let inBracket = false;
      for (i++; inBracket || src[i] !== '/'; i++) {
        if (i >= src.length || src[i] === '\n') error('runaway regular expression');
        const d = src[i];
        if (d === '\\' && i + 1 < src.length) {
          raw += d + src[++i];
          continue;
        }
        if (!inBracket && d === '[') {
          inBracket = true;
          raw += d;
          if (src[i + 1] === '^') raw += src[++i];
          if (src[i + 1] === ']') raw += src[++i];
          continue;
        }
        if (inBracket && d === '[' && src[i + 1] === ':') {
          const close = src.indexOf(':]', i);
          if (close > 0) {
            raw += src.slice(i, close + 2);
            i = close + 1;
            continue;
          }
        }
        if (d === ']') inBracket = false;
        raw += d;
      }
      i++;
      push('re', raw);
    } else if (/[0-9.]/.test(c) && /^(\d|\.\d)/.test(src.slice(i, i + 2))) {
      // The test above makes sure this matches
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(src.slice(i))?.[0] ?? c;
      push('num', m);
      i += m.length;
    } else if (/[A-Za-z_]/.test(c)) {
      const name = /^[A-Za-z_]\w*/.exec(src.slice(i))?.[0] ?? c;
      i += name.length;
      if (name === 'getline') throw unsupported('getline');
      if (KEYWORDS.has(name)) push('kw', name === 'func' ? 'function' : name);
      else if (BUILTINS.has(name)) push('builtin', name);
      else push(src[i] === '(' ? 'call' : 'name', name);
    } else {
      const op = OPS.find((o) => src.startsWith(o, i)) ?? error(c);
      push('op', op === '**' ? '^' : op === '**=' ? '^=' : op);
      i += op.length;
    }
  }
  push('eof', '');
  return toks;
}

// ---- Parser ----

type LValue = { k: 'var'; name: string } | { k: 'field'; e: Expr } | { k: 'idx'; name: string; keys: Expr[] };
type Expr =
  | LValue
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 're'; re: RegExp }
  | { k: 'assign'; op: string; to: LValue; e: Expr }
  | { k: 'cond'; c: Expr; a: Expr; b: Expr }
  | { k: 'and' | 'or' | 'cat'; a: Expr; b: Expr }
  | { k: 'in'; keys: Expr[]; name: string }
  | { k: 'match'; neg: boolean; a: Expr; re: Expr }
  | { k: 'cmp' | 'bin'; op: string; a: Expr; b: Expr }
  | { k: 'not' | 'neg' | 'pos'; e: Expr }
  | { k: 'incr'; d: number; pre: boolean; to: LValue }
  | { k: 'call' | 'ucall'; name: string; args: Expr[] }
  | { k: 'tuple'; es: Expr[] };
type Stmt =
  | { k: 'expr'; e: Expr }
  | { k: 'print' | 'printf'; args: Expr[]; err: boolean }
  | { k: 'if'; c: Expr; a: Stmt; b?: Stmt }
  | { k: 'while'; c: Expr; body: Stmt }
  | { k: 'do'; body: Stmt; c: Expr }
  | { k: 'for'; init?: Expr; c?: Expr; step?: Expr; body: Stmt }
  | { k: 'forin'; v: string; arr: string; body: Stmt }
  | { k: 'block'; body: Stmt[] }
  | { k: 'next' | 'nextfile' | 'break' | 'continue' }
  | { k: 'exit' | 'return'; e?: Expr }
  | { k: 'delete'; name: string; keys?: Expr[] };
interface Rule {
  pat?: Expr;
  /** The end of a range pattern */
  pat2?: Expr;
  action?: Stmt;
}
interface Func {
  params: string[];
  body: Stmt;
}
interface Program {
  begins: Stmt[];
  rules: Rule[];
  ends: Stmt[];
  funcs: Map<string, Func>;
}

const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '^=']);
const EMPTY: Stmt = { k: 'block', body: [] };
const isLValue = (e: Expr): e is LValue => e.k === 'var' || e.k === 'field' || e.k === 'idx';

class Parser {
  private i = 0;
  /** In print's list, where > sends the output somewhere */
  private noGt = false;
  private called = new Map<string, number>();
  readonly prog: Program = { begins: [], rules: [], ends: [], funcs: new Map() };
  /** What a read past the last token sees: lex ends the tokens with an eof, where the parser stops */
  private readonly eof: Tok;
  private toks: Tok[];
  constructor(toks: Tok[]) {
    this.toks = toks;
    this.eof = toks.at(-1) ?? { t: 'eof', v: '', line: 1 };
  }

  private get p() {
    return this.at(0);
  }
  /** The token k after the current one */
  private at(k: number): Tok {
    return this.toks[this.i + k] ?? this.eof;
  }
  /** The current token, moving past it */
  private take(): Tok {
    const t = this.p;
    this.i++;
    return t;
  }
  private is(v: string, t: TokType = 'op') {
    return this.p.t === t && this.p.v === v;
  }
  private eat(v: string, t: TokType = 'op') {
    if (!this.is(v, t)) return false;
    this.i++;
    return true;
  }
  private expect(v: string, t: TokType = 'op') {
    if (!this.eat(v, t)) this.error();
  }
  private error(): never {
    const p = this.p;
    throw new AwkError(`line ${p.line}: syntax error at or near ${p.t === 'eof' ? 'end of file' : p.t === 'nl' ? 'end of line' : p.t === 'str' ? `"${p.v}"` : p.v}`);
  }
  private nls() {
    while (this.p.t === 'nl') this.i++;
  }
  private terms() {
    while (this.p.t === 'nl' || this.is(';')) this.i++;
  }
  private ends() {
    return this.p.t === 'nl' || this.p.t === 'eof' || this.is(';') || this.is('}');
  }
  private name(): string {
    if (this.p.t !== 'name') this.error();
    return this.take().v;
  }

  parse(): Program {
    const { prog } = this;
    this.terms();
    while (this.p.t !== 'eof') {
      if (this.eat('BEGIN', 'kw')) prog.begins.push(this.block());
      else if (this.eat('END', 'kw')) prog.ends.push(this.block());
      else if (this.eat('function', 'kw')) this.func();
      else {
        const rule: Rule = {};
        if (!this.is('{')) {
          rule.pat = this.expr();
          if (this.eat(',')) {
            this.nls();
            rule.pat2 = this.expr();
          }
        }
        if (this.is('{')) rule.action = this.block();
        else if (!this.ends()) this.error();
        prog.rules.push(rule);
      }
      this.terms();
    }
    for (const [name, n] of this.called) {
      const f = prog.funcs.get(name);
      if (!f) throw LEFT_OUT.has(name) ? unsupported(`${name}()`) : new AwkError(`function ${name} never defined`);
      if (n > f.params.length) throw new AwkError(`function ${name} called with more arguments than it takes`);
    }
    return prog;
  }

  private func() {
    if (this.p.t !== 'name' && this.p.t !== 'call') this.error();
    const name = this.take().v;
    this.expect('(');
    const params: string[] = [];
    if (!this.is(')'))
      do {
        this.nls();
        params.push(this.name());
      } while (this.eat(','));
    this.expect(')');
    this.nls();
    this.prog.funcs.set(name, { params, body: this.block() });
  }

  private block(): Stmt {
    this.expect('{');
    const body: Stmt[] = [];
    for (this.terms(); !this.is('}'); this.terms()) {
      if (this.p.t === 'eof') this.error();
      body.push(this.stmt());
    }
    this.i++;
    return { k: 'block', body };
  }

  /** A loop's or if's body: `;` alone is an empty one */
  private body(): Stmt {
    return this.eat(';') ? EMPTY : this.stmt();
  }

  private cond(): Expr {
    this.expect('(');
    const c = this.expr();
    this.expect(')');
    return c;
  }

  private stmt(): Stmt {
    const p = this.p;
    if (this.is('{')) return this.block();
    if (p.t === 'kw')
      switch (p.v) {
        case 'if': {
          this.i++;
          const c = this.cond();
          this.nls();
          const a = this.body();
          const save = this.i;
          this.terms();
          if (this.eat('else', 'kw')) return { k: 'if', c, a, b: this.body() };
          this.i = save;
          return { k: 'if', c, a };
        }
        case 'while': {
          this.i++;
          const c = this.cond();
          if (this.eat(';')) return { k: 'while', c, body: EMPTY };
          this.nls();
          return { k: 'while', c, body: this.body() };
        }
        case 'do': {
          this.i++;
          const body = this.body();
          this.terms();
          this.expect('while', 'kw');
          return this.simple({ k: 'do', body, c: this.cond() });
        }
        case 'for': {
          this.i++;
          this.expect('(');
          const v = this.p;
          const arr = this.at(2);
          if (v.t === 'name' && this.at(1).t === 'kw' && this.at(1).v === 'in' && arr.t === 'name' && this.at(3).t === 'op' && this.at(3).v === ')') {
            this.i += 4;
            this.nls();
            return { k: 'forin', v: v.v, arr: arr.v, body: this.body() };
          }
          const init = this.is(';') ? undefined : this.expr();
          this.expect(';');
          this.nls();
          const c = this.is(';') ? undefined : this.expr();
          this.expect(';');
          this.nls();
          const step = this.is(')') ? undefined : this.expr();
          this.expect(')');
          if (this.eat(';')) return { k: 'for', init, c, step, body: EMPTY };
          this.nls();
          return { k: 'for', init, c, step, body: this.body() };
        }
        case 'print':
        case 'printf': {
          this.i++;
          const args = this.printArgs();
          if (p.v === 'printf' && !args.length) this.error();
          let err = false;
          if (this.is('>') || this.is('>>') || this.is('|')) {
            const t = this.at(1);
            if (this.p.v === '|' || t.t !== 'str' || (t.v !== '/dev/stderr' && t.v !== '/dev/stdout')) throw unsupported("output to a file or command from inside awk (use the shell's > or | on awk's output)");
            err = t.v === '/dev/stderr';
            this.i += 2;
          }
          return this.simple({ k: p.v, args, err });
        }
        case 'next':
        case 'nextfile':
        case 'break':
        case 'continue':
          this.i++;
          return this.simple({ k: p.v });
        case 'exit':
        case 'return':
          this.i++;
          return this.simple({ k: p.v, e: this.ends() ? undefined : this.expr() });
        case 'delete': {
          this.i++;
          const name = this.name();
          if (!this.eat('[')) return this.simple({ k: 'delete', name });
          const keys = this.list(']');
          this.expect(']');
          return this.simple({ k: 'delete', name, keys });
        }
      }
    return this.simple({ k: 'expr', e: this.expr() });
  }

  /** A simple statement ends at a newline, ; or } */
  private simple(s: Stmt): Stmt {
    if (!this.ends()) this.error();
    return s;
  }

  private printArgs(): Expr[] {
    if (this.ends() || this.is('>') || this.is('>>') || this.is('|')) return [];
    // print (a, b) > x: the parentheses hold the list
    if (this.is('(')) {
      const save = this.i;
      this.i++;
      const list = this.list(')');
      if (this.eat(')') && (this.ends() || this.is('>') || this.is('>>') || this.is('|'))) return list;
      this.i = save;
    }
    const prev = this.noGt;
    this.noGt = true;
    try {
      const list = [this.expr()];
      while (this.eat(',')) list.push(this.expr());
      return list;
    } finally {
      this.noGt = prev;
    }
  }

  /** Expressions separated by commas, inside ( ) or [ ] (where > compares again) */
  private list(close: string): Expr[] {
    const prev = this.noGt;
    this.noGt = false;
    try {
      this.nls();
      if (this.is(close)) return [];
      const list = [this.expr()];
      while (this.eat(',')) list.push(this.expr());
      this.nls();
      return list;
    } finally {
      this.noGt = prev;
    }
  }

  expr(): Expr {
    const c = this.or();
    if (this.is('?')) {
      this.i++;
      this.nls();
      const a = this.expr();
      this.nls();
      this.expect(':');
      this.nls();
      return { k: 'cond', c, a, b: this.expr() };
    }
    if (this.p.t === 'op' && ASSIGN.has(this.p.v) && isLValue(c)) {
      const op = this.take().v;
      this.nls();
      return { k: 'assign', op, to: c, e: this.expr() };
    }
    return c;
  }

  private or(): Expr {
    let a = this.and();
    while (this.eat('||')) a = { k: 'or', a, b: this.and() };
    return a;
  }

  private and(): Expr {
    let a = this.in();
    while (this.eat('&&')) a = { k: 'and', a, b: this.in() };
    return a;
  }

  private in(): Expr {
    let a = this.match();
    while (this.eat('in', 'kw')) a = { k: 'in', keys: a.k === 'tuple' ? a.es : [a], name: this.name() };
    if (a.k === 'tuple') this.error();
    return a;
  }

  private match(): Expr {
    let a = this.rel();
    while (this.is('~') || this.is('!~')) {
      const neg = this.take().v === '!~';
      a = { k: 'match', neg, a, re: this.rel() };
    }
    return a;
  }

  private rel(): Expr {
    const a = this.concat();
    const op = this.p.v;
    if (this.p.t === 'op' && ['<', '<=', '==', '!=', '>=', '>'].includes(op) && !(op === '>' && this.noGt)) {
      this.i++;
      return { k: 'cmp', op, a, b: this.concat() };
    }
    return a;
  }

  private concat(): Expr {
    let a = this.additive();
    for (;;) {
      const { t, v } = this.p;
      // What starts a value and cannot continue an operator (`a -1` subtracts)
      if (!(t === 'num' || t === 'str' || t === 're' || t === 'name' || t === 'call' || t === 'builtin' || (t === 'op' && (v === '$' || v === '(')))) return a;
      a = { k: 'cat', a, b: this.additive() };
    }
  }

  private additive(): Expr {
    let a = this.mul();
    while (this.is('+') || this.is('-')) {
      const op = this.take().v;
      a = { k: 'bin', op, a, b: this.mul() };
    }
    return a;
  }

  private mul(): Expr {
    let a = this.unary();
    while (this.is('*') || this.is('/') || this.is('%')) {
      const op = this.take().v;
      a = { k: 'bin', op, a, b: this.unary() };
    }
    return a;
  }

  private unary(): Expr {
    if (this.eat('!')) return { k: 'not', e: this.unary() };
    if (this.eat('-')) return { k: 'neg', e: this.unary() };
    if (this.eat('+')) return { k: 'pos', e: this.unary() };
    const a = this.postfix();
    return this.eat('^') ? { k: 'bin', op: '^', a, b: this.unary() } : a;
  }

  private postfix(): Expr {
    if (this.is('++') || this.is('--')) {
      const d = this.take().v === '++' ? 1 : -1;
      const to = this.primary();
      if (!isLValue(to)) this.error();
      return { k: 'incr', d, pre: true, to };
    }
    const e = this.primary();
    if (isLValue(e) && (this.is('++') || this.is('--'))) return { k: 'incr', d: this.take().v === '++' ? 1 : -1, pre: false, to: e };
    return e;
  }

  private primary(): Expr {
    const p = this.p;
    this.i++;
    switch (p.t) {
      case 'num':
        return { k: 'num', v: Number(p.v) };
      case 'str':
        return { k: 'str', v: p.v };
      case 're':
        return { k: 're', re: awkRegex(p.v) };
      case 'name': {
        if (!this.eat('[')) return { k: 'var', name: p.v };
        const keys = this.list(']');
        if (!keys.length) this.error();
        this.expect(']');
        return { k: 'idx', name: p.v, keys };
      }
      case 'call': {
        this.expect('(');
        const args = this.list(')');
        this.expect(')');
        this.called.set(p.v, Math.max(this.called.get(p.v) ?? 0, args.length));
        return { k: 'ucall', name: p.v, args };
      }
      case 'builtin': {
        let args: Expr[] = [];
        if (this.eat('(')) {
          args = this.list(')');
          this.expect(')');
        } else if (p.v !== 'length') this.error();
        const arity = BUILTINS.get(p.v);
        // lex makes a builtin token only of a name BUILTINS has
        if (!arity) throw new AwkError(`function ${p.v} never defined`);
        const [min, max] = arity;
        if (args.length < min || args.length > max) throw new AwkError(`line ${p.line}: wrong number of arguments to ${p.v}`);
        if (p.v === 'split' && args[1]?.k !== 'var') throw new AwkError(`line ${p.line}: split: the second argument must be an array name`);
        return { k: 'call', name: p.v, args };
      }
      case 'op':
        if (p.v === '$') {
          const e = this.is('++') || this.is('--') ? this.postfix() : this.is('-') || this.is('!') || this.is('+') ? this.unary() : this.primary();
          return { k: 'field', e };
        }
        if (p.v === '(') {
          const es = this.list(')');
          this.expect(')');
          const [first] = es;
          if (!first) this.error();
          return es.length === 1 ? first : { k: 'tuple', es };
        }
        break;
      case 'kw':
      case 'nl':
      case 'eof':
        break;
    }
    this.i--;
    this.error();
  }
}

// ---- Running ----

/** How a statement ended */
const Sig = { Normal: 0, Break: 1, Continue: 2, Next: 3, NextFile: 4, Exit: 5, Return: 6 } as const;
type Sig = (typeof Sig)[keyof typeof Sig];
/** next, nextfile or exit from inside a function, to the rule that called it */
class Jump extends Error {
  readonly sig: Sig;
  constructor(sig: Sig) {
    super();
    this.sig = sig;
  }
}
/** A function's local: a value or an array; `bind` makes an array the caller passed unset into one of the caller's */
interface Cell {
  v: Val | AwkArray;
  bind?: () => AwkArray;
}

const FLUSH_AT = 1 << 16;
const NO_FIELD = new StrNum('');

class Awk {
  private globals = new Map<string, Val | AwkArray>();
  private frames: Map<string, Cell>[] = [];
  private record = '';
  /** The fields from 1 (null until a field is used) */
  private fields: Val[] | null = null;
  private nf = 0;
  /** FS and paragraph mode as they were when the record was read: changing FS takes effect from the next one */
  private recordFs = ' ';
  private recordPara = false;
  private ranges: boolean[];
  private out = '';
  private err = '';
  private regexes = new Map<string, RegExp>();
  private retVal: Val = undefined;
  private seed = 0;
  private prevSeed = 0;
  exitCode = 0;
  private prog: Program;
  private ctx: CommandContext;

  constructor(prog: Program, ctx: CommandContext) {
    this.prog = prog;
    this.ctx = ctx;
    this.ranges = prog.rules.map(() => false);
    const g = this.globals;
    for (const [k, v] of Object.entries({ FS: ' ', OFS: ' ', ORS: '\n', RS: '\n', NR: 0, NF: 0, FNR: 0, FILENAME: '', SUBSEP: '\x1c', RSTART: 0, RLENGTH: -1, CONVFMT: '%.6g', OFMT: '%.6g' })) g.set(k, v);
    g.set('ENVIRON', new Map([...ctx.env].map(([k, v]) => [k, new StrNum(v)])));
  }

  // -- Variables, fields, arrays --

  private cell(name: string): Cell | undefined {
    return this.frames.at(-1)?.get(name);
  }

  getVar(name: string): Val {
    const c = this.cell(name);
    const v = c ? c.v : name === 'NF' ? this.getNF() : this.globals.get(name);
    if (v instanceof Map) throw new AwkError(`can't use array ${name} in scalar context`);
    return v;
  }

  setVar(name: string, v: Val) {
    const c = this.cell(name);
    if (c) {
      if (c.v instanceof Map) throw new AwkError(`can't assign to ${name}; it's an array name.`);
      c.v = v;
    } else if (name === 'NF') this.setNF(toNum(v));
    else {
      if (this.globals.get(name) instanceof Map) throw new AwkError(`can't assign to ${name}; it's an array name.`);
      this.globals.set(name, v);
    }
  }

  getArray(name: string, frame = this.frames.at(-1)): AwkArray {
    const c = frame?.get(name);
    if (c) {
      if (c.v === undefined) c.v = c.bind?.() ?? new Map();
      if (!(c.v instanceof Map)) throw new AwkError(`can't use scalar ${name} as array`);
      return c.v;
    }
    let a = this.globals.get(name);
    if (a === undefined && !this.globals.has(name)) this.globals.set(name, (a = new Map()));
    if (!(a instanceof Map)) throw new AwkError(`can't use scalar ${name} as array`);
    return a;
  }

  private str(v: Val) {
    // CONVFMT is set from the start, so it is never an array
    const fmt = this.globals.get('CONVFMT');
    return str(v, fmt instanceof Map ? '%.6g' : str(fmt, '%.6g'));
  }

  private key(keys: Expr[]): string {
    const [first] = keys;
    return first && keys.length === 1 ? this.str(this.ev(first)) : keys.map((k) => this.str(this.ev(k))).join(this.str(this.getVar('SUBSEP')));
  }

  /** Text split into fields by a separator as FS takes it: " " runs of blanks, one other character itself, else a regex */
  private splitBy(s: string, fs: string, para = false): string[] {
    if (!s) return [];
    if (fs === ' ') {
      const t = s.replace(/^[ \t\n]+|[ \t\n]+$/g, '');
      return t ? t.split(/[ \t\n]+/) : [];
    }
    if (para) return s.split('\n').flatMap((l) => this.splitBy(l, fs));
    if (fs.length === 1 && fs !== '\\') return s.split(fs);
    if (!fs) return [...s];
    return splitRe(s, this.regex(fs));
  }

  setRecord(s: string) {
    this.record = s;
    this.fields = null;
    this.recordFs = this.str(this.getVar('FS'));
    this.recordPara = this.str(this.getVar('RS')) === '';
  }

  private split(): Val[] {
    if (!this.fields) {
      this.fields = this.splitBy(this.record, this.recordFs, this.recordPara).map((f) => new StrNum(f));
      this.nf = this.fields.length;
    }
    return this.fields;
  }

  private getNF() {
    this.split();
    return this.nf;
  }

  private setNF(n: number) {
    const f = this.split();
    n = Math.trunc(n);
    if (n < 0) throw new AwkError(`NF set to negative value`);
    while (f.length < n) f.push('');
    f.length = n;
    this.nf = n;
    this.rebuild(f);
  }

  private rebuild(fields: Val[]) {
    const ofs = this.str(this.getVar('OFS'));
    this.record = fields.map((v) => this.str(v)).join(ofs);
  }

  private getField(n: number): Val {
    const i = Math.trunc(n);
    if (i < 0) throw new AwkError(`trying to access out of range field ${i}`);
    if (!i) return new StrNum(this.record);
    // A field past NF is an empty string, not an unset value: $9 == 0 is false
    return this.split()[i - 1] ?? NO_FIELD;
  }

  private setField(n: number, v: Val) {
    const i = Math.trunc(n);
    if (i < 0) throw new AwkError(`trying to access out of range field ${i}`);
    if (!i) return this.setRecord(this.str(v));
    const f = this.split();
    while (f.length < i) f.push('');
    f[i - 1] = v;
    this.nf = f.length;
    this.rebuild(f);
  }

  regex(src: string): RegExp {
    let re = this.regexes.get(src);
    if (!re) this.regexes.set(src, (re = awkRegex(src)));
    return re;
  }

  private regexOf(e: Expr): RegExp {
    return e.k === 're' ? e.re : this.regex(this.str(this.ev(e)));
  }

  /** An lvalue's place: read and written once its field number or key is worked out */
  private ref(lv: LValue): { get(): Val; set(v: Val): void } {
    if (lv.k === 'var') return { get: () => this.getVar(lv.name), set: (v) => this.setVar(lv.name, v) };
    if (lv.k === 'field') {
      const n = toNum(this.ev(lv.e));
      return { get: () => this.getField(n), set: (v) => this.setField(n, v) };
    }
    const a = this.getArray(lv.name);
    const k = this.key(lv.keys);
    return { get: () => a.get(k), set: (v) => a.set(k, v) };
  }

  // -- Expressions --

  ev(e: Expr): Val {
    switch (e.k) {
      case 'num':
      case 'str':
        return e.v;
      case 're':
        return e.re.test(this.record) ? 1 : 0;
      case 'var':
        return this.getVar(e.name);
      case 'field':
        return this.getField(toNum(this.ev(e.e)));
      case 'idx': {
        const a = this.getArray(e.name);
        const k = this.key(e.keys);
        if (!a.has(k)) a.set(k, undefined);
        return a.get(k);
      }
      case 'assign': {
        const r = this.ref(e.to);
        let v = this.ev(e.e);
        if (e.op !== '=') v = this.arith(e.op.charAt(0), toNum(r.get()), toNum(v));
        r.set(v);
        return v;
      }
      case 'cond':
        return toBool(this.ev(e.c)) ? this.ev(e.a) : this.ev(e.b);
      case 'and':
        return toBool(this.ev(e.a)) && toBool(this.ev(e.b)) ? 1 : 0;
      case 'or':
        return toBool(this.ev(e.a)) || toBool(this.ev(e.b)) ? 1 : 0;
      case 'in':
        return this.getArray(e.name).has(this.key(e.keys)) ? 1 : 0;
      case 'match':
        return this.regexOf(e.re).test(this.str(this.ev(e.a))) !== e.neg ? 1 : 0;
      case 'cmp': {
        const a = this.ev(e.a);
        const b = this.ev(e.b);
        const [na, nb] = [numeric(a), numeric(b)];
        let c: number;
        if (na !== null && nb !== null) c = na < nb ? -1 : na > nb ? 1 : na === nb ? 0 : NaN;
        else {
          const [sa, sb] = [this.str(a), this.str(b)];
          c = sa < sb ? -1 : sa > sb ? 1 : 0;
        }
        return (e.op === '<' ? c < 0 : e.op === '<=' ? c <= 0 : e.op === '>' ? c > 0 : e.op === '>=' ? c >= 0 : e.op === '==' ? c === 0 : c !== 0) ? 1 : 0;
      }
      case 'cat':
        return this.str(this.ev(e.a)) + this.str(this.ev(e.b));
      case 'bin':
        return this.arith(e.op, toNum(this.ev(e.a)), toNum(this.ev(e.b)));
      case 'not':
        return toBool(this.ev(e.e)) ? 0 : 1;
      case 'neg':
        return -toNum(this.ev(e.e));
      case 'pos':
        return toNum(this.ev(e.e));
      case 'incr': {
        const r = this.ref(e.to);
        const old = toNum(r.get());
        r.set(old + e.d);
        return e.pre ? old + e.d : old;
      }
      case 'call':
        return this.builtin(e.name, e.args);
      case 'ucall':
        return this.call(e.name, e.args);
      case 'tuple':
        throw new AwkError('syntax error: a list in parentheses is only taken before in');
    }
  }

  private arith(op: string, a: number, b: number): number {
    switch (op) {
      case '+':
        return a + b;
      case '-':
        return a - b;
      case '*':
        return a * b;
      case '/':
        if (!b) throw new AwkError('division by zero');
        return a / b;
      case '%':
        if (!b) throw new AwkError('division by zero in %');
        return a % b;
      default:
        return a ** b;
    }
  }

  private builtin(name: string, args: Expr[]): Val {
    /** Argument i, which the parser checked the call has */
    const at = (i: number): Expr => {
      const a = args[i];
      if (!a) throw new AwkError(`${name}: argument ${i + 1} missing`);
      return a;
    };
    const arg = (i: number) => this.ev(at(i));
    const s = (i: number) => this.str(arg(i));
    const n = (i: number) => toNum(arg(i));
    switch (name) {
      case 'length': {
        const [a] = args;
        if (!a) return this.record.length;
        if (a.k === 'var') {
          const v = this.cell(a.name)?.v ?? this.globals.get(a.name);
          if (v instanceof Map) return v.size;
        }
        return s(0).length;
      }
      case 'substr': {
        // As gawk: the start and length cut to whole numbers, a start before 1 taken as 1
        const t = s(0);
        const m = Math.max(1, Math.trunc(n(1)));
        const len = args.length > 2 ? Math.trunc(n(2)) : Infinity;
        if (Number.isNaN(m) || !(len > 0)) return '';
        return t.slice(m - 1, len === Infinity ? undefined : m - 1 + len);
      }
      case 'index':
        return s(0).indexOf(s(1)) + 1;
      case 'split': {
        const t = s(0);
        const [, to, sep] = args;
        // The parser takes only a name there
        if (to?.k !== 'var') throw new AwkError('split: the second argument must be an array name');
        const a = this.getArray(to.name);
        const parts = !sep ? this.splitBy(t, this.str(this.getVar('FS'))) : sep.k === 're' ? (t ? splitRe(t, sep.re) : []) : this.splitBy(t, s(2));
        a.clear();
        parts.forEach((p, i) => a.set(String(i + 1), new StrNum(p)));
        return parts.length;
      }
      case 'sub':
      case 'gsub': {
        const re = this.regexOf(at(0));
        const rep = s(1);
        const [, , t] = args;
        const r = !t ? this.ref({ k: 'field', e: { k: 'num', v: 0 } }) : isLValue(t) ? this.ref(t) : { get: () => this.ev(t), set: () => {} };
        const res = substitute(this.str(r.get()), re, rep, name === 'gsub');
        if (res.n) r.set(res.text);
        return res.n;
      }
      case 'match': {
        const m = this.regexOf(at(1)).exec(s(0));
        this.globals.set('RSTART', m ? m.index + 1 : 0);
        this.globals.set('RLENGTH', m ? m[0].length : -1);
        return m ? m.index + 1 : 0;
      }
      case 'tolower':
        return s(0).toLowerCase();
      case 'toupper':
        return s(0).toUpperCase();
      case 'sprintf':
        return this.format(args);
      case 'int':
        return Math.trunc(n(0));
      case 'sin':
      case 'cos':
      case 'exp':
      case 'log':
      case 'sqrt':
        return Math[name](n(0));
      case 'atan2':
        return Math.atan2(n(0), n(1));
      case 'rand':
        // mulberry32: the same numbers for the same seed, as srand() promises
        this.seed = (this.seed + 0x6d2b79f5) | 0;
        {
          let t = this.seed;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        }
      case 'srand': {
        const prev = this.prevSeed;
        this.prevSeed = args.length ? n(0) : Math.floor(Date.now() / 1000);
        this.seed = this.prevSeed | 0;
        return prev;
      }
      default:
        return 0;
    }
  }

  private format(args: Expr[]): string {
    const [f, ...rest] = args.map((a) => this.ev(a));
    return format(this.str(f), rest);
  }

  private call(name: string, args: Expr[]): Val {
    const f = this.prog.funcs.get(name);
    // The parser checked every name called
    if (!f) throw new AwkError(`function ${name} never defined`);
    if (this.frames.length > 2000) throw new AwkError(`function call nesting too deep (in ${name})`);
    const caller = this.frames.at(-1);
    const frame = new Map<string, Cell>();
    for (const [i, p] of f.params.entries()) {
      const a = args[i];
      if (a?.k === 'var') {
        const local = caller?.get(a.name);
        const v = local ? local.v : this.globals.get(a.name);
        if (v instanceof Map) {
          frame.set(p, { v });
          continue;
        }
        if (v === undefined) {
          frame.set(p, { v, bind: () => this.getArray(a.name, caller) });
          continue;
        }
      }
      frame.set(p, { v: a ? this.ev(a) : undefined });
    }
    this.frames.push(frame);
    let sig: Sig;
    try {
      sig = this.exec(f.body);
    } finally {
      this.frames.pop();
    }
    if (sig === Sig.Next || sig === Sig.NextFile || sig === Sig.Exit) throw new Jump(sig);
    const v = sig === Sig.Return ? this.retVal : undefined;
    this.retVal = undefined;
    return v;
  }

  // -- Statements --

  private emit(s: string, err = false) {
    if (err) this.err += s;
    else this.out += s;
    if (this.out.length + this.err.length > this.ctx.maxBuffer) throw new TooBig();
  }

  async flush(always = false) {
    if (!always && this.out.length + this.err.length < FLUSH_AT) return;
    const [out, err] = [this.out, this.err];
    this.out = this.err = '';
    if (err) await this.ctx.stderr.write(err);
    if (out) await this.ctx.stdout.write(out);
  }

  exec(s: Stmt): Sig {
    switch (s.k) {
      case 'expr':
        this.ev(s.e);
        return Sig.Normal;
      case 'print': {
        const ofmt = this.str(this.getVar('OFMT'));
        const parts = s.args.length ? s.args.map((a) => str(this.ev(a), ofmt)) : [this.record];
        this.emit(parts.join(this.str(this.getVar('OFS'))) + this.str(this.getVar('ORS')), s.err);
        return Sig.Normal;
      }
      case 'printf':
        this.emit(this.format(s.args), s.err);
        return Sig.Normal;
      case 'if':
        return toBool(this.ev(s.c)) ? this.exec(s.a) : s.b ? this.exec(s.b) : Sig.Normal;
      case 'while':
      case 'do':
      case 'for': {
        if (s.k === 'for' && s.init) this.ev(s.init);
        for (let first = true; ; first = false) {
          if (s.k === 'for' && !first && s.step) this.ev(s.step);
          if (!(s.k === 'do' && first) && s.c && !toBool(this.ev(s.c))) break;
          const r = this.exec(s.body);
          if (r === Sig.Break) break;
          if (r !== Sig.Normal && r !== Sig.Continue) return r;
        }
        return Sig.Normal;
      }
      case 'forin': {
        const a = this.getArray(s.arr);
        // The keys as they were: keys the body adds are not visited
        for (const k of Array.from(a.keys())) {
          if (!a.has(k)) continue;
          this.setVar(s.v, new StrNum(k));
          const r = this.exec(s.body);
          if (r === Sig.Break) break;
          if (r !== Sig.Normal && r !== Sig.Continue) return r;
        }
        return Sig.Normal;
      }
      case 'block':
        for (const t of s.body) {
          const r = this.exec(t);
          if (r) return r;
        }
        return Sig.Normal;
      case 'next':
        return Sig.Next;
      case 'nextfile':
        return Sig.NextFile;
      case 'break':
        return Sig.Break;
      case 'continue':
        return Sig.Continue;
      case 'exit':
        if (s.e) this.exitCode = Math.trunc(toNum(this.ev(s.e))) & 255;
        return Sig.Exit;
      case 'return':
        this.retVal = s.e ? this.ev(s.e) : undefined;
        return Sig.Return;
      case 'delete':
        if (s.keys) this.getArray(s.name).delete(this.key(s.keys));
        else this.getArray(s.name).clear();
        return Sig.Normal;
    }
  }

  /** A BEGIN, END or rule action: what stops it (next, nextfile, exit) */
  private top(run: () => Sig): Sig {
    try {
      const r = run();
      return r === Sig.Next || r === Sig.NextFile || r === Sig.Exit ? r : Sig.Normal;
    } catch (e) {
      if (e instanceof Jump) return e.sig;
      throw e;
    }
  }

  /** The rules on the current record */
  private rules(): Sig {
    return this.top(() => {
      for (const [i, rule] of this.prog.rules.entries()) {
        let hit = !rule.pat;
        if (rule.pat && !rule.pat2) hit = toBool(this.ev(rule.pat));
        else if (rule.pat && rule.pat2) {
          if (this.ranges[i]) hit = true;
          else if (toBool(this.ev(rule.pat))) [hit, this.ranges[i]] = [true, true];
          if (hit && toBool(this.ev(rule.pat2))) this.ranges[i] = false;
        }
        if (!hit) continue;
        if (!rule.action) {
          this.emit(this.record + this.str(this.getVar('ORS')));
          continue;
        }
        const r = this.exec(rule.action);
        if (r === Sig.Next) return Sig.Normal;
        if (r === Sig.NextFile || r === Sig.Exit) return r;
      }
      return Sig.Normal;
    });
  }

  /** Text cut into records by RS: a newline, one other character, "" (paragraphs) or a regex */
  private records(s: string): string[] {
    const rs = this.str(this.getVar('RS'));
    if (rs === '') {
      const t = s.replace(/^\n+|\n+$/g, '');
      return t ? t.split(/\n\n+/) : [];
    }
    const parts = rs.length === 1 ? s.split(rs) : splitRe(s, this.regex(rs));
    if (parts.at(-1) === '') parts.pop();
    return parts;
  }

  async main(): Promise<number> {
    const { prog, ctx } = this;
    let sig: Sig = Sig.Normal;
    for (const b of prog.begins) {
      sig = this.top(() => this.exec(b));
      await this.flush();
      if (sig === Sig.Exit) break;
    }
    if (sig !== Sig.Exit && (prog.rules.length || prog.ends.length)) {
      const argv = this.getArray('ARGV');
      let read = false;
      const source = async (name: string): Promise<boolean> => {
        let data: Uint8Array;
        try {
          data = await readInput(ctx, name);
        } catch (e) {
          throw new AwkError(`cannot open "${name}" (${strerror(e)})`);
        }
        this.globals.set('FILENAME', name === '-' && !read ? '' : name);
        this.globals.set('FNR', 0);
        for (const rec of this.records(text(data))) {
          this.globals.set('NR', toNum(this.getVar('NR')) + 1);
          this.globals.set('FNR', toNum(this.getVar('FNR')) + 1);
          this.setRecord(rec);
          sig = this.rules();
          await this.flush();
          if (sig === Sig.NextFile) break;
          if (sig === Sig.Exit) return false;
        }
        return true;
      };
      for (let i = 1; i < toNum(this.getVar('ARGC')); i++) {
        const a = this.str(argv.get(String(i)));
        if (!a) continue;
        const [, name, value] = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(a) ?? [];
        if (name !== undefined && value !== undefined) {
          this.setVar(name, new StrNum(escapes(value)));
          continue;
        }
        read = true;
        if (!(await source(a))) break;
      }
      if (!read) await source('-');
    }
    for (const e of prog.ends) {
      sig = this.top(() => this.exec(e));
      if (sig === Sig.Exit) break;
    }
    await this.flush(true);
    return this.exitCode;
  }

  /** -v and the operands: ARGV, ARGC */
  init(assigns: string[], operands: string[]) {
    for (const a of assigns) {
      const [, name, value] = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(a) ?? [];
      if (name === undefined || value === undefined) throw new AwkError(`improper assignment: -v ${a}`);
      this.setVar(name, new StrNum(escapes(value)));
    }
    this.globals.set('ARGV', new Map(['awk', ...operands].map((a, i) => [String(i), new StrNum(a)])));
    this.globals.set('ARGC', operands.length + 1);
  }
}

const awk: Command = {
  name: 'awk',
  summary: 'run an awk program on the lines and fields of files (-F SEP, -v VAR=VALUE; no getline, system() or output to files from inside awk)',
  usage: "awk [-F SEP] [-v VAR=VALUE]... ['PROGRAM' | -f PROGFILE] [FILE]...",
  async run(ctx) {
    const o = await opts(ctx, { values: 'Fvf', long: { 'field-separator=': 'F', 'assign=': 'v', 'file=': 'f' }, inOrder: true, code: 2 });
    if (typeof o === 'number') return o;
    const operands = [...o.args];
    let src: string;
    try {
      if (o.has('f')) src = (await Promise.all(o.all('f').map(async (f) => text(await readInput(ctx, f))))).join('\n');
      else {
        const program = operands.shift();
        if (program === undefined) {
          await ctx.stderr.write("usage: awk [-F SEP] [-v VAR=VALUE]... ['PROGRAM' | -f PROGFILE] [FILE]...\n");
          return 2;
        }
        src = program;
      }
    } catch (e) {
      await ctx.stderr.write(`awk: couldn't open file ${o.get('f')}: ${strerror(e)}\n`);
      return 2;
    }
    let vm: Awk | undefined;
    try {
      vm = new Awk(new Parser(lex(src)).parse(), ctx);
      const fs = o.get('F');
      if (fs !== undefined) vm.setVar('FS', fs === 't' ? '\t' : escapes(fs));
      vm.init(o.all('v'), operands);
      return await vm.main();
    } catch (e) {
      // What it printed comes out first; past the shell's limit, the shell says so (a closed pipe ends it quietly)
      if (e instanceof TooBig) await vm?.flush(true);
      if (!(e instanceof AwkError)) throw e;
      await vm?.flush(true);
      await ctx.stderr.write(`awk: ${e.message}\n`);
      return 2;
    }
  }
};

export const AWK_COMMANDS: Command[] = [awk];
