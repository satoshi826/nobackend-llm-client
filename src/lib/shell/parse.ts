// The parser of the shell's bash subset. What it does not take stops the whole line before anything runs, with
// "not supported in this shell: …" (exit 2), never a quietly different meaning.

/** A piece of a word, before expansion */
export type Part =
  /** Unquoted text: globs, braces and a leading ~ act */
  | { k: 'lit'; v: string }
  /** Quoted or escaped text: taken as it is */
  | { k: 'q'; v: string }
  /** "…": its parts are expanded but not split or globbed */
  | { k: 'dq'; parts: Part[] }
  /** $name, ${name}, ${#name} (op 'length') */
  | { k: 'param'; name: string; op?: 'length' }
  /** ${name<op><word>}; word2: the replacement of ${name/pat/rep}, the length of ${name:off:len} */
  | { k: 'param'; name: string; op: ParamOp; word: Word; word2?: Word }
  /** $(…) or `…` */
  | { k: 'cmd'; body: Node }
  /** $((…)) */
  | { k: 'arith'; expr: Word };
export type Word = Part[];
/** The operators of ${name<op><word>}, longest first, so the first that matches is the operator */
const PARAM_OPS = [':-', ':=', ':+', ':?', '##', '%%', '//', '/#', '/%', '^^', ',,', '-', '=', '+', '?', '#', '%', '/', '^', ',', ':'] as const;
export type ParamOp = (typeof PARAM_OPS)[number];

export interface Redir {
  /** The file descriptor it sets: 0, 1 or 2; -1 for &> and &>> (both 1 and 2) */
  fd: number;
  op: '<' | '>' | '>>' | '>&' | '<&' | '<<' | '<<<';
  /** The file, the descriptor (>&), the word (<<<) or the here-document's body (<<) */
  target: Word;
}

export interface Assign {
  name: string;
  value: Word;
  append: boolean;
}

export type Cond =
  | { t: 'and' | 'or'; a: Cond; b: Cond }
  | { t: 'not'; a: Cond }
  | { t: 'unary'; op: string; w: Word }
  | { t: 'binary'; op: string; l: Word; r: Word }
  | { t: 'word'; w: Word };

export type Node =
  | { t: 'simple'; assigns: Assign[]; words: Word[]; redirs: Redir[]; line: number }
  | { t: 'pipeline'; cmds: Node[]; bang: boolean }
  /** time before a pipeline (null: before nothing); posix: -p */
  | { t: 'time'; body: Node | null; posix: boolean }
  | { t: 'andor'; first: Node; rest: { op: '&&' | '||'; node: Node }[] }
  | { t: 'list'; items: Node[] }
  /** command &, of those that may run in the background (types.ts Command.background) */
  | { t: 'background'; command: Node & { t: 'simple' } }
  | { t: 'group'; body: Node; subshell: boolean; redirs: Redir[] }
  | { t: 'if'; clauses: { cond: Node; body: Node }[]; else?: Node; redirs: Redir[] }
  | { t: 'loop'; until: boolean; cond: Node; body: Node; redirs: Redir[] }
  | { t: 'for'; name: string; words: Word[] | null; body: Node; redirs: Redir[]; line: number }
  | { t: 'cfor'; init: Word; cond: Word; step: Word; body: Node; redirs: Redir[]; line: number }
  | { t: 'case'; word: Word; items: { patterns: Word[]; body: Node | null }[]; redirs: Redir[] }
  | { t: 'arith'; expr: Word; redirs: Redir[]; line: number }
  | { t: 'cond'; expr: Cond; redirs: Redir[]; line: number }
  /** name() BODY or function name BODY: BODY a compound command, with the redirections each call takes */
  | { t: 'func'; name: string; body: Node };

/** A line the shell cannot run: a syntax error (exit 2), or something it does not take */
export class ParseError extends Error {
  readonly line: number;
  readonly unsupported: boolean;
  constructor(message: string, line: number, unsupported = false) {
    super(message);
    this.line = line;
    this.unsupported = unsupported;
  }
}

