// Shell arithmetic ($((…)), ((…)), for ((…))): 64-bit-like integers as JavaScript numbers, C's operators.

export interface ArithVars {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
}

export class ArithError extends Error {}

type Ast =
  | { t: 'num'; v: number }
  | { t: 'var'; name: string }
  | { t: 'un'; op: string; a: Ast }
  | { t: 'bin'; op: string; a: Ast; b: Ast }
  | { t: 'assign'; op: string; name: string; b: Ast }
  | { t: 'inc'; op: '++' | '--'; prefix: boolean; name: string }
  | { t: 'cond'; c: Ast; a: Ast; b: Ast };

const BINARY: [string[], number][] = [
  [[','], 1],
  [['||'], 4],
  [['&&'], 5],
  [['|'], 6],
  [['^'], 7],
  [['&'], 8],
  [['==', '!='], 9],
  [['<=', '>=', '<', '>'], 10],
  [['<<', '>>'], 11],
  [['+', '-'], 12],
  [['*', '/', '%'], 13],
  [['**'], 14]
];
const PREC = new Map(BINARY.flatMap(([ops, p]) => ops.map((o) => [o, p] as const)));
const ASSIGN = ['=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '^=', '|='];
const TOKEN = /\s*(?:0[xX][0-9a-fA-F]+|[0-9]+#[0-9a-zA-Z@_]+|[0-9]+|[A-Za-z_][A-Za-z0-9_]*|\*\*|<<=|>>=|\+\+|--|[-+*/%&^|<>!=]=|&&|\|\||<<|>>|[-+*/%&^|<>!=~?:(),])/y;

function tokens(s: string): string[] {
  const out: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < s.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(s);
    if (!m) {
      if (!s.slice(at).trim()) break;
      throw new ArithError(`syntax error: invalid arithmetic operator (error token is "${s.slice(at).trim()}")`);
    }
    out.push(m[0].trimStart());
  }
  return out;
}

function number(t: string): number {
  if (/^0[xX]/.test(t)) return parseInt(t, 16);
  const hash = t.indexOf('#');
  if (hash > 0) return parseInt(t.slice(hash + 1), Number(t.slice(0, hash)));
  if (/^0[0-7]+$/.test(t)) return parseInt(t, 8);
  if (/^0[0-9]+$/.test(t)) throw new ArithError(`${t}: value too great for base (error token is "${t}")`);
  return Number(t);
}

function parseExpr(src: string): Ast {
  const toks = tokens(src);
  let i = 0;
  const peek = () => toks[i];
  const fail: () => never = () => {
    throw new ArithError(`syntax error: operand expected (error token is "${toks.slice(i).join(' ') || src.trim()}")`);
  };
  const unary = (): Ast => {
    const t = peek();
    if (t === undefined) fail();
    if (t === '++' || t === '--') {
      i++;
      const name = toks[i++];
      if (name === undefined || !/^[A-Za-z_]/.test(name)) fail();
      return { t: 'inc', op: t, prefix: true, name };
    }
    if (['-', '+', '!', '~'].includes(t)) {
      i++;
      return { t: 'un', op: t, a: unary() };
    }
    if (t === '(') {
      i++;
      const a = expr(0);
      if (toks[i++] !== ')') fail();
      return a;
    }
    i++;
    if (/^[0-9]/.test(t)) return { t: 'num', v: number(t) };
    if (!/^[A-Za-z_]/.test(t)) {
      i--;
      fail();
    }
    const after = peek();
    if (after === '++' || after === '--') {
      i++;
      return { t: 'inc', op: after, prefix: false, name: t };
    }
    if (after !== undefined && ASSIGN.includes(after)) {
      i++;
      return { t: 'assign', op: after, name: t, b: expr(2) };
    }
    return { t: 'var', name: t };
  };
  const expr = (min: number): Ast => {
    let a = unary();
    for (;;) {
      const op = peek();
      if (op === '?' && min <= 3) {
        i++;
        const x = expr(1);
        if (toks[i++] !== ':') fail();
        a = { t: 'cond', c: a, a: x, b: expr(3) };
        continue;
      }
      if (op === undefined) return a;
      const p = PREC.get(op);
      if (p === undefined || p < min) return a;
      i++;
      a = { t: 'bin', op, a, b: expr(op === '**' ? p : p + 1) };
    }
  };
  const a = expr(0);
  if (i < toks.length) fail();
  return a;
}

/** Evaluates an arithmetic expression ('' is 0) */
export function arith(src: string, vars: ArithVars, depth = 0): number {
  if (!src.trim()) return 0;
  if (depth > 10) throw new ArithError('expression recursion level exceeded');
  const value = (name: string): number => {
    const v = (vars.get(name) ?? '').trim();
    if (!v) return 0;
    if (/^-?[0-9]+$/.test(v)) return Number(v);
    return arith(v, vars, depth + 1);
  };
  const set = (name: string, v: number) => {
    vars.set(name, String(v));
    return v;
  };
  const ev = (n: Ast): number => {
    switch (n.t) {
      case 'num':
        return n.v;
      case 'var':
        return value(n.name);
      case 'un': {
        const a = ev(n.a);
        return n.op === '-' ? -a : n.op === '+' ? a : n.op === '!' ? Number(!a) : ~a;
      }
      case 'inc': {
        const old = value(n.name);
        const v = set(n.name, n.op === '++' ? old + 1 : old - 1);
        return n.prefix ? v : old;
      }
      case 'assign': {
        const b = ev(n.b);
        return set(n.name, n.op === '=' ? b : binary(n.op.slice(0, -1), value(n.name), b, src));
      }
      case 'cond':
        return ev(n.c) ? ev(n.a) : ev(n.b);
      case 'bin':
        if (n.op === '&&') return Number(!!ev(n.a) && !!ev(n.b));
        if (n.op === '||') return Number(!!ev(n.a) || !!ev(n.b));
        if (n.op === ',') {
          ev(n.a);
          return ev(n.b);
        }
        return binary(n.op, ev(n.a), ev(n.b), src);
    }
  };
  return ev(parseExpr(src));
}

function binary(op: string, a: number, b: number, src: string): number {
  switch (op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
    case '%':
      if (b === 0) throw new ArithError(`division by 0 (error token is "${src.trim().split(/[/%]/).at(-1)?.trim()}")`);
      return op === '/' ? Math.trunc(a / b) : a % b;
    case '**':
      if (b < 0) throw new ArithError('exponent less than 0');
      return a ** b;
    case '<<':
      return a << b;
    case '>>':
      return a >> b;
    case '&':
      return a & b;
    case '|':
      return a | b;
    case '^':
      return a ^ b;
    case '<':
      return Number(a < b);
    case '<=':
      return Number(a <= b);
    case '>':
      return Number(a > b);
    case '>=':
      return Number(a >= b);
    case '==':
      return Number(a === b);
    case '!=':
      return Number(a !== b);
  }
  throw new ArithError(`syntax error in expression (error token is "${op}")`);
}