const META = ' \t\n;&|<>()';
const UNSUPPORTED_KEYWORDS = new Set(['select', 'coproc']);
/** The commands a function's body may be: compound ones */
const COMPOUND = new Set<Node['t']>(['group', 'if', 'loop', 'for', 'cfor', 'case', 'arith', 'cond']);
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;
/** What a function may be named: a word with no quoting, expansion or slash, and not a number */
const FUNC_NAME = /^(?![0-9]+$)[^/$`'"\\=]+$/;
/** Longest first, so the first that matches is the operator */
const REDIR_OPS = ['&>>', '<<<', '<<-', '&>', '>>', '<<', '>&', '<&', '>|', '<>', '>', '<'] as const;
const ESCAPES = new Map(Object.entries({ n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b', E: '\x1b', '\\': '\\', "'": "'", '"': '"', '?': '?' }));

/** Text with backslash escapes as $'…' and echo -e read them */
export function cEscapes(s: string, echo = false): { text: string; stop: boolean } {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const n = s[i + 1];
    if (c !== '\\' || n === undefined) {
      out += c;
      continue;
    }
    i++;
    const esc = ESCAPES.get(n);
    if (esc !== undefined && !(echo && (n === "'" || n === '"' || n === '?'))) out += esc;
    else if (echo && n === 'c') return { text: out, stop: true };
    else if (n === 'x') {
      const m = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 1));
      if (m) {
        out += String.fromCharCode(parseInt(m[0], 16));
        i += m[0].length;
      } else out += '\\x';
    } else if (n === 'u' || n === 'U') {
      const m = new RegExp(`^[0-9a-fA-F]{1,${n === 'u' ? 4 : 8}}`).exec(s.slice(i + 1));
      if (m) {
        out += String.fromCodePoint(parseInt(m[0], 16));
        i += m[0].length;
      } else out += `\\${n}`;
    } else if (/[0-7]/.test(n) && (!echo || n === '0')) {
      // n is a digit, so this always matches at least it
      const digits = (echo ? /^0[0-7]{0,3}/ : /^[0-7]{1,3}/).exec(s.slice(i))?.[0] ?? n;
      out += String.fromCharCode(parseInt(digits, 8) & 255);
      i += digits.length - 1;
    } else out += `\\${n}`;
  }
  return { text: out, stop: false };
}

/** The text of a word made of literal parts only (a keyword, a name), else null */
export function literal(w: Word): string | null {
  let s = '';
  for (const p of w) {
    if (p.k === 'lit' || p.k === 'q') s += p.v;
    else if (p.k === 'dq') {
      for (const x of p.parts) {
        if (x.k !== 'q') return null;
        s += x.v;
      }
    } else return null;
  }
  return s;
}

interface Heredoc {
  redir: Redir;
  delim: string;
  strip: boolean;
  quoted: boolean;
}

class Parser {
  i = 0;
  line = 1;
  private heredocs: Heredoc[] = [];
  private s: string;
  /** The commands & may follow */
  private background: ReadonlySet<string>;
  constructor(s: string, background: ReadonlySet<string>) {
    this.s = s;
    this.background = background;
  }

  fail(message: string): never {
    throw new ParseError(message, this.line);
  }
  unsupported(what: string): never {
    throw new ParseError(`not supported in this shell: ${what}`, this.line, true);
  }
  near(): never {
    this.blanks();
    if (this.i >= this.s.length) this.fail('syntax error: unexpected end of file');
    const op = this.op();
    const tok = op === '\n' ? 'newline' : (op ?? this.peekWord() ?? this.s[this.i]);
    this.fail(`syntax error near unexpected token \`${tok}'`);
  }

  // ---- Characters and tokens ----

  /** Skips blanks, line continuations and a comment */
  blanks() {
    for (;;) {
      const c = this.s[this.i];
      if (c === ' ' || c === '\t') this.i++;
      else if (c === '\\' && this.s[this.i + 1] === '\n') {
        this.i += 2;
        this.line++;
      } else if (c === '#') {
        while (this.i < this.s.length && this.s[this.i] !== '\n') this.i++;
      } else return;
    }
  }

  /** The operator at the cursor (after blanks), not taken */
  op(): string | null {
    this.blanks();
    const r = this.s.slice(this.i, this.i + 3);
    for (const o of ['&&', '||', ';;', '|&', '&>', '((', '>>', '<<', '>&', '<&', '>|']) if (r.startsWith(o)) return o === '&>' || o === '>>' || o === '<<' || o === '>&' || o === '<&' || o === '>|' ? 'redir' : o;
    const c = this.s[this.i];
    if (c === '<' || c === '>') return 'redir';
    if (c !== undefined && ';&|()\n'.includes(c)) return c;
    if (/[0-9]/.test(c ?? '') && /^[0-9]+[<>]/.test(this.s.slice(this.i))) return 'redir';
    return null;
  }

  take(op: string) {
    this.i += op.length;
    if (op === '\n') this.newline();
  }

  /** After a newline token: the bodies of the here-documents its line started */
  newline() {
    this.line++;
    for (const h of this.heredocs.splice(0)) {
      const lines: string[] = [];
      for (;;) {
        if (this.i >= this.s.length) break;
        const end = this.s.indexOf('\n', this.i);
        let l = this.s.slice(this.i, end < 0 ? undefined : end);
        this.i = end < 0 ? this.s.length : end + 1;
        this.line++;
        if (h.strip) l = l.replace(/^\t+/, '');
        if (l === h.delim) break;
        lines.push(l);
      }
      const body = lines.map((l) => `${l}\n`).join('');
      h.redir.target = h.quoted ? [{ k: 'q', v: body }] : new Parser(body, this.background).inner('heredoc');
    }
  }

  skipNewlines() {
    while (this.op() === '\n') this.take('\n');
  }

  /** The next word's text when it is plain (a keyword can only be such a word), not taken */
  peekWord(): string | null {
    this.blanks();
    let j = this.i;
    let c = this.s[j];
    while (c !== undefined && !META.includes(c) && !`'"\\$\``.includes(c)) c = this.s[++j];
    if (j === this.i) return null;
    if (c !== undefined && !META.includes(c)) return null;
    return this.s.slice(this.i, j);
  }

  keyword(k: string): boolean {
    if (this.peekWord() !== k) return false;
    this.i += k.length;
    return true;
  }

  expect(k: string) {
    if (!this.keyword(k)) this.near();
  }

  // ---- Lists and commands ----

  /** Commands until EOF, `)`, `;;` or one of `stops` */
  list(stops: string[]): Node {
    const items: Node[] = [];
    for (;;) {
      this.skipNewlines();
      const op = this.op();
      if (this.i >= this.s.length || op === ')' || op === ';;' || stops.includes(this.peekWord() ?? '')) break;
      items.push(this.andOr());
      const sep = this.op();
      if (sep === ';' || sep === '\n') this.take(sep);
      else if (sep === '&') {
        items.push(this.inBackground(items.pop()));
        this.take(sep);
      }
      else break;
    }
    const [first] = items;
    if (!first) this.near();
    return items.length === 1 ? first : { t: 'list', items };
  }

  /** What goes before an &: a command by its name, of those that may run in the background, also as the last of a list of && and ||, whose others run first */
  inBackground(n: Node | undefined): Node {
    const last = n?.t === 'andor' ? n.rest.at(-1) : undefined;
    if (n?.t === 'andor' && last) return { ...n, rest: [...n.rest.slice(0, -1), { op: last.op, node: this.inBackground(last.node) }] };
    const [word] = n?.t === 'simple' ? n.words : [];
    if (n?.t === 'simple' && word && this.background.has(literal(word) ?? '')) return { t: 'background', command: n };
    if (!this.background.size) this.unsupported('& (running in the background)');
    throw new ParseError(`& may follow only ${[...this.background].join(', ')} here, and not in a pipe or a group: run this without &`, this.line, true);
  }

  andOr(): Node {
    const first = this.pipeline();
    const rest: { op: '&&' | '||'; node: Node }[] = [];
    for (let op = this.op(); op === '&&' || op === '||'; op = this.op()) {
      this.take(op);
      this.skipNewlines();
      rest.push({ op, node: this.pipeline() });
    }
    return rest.length ? { t: 'andor', first, rest } : first;
  }

  /** time [-p] [--] and what it times: a whole pipeline, or nothing */
  time(): Node {
    // (bash takes the -- alone for a -p too)
    const posix = [this.keyword('-p'), this.keyword('--')].includes(true);
    const op = this.op();
    if (op === ';' || op === '\n' || this.i >= this.s.length) return { t: 'time', body: null, posix };
    const body = this.pipeline();
    // (time time x is timed once)
    return body.t === 'time' ? { ...body, posix: posix || body.posix } : { t: 'time', body, posix };
  }

  pipeline(): Node {
    if (this.keyword('time')) return this.time();
    const bang = this.keyword('!');
    if (bang && this.keyword('time')) return { t: 'pipeline', cmds: [this.time()], bang };
    const first = this.command();
    let last = first;
    const cmds = [first];
    for (let op = this.op(); op === '|' || op === '|&'; op = this.op()) {
      this.take(op);
      // |& sends stderr into the pipe too
      if (op === '|&') redirsOf(last).push({ fd: 2, op: '>&', target: [{ k: 'lit', v: '1' }] });
      this.skipNewlines();
      cmds.push((last = this.command()));
    }
    return cmds.length === 1 && !bang ? first : { t: 'pipeline', cmds, bang };
  }

  command(): Node {
    const line = this.line;
    const op = this.op();
    if (op === '((') {
      this.i += 2;
      return this.redirs({ t: 'arith', expr: this.arithBody(), redirs: [], line });
    }
    if (op === '(') {
      this.take('(');
      const body = this.list([]);
      if (this.op() !== ')') this.near();
      this.take(')');
      return this.redirs({ t: 'group', body, subshell: true, redirs: [] });
    }
    const w = this.peekWord();
    if (w === null) return this.simple();
    if (UNSUPPORTED_KEYWORDS.has(w)) this.unsupported(w);
    if (w === 'time') this.unsupported('time after a | (put it before the pipeline, which it times whole)');
    switch (w) {
      case 'function': {
        this.keyword('function');
        this.blanks();
        const name = this.peekWord();
        if (name === null) this.near();
        if (!FUNC_NAME.test(name)) this.fail(`\`${name}': not a valid identifier`);
        this.i += name.length;
        if (this.op() === '(') this.parens();
        return this.funcBody(name);
      }
      case '{': {
        this.keyword('{');
        const body = this.list(['}']);
        this.expect('}');
        return this.redirs({ t: 'group', body, subshell: false, redirs: [] });
      }
      case 'if':
        return this.ifCommand();
      case 'while':
      case 'until': {
        this.keyword(w);
        const cond = this.list(['do']);
        this.expect('do');
        const body = this.list(['done']);
        this.expect('done');
        return this.redirs({ t: 'loop', until: w === 'until', cond, body, redirs: [] });
      }
      case 'for':
        return this.forCommand();
      case 'case':
        return this.caseCommand();
      case '[[': {
        this.keyword('[[');
        const expr = this.condOr();
        this.blanks();
        if (!this.keyword(']]')) this.near();
        return this.redirs({ t: 'cond', expr, redirs: [], line });
      }
      case 'then':
      case 'else':
      case 'elif':
      case 'fi':
      case 'do':
      case 'done':
      case 'esac':
      case '}':
      case 'in':
        this.fail(`syntax error near unexpected token \`${w}'`);
    }
    return this.simple();
  }

  redirs<T extends Node>(n: T): T {
    for (let op = this.op(); op === 'redir'; op = this.op()) redirsOf(n).push(this.redir());
    return n;
  }

  ifCommand(): Node {
    this.keyword('if');
    const clauses: { cond: Node; body: Node }[] = [];
    let otherwise: Node | undefined;
    for (;;) {
      const cond = this.list(['then']);
      this.expect('then');
      clauses.push({ cond, body: this.list(['elif', 'else', 'fi']) });
      if (this.keyword('elif')) continue;
      if (this.keyword('else')) otherwise = this.list(['fi']);
      this.expect('fi');
      break;
    }
    return this.redirs({ t: 'if', clauses, else: otherwise, redirs: [] });
  }

  forCommand(): Node {
    const line = this.line;
    this.keyword('for');
    if (this.op() === '((') {
      this.i += 2;
      const body = this.arithBody();
      const [init, cond, step, ...extra] = splitArith(body);
      if (!init || !cond || !step || extra.length) this.fail('syntax error: arithmetic expression required');
      this.doGroup();
      return this.redirs({ t: 'cfor', init, cond, step, body: this.doBody(), redirs: [], line });
    }
    this.blanks();
    const m = NAME.exec(this.s.slice(this.i));
    if (!m) this.near();
    this.i += m[0].length;
    let words: Word[] | null = null;
    this.blanks();
    if (this.op() === ';') this.take(';');
    else {
      this.skipNewlines();
      if (this.keyword('in')) {
        words = [];
        for (;;) {
          const op = this.op();
          if (op === ';' || op === '\n') {
            this.take(op);
            break;
          }
          if (op) this.near();
          words.push(this.word());
        }
      }
    }
    this.skipNewlines();
    this.expect('do');
    return this.redirs({ t: 'for', name: m[0], words, body: this.doBody(), redirs: [], line });
  }

  /** The `; do` or newline and `do` after for ((…)) */
  doGroup() {
    if (this.op() === ';') this.take(';');
    this.skipNewlines();
    this.expect('do');
  }

  doBody(): Node {
    const body = this.list(['done']);
    this.expect('done');
    return body;
  }

  caseCommand(): Node {
    this.keyword('case');
    this.blanks();
    const word = this.word();
    this.skipNewlines();
    this.expect('in');
    const items: { patterns: Word[]; body: Node | null }[] = [];
    for (;;) {
      this.skipNewlines();
      if (this.keyword('esac')) break;
      if (this.op() === '(') this.take('(');
      const patterns: Word[] = [];
      for (;;) {
        this.blanks();
        patterns.push(this.word());
        const op = this.op();
        if (op === '|') this.take('|');
        else if (op === ')') {
          this.take(')');
          break;
        } else this.near();
      }
      this.skipNewlines();
      let body: Node | null = null;
      if (this.op() !== ';;' && this.peekWord() !== 'esac') body = this.list(['esac']);
      const op = this.op();
      if (op === ';;') this.take(';;');
      else if (this.s.startsWith(';&', this.i)) this.unsupported(';& in case');
      else if (this.peekWord() !== 'esac') this.near();
      items.push({ patterns, body });
    }
    return this.redirs({ t: 'case', word, items, redirs: [] });
  }

  simple(): Node {
    const line = this.line;
    const n: Node & { t: 'simple' } = { t: 'simple', assigns: [], words: [], redirs: [], line };
    for (;;) {
      const op = this.op();
      if (op === 'redir') {
        n.redirs.push(this.redir());
        continue;
      }
      if (op || this.i >= this.s.length) break;
      const rest = this.s.slice(this.i);
      if (!n.words.length) {
        if (/^[A-Za-z_][A-Za-z0-9_]*\[[^\]]*\]\+?=/.test(rest)) this.unsupported('arrays');
        const [assign, name, plus] = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=/.exec(rest) ?? [];
        if (assign !== undefined && name !== undefined) {
          this.i += assign.length;
          if (this.s[this.i] === '(') this.unsupported('arrays');
          const value = META.includes(this.s[this.i] ?? ' ') ? [] : this.word();
          n.assigns.push({ name, value, append: !!plus });
          continue;
        }
      }
      n.words.push(this.word());
    }
    if (!n.words.length && !n.assigns.length && !n.redirs.length) this.near();
    // name() BODY: a function definition
    const [word] = n.words;
    const name = word && n.words.length === 1 && !n.assigns.length && !n.redirs.length && this.op() === '(' ? literal(word) : null;
    if (name === null) return n;
    if (!FUNC_NAME.test(name)) this.fail(`\`${name}': not a valid identifier`);
    this.parens();
    return this.funcBody(name);
  }

  /** The () after a function's name */
  parens() {
    this.take('(');
    if (this.op() !== ')') this.near();
    this.take(')');
  }

  /** A function's body, after its name and (): a compound command, on this line or the next */
  funcBody(name: string): Node {
    this.skipNewlines();
    const body = this.command();
    if (!COMPOUND.has(body.t)) this.fail('syntax error: a function\'s body must be a compound command, such as { …; }');
    return { t: 'func', name, body };
  }

  redir(): Redir {
    this.blanks();
    let fd: number | undefined;
    const m = /^[0-9]+/.exec(this.s.slice(this.i));
    if (m) {
      fd = Number(m[0]);
      this.i += m[0].length;
    }
    const op = REDIR_OPS.find((o) => this.s.startsWith(o, this.i));
    if (!op) this.near();
    this.i += op.length;
    if (op === '>|' || op === '<>') this.unsupported(op);
    if ((op === '<' || op === '>') && this.s[this.i] === '(') this.unsupported('process substitution');
    if (fd !== undefined && fd > 2) this.unsupported(`file descriptor ${fd}`);
    if (fd === 0 && op.startsWith('>')) this.unsupported('writing to file descriptor 0');
    const both = op === '&>' || op === '&>>';
    const kind: Redir['op'] = op === '&>' ? '>' : op === '&>>' ? '>>' : op === '<<-' ? '<<' : op;
    const redir: Redir = { fd: both ? -1 : (fd ?? (op.startsWith('<') ? 0 : 1)), op: kind, target: [] };
    this.blanks();
    if (op === '<<' || op === '<<-') {
      const start = this.i;
      const w = this.word();
      const raw = this.s.slice(start, this.i);
      const delim = literal(w);
      if (delim === null) this.unsupported('an expansion in a here-document delimiter');
      this.heredocs.push({ redir, delim, strip: op === '<<-', quoted: /['"\\]/.test(raw) });
      return redir;
    }
    if (this.i >= this.s.length || this.op()) this.near();
    redir.target = this.word();
    if (kind === '>&' || kind === '<&') {
      const t = literal(redir.target);
      if (t !== null && /^[0-9]+$/.test(t) && Number(t) > 2) this.unsupported(`file descriptor ${t}`);
      if (t === '-') this.unsupported('closing a file descriptor');
    }
    return redir;
  }

  // ---- [[ … ]] ----

  condOr(): Cond {
    let a = this.condAnd();
    while (this.op() === '||') {
      this.take('||');
      this.skipNewlines();
      a = { t: 'or', a, b: this.condAnd() };
    }
    return a;
  }

  condAnd(): Cond {
    let a = this.condNot();
    while (this.op() === '&&') {
      this.take('&&');
      this.skipNewlines();
      a = { t: 'and', a, b: this.condNot() };
    }
    return a;
  }

  condNot(): Cond {
    this.blanks();
    if (this.keyword('!')) return { t: 'not', a: this.condNot() };
    if (this.op() === '(') {
      this.take('(');
      const a = this.condOr();
      if (this.op() !== ')') this.near();
      this.take(')');
      return a;
    }
    const w = this.peekWord();
    if (w && /^-[a-zA-Z]$/.test(w)) {
      this.i += w.length;
      this.blanks();
      return { t: 'unary', op: w, w: this.word() };
    }
    if (w === ']]' || this.i >= this.s.length) this.near();
    const l = this.word();
    this.blanks();
    const c = this.s[this.i];
    let op: string | null = null;
    if (c === '<' || c === '>') {
      op = c;
      this.i++;
    } else {
      const p = this.peekWord();
      if (p && ['==', '=', '!=', '=~', '-eq', '-ne', '-lt', '-le', '-gt', '-ge', '-nt', '-ot', '-ef'].includes(p)) {
        op = p;
        this.i += p.length;
      }
    }
    if (!op) return { t: 'word', w: l };
    this.blanks();
    return { t: 'binary', op, l, r: op === '=~' ? this.regexWord() : this.word() };
  }

  /** The right side of =~: ( ) and | are part of it */
  regexWord(): Word {
    const parts: Part[] = [];
    let depth = 0;
    let lit = '';
    const flush = () => {
      if (lit) parts.push({ k: 'lit', v: lit });
      lit = '';
    };
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (depth === 0 && (c === ' ' || c === '\t' || c === '\n')) break;
      if (c === '(' || c === ')' || c === '|' || c === '<' || c === '>') {
        if (c === '(') depth++;
        if (c === ')') depth--;
        lit += c;
        this.i++;
        continue;
      }
      if (c === ';' || c === '&') break;
      flush();
      const w = this.word();
      parts.push(...w);
    }
    flush();
    if (!parts.length) this.near();
    return parts;
  }

  // ---- Words ----

  /** A word (at least one character), up to an unquoted metacharacter */
  word(): Word {
    const parts = this.inner('word');
    if (!parts.length) this.near();
    return parts;
  }

  /**
   * The parts of text until its end: 'word' ends at a metacharacter, 'dq' at `"`, 'heredoc' and 'arith' at the end of
   * the text, 'brace' at `}` (and 'pattern' also at `/`, for ${x/pattern/…}; 'offset' also at `:`)
   */
  inner(mode: 'word' | 'dq' | 'heredoc' | 'arith' | 'brace' | 'pattern' | 'offset'): Part[] {
    const parts: Part[] = [];
    let text = '';
    const quotedText = mode === 'dq' || mode === 'heredoc';
    const flush = () => {
      if (text) parts.push({ k: quotedText ? 'q' : 'lit', v: text });
      text = '';
    };
    for (;;) {
      const c = this.s[this.i];
      if (c === undefined) {
        if (mode === 'dq') this.fail("unexpected EOF while looking for matching `\"'");
        if (mode === 'brace' || mode === 'pattern' || mode === 'offset') this.fail("unexpected EOF while looking for matching `}'");
        break;
      }
      if (mode === 'word' && META.includes(c)) break;
      if (mode === 'dq' && c === '"') break;
      if ((mode === 'brace' || mode === 'pattern' || mode === 'offset') && c === '}') break;
      if (mode === 'pattern' && c === '/') break;
      if (mode === 'offset' && c === ':') break;
      if (c === '\n') this.line++;
      if (c === '\\') {
        const n = this.s[this.i + 1];
        if (n === undefined) {
          text += '\\';
          this.i++;
          continue;
        }
        this.i += 2;
        if (n === '\n') continue;
        if (quotedText) {
          // In "…" and here-documents a backslash quotes only these
          if ('$`"\\'.includes(n) && !(mode === 'heredoc' && n === '"')) text += n;
          else text += `\\${n}`;
          continue;
        }
        flush();
        parts.push({ k: 'q', v: n });
        continue;
      }
      if (c === "'" && !quotedText) {
        const end = this.s.indexOf("'", this.i + 1);
        if (end < 0) this.fail("unexpected EOF while looking for matching `''");
        flush();
        const v = this.s.slice(this.i + 1, end);
        this.line += v.split('\n').length - 1;
        parts.push({ k: 'q', v });
        this.i = end + 1;
        continue;
      }
      if (c === '"' && !quotedText) {
        flush();
        this.i++;
        parts.push({ k: 'dq', parts: this.inner('dq') });
        this.i++;
        continue;
      }
      if (c === '$') {
        const p = this.dollar(quotedText);
        if (p) {
          flush();
          parts.push(p);
          continue;
        }
        text += '$';
        this.i++;
        continue;
      }
      if (c === '`') {
        flush();
        parts.push(this.backquote());
        continue;
      }
      text += c;
      this.i++;
    }
    flush();
    return parts;
  }

  /** An expansion at `$`, or null when the `$` is a plain character */
  dollar(inDq: boolean): Part | null {
    const s = this.s;
    const n = s[this.i + 1];
    if (n === "'" && !inDq) {
      let j = this.i + 2;
      while (j < s.length && s[j] !== "'") j += s[j] === '\\' ? 2 : 1;
      if (j >= s.length) this.fail("unexpected EOF while looking for matching `''");
      const v = cEscapes(s.slice(this.i + 2, j)).text;
      this.i = j + 1;
      return { k: 'q', v };
    }
    if (n === '"' && !inDq) {
      this.i += 2;
      const parts = this.inner('dq');
      this.i++;
      return { k: 'dq', parts };
    }
    if (n === '(' && s[this.i + 2] === '(') {
      this.i += 3;
      return { k: 'arith', expr: this.arithBody() };
    }
    if (n === '(') {
      this.i += 2;
      if (this.op() === ')') {
        this.i++;
        return { k: 'cmd', body: { t: 'list', items: [] } };
      }
      const body = this.list([]);
      if (this.op() !== ')') this.near();
      this.i++;
      return { k: 'cmd', body };
    }
    if (n === '{') return this.braceParam();
    const m = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9?#@*$!-])/.exec(s.slice(this.i + 1));
    if (!m) return null;
    if (m[0] === '!') this.unsupported('$! (background jobs)');
    this.i += 1 + m[0].length;
    return { k: 'param', name: m[0] };
  }

  /** ${…} */
  braceParam(): Part {
    const s = this.s;
    this.i += 2;
    if (s[this.i] === '!') this.unsupported('${!…} (indirection)');
    let length = false;
    if (s[this.i] === '#' && s[this.i + 1] !== '}') {
      length = true;
      this.i++;
    }
    const m = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[?#@*$-])/.exec(s.slice(this.i));
    if (!m) this.fail('bad substitution');
    this.i += m[0].length;
    const name = m[0];
    if (s[this.i] === '[') this.unsupported('arrays');
    if (length) {
      if (s[this.i] !== '}') this.fail('bad substitution');
      this.i++;
      return { k: 'param', name, op: 'length' };
    }
    if (s[this.i] === '}') {
      this.i++;
      return { k: 'param', name };
    }
    const rest = s.slice(this.i, this.i + 2);
    const op = PARAM_OPS.find((o) => rest.startsWith(o));
    if (!op) this.fail('bad substitution');
    this.i += op.length;
    let word: Word;
    let word2: Word | undefined;
    if (op.startsWith('/')) {
      word = this.inner('pattern');
      if (s[this.i] === '/') {
        this.i++;
        word2 = this.inner('brace');
      }
    } else if (op === ':') {
      word = this.inner('offset');
      if (s[this.i] === ':') {
        this.i++;
        word2 = this.inner('brace');
      }
    } else word = this.inner('brace');
    this.i++;
    return { k: 'param', name, op, word, word2 };
  }

  /** `…`: its text, with \$ \` \\ unquoted, parsed as commands */
  backquote(): Part {
    let j = this.i + 1;
    let body = '';
    for (let c = this.s[j]; c !== undefined && c !== '`'; c = this.s[++j]) {
      const n = this.s[j + 1];
      if (c === '\\' && n !== undefined && '$`\\'.includes(n)) {
        body += n;
        j++;
      } else body += c;
    }
    if (j >= this.s.length) this.fail('unexpected EOF while looking for matching ``\'');
    this.i = j + 1;
    return { k: 'cmd', body: parse(body, this.background) };
  }

  /** The text of $((…)) or ((…)) up to its `))`, as a word */
  arithBody(): Word {
    let depth = 0;
    let j = this.i;
    for (; j < this.s.length; j++) {
      const c = this.s[j];
      if (c === '(') depth++;
      else if (c === ')') {
        if (depth === 0) break;
        depth--;
      }
    }
    if (this.s[j] !== ')' || this.s[j + 1] !== ')') this.fail('syntax error: unexpected end of file');
    const text = this.s.slice(this.i, j);
    this.i = j + 2;
    return new Parser(text, this.background).inner('arith');
  }
}

function redirsOf(n: Node): Redir[] {
  if ('redirs' in n) return n.redirs;
  const last = n.t === 'pipeline' ? n.cmds.at(-1) : undefined;
  if (last) return redirsOf(last);
  throw new Error('no redirections here');
}

/** The three parts of for ((init; cond; step)) */
function splitArith(w: Word): Word[] {
  let part: Word = [];
  const out = [part];
  for (const p of w) {
    if (p.k !== 'lit') {
      part.push(p);
      continue;
    }
    const bits = p.v.split(';');
    bits.forEach((b, i) => {
      if (i) out.push((part = []));
      if (b) part.push({ k: 'lit', v: b });
    });
  }
  return out;
}

/** Parses a command line (several lines are several commands). background: the commands & may follow */
export function parse(line: string, background: ReadonlySet<string> = new Set()): Node {
  const p = new Parser(line, background);
  p.skipNewlines();
  if (p.i >= line.length) return { t: 'list', items: [] };
  const n = p.list([]);
  p.skipNewlines();
  if (p.i < line.length) p.near();
  return n;
}
