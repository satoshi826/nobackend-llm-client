// A driver's expression: arithmetic, comparisons and mathematical functions over its variables, as Python has them.
// What goes beyond that is not worked out, as Blender does not run it either in a file it has no reason to trust

export type Names = Readonly<Record<string, number>>;
type Value = number | Value[];
type Node = (names: Names) => Value;

/** An expression that asks for more than this works out */
export class Beyond extends Error {}
/** One that Python gives an error for, as a division by zero */
export class Failed extends Error {}

const number = (v: Value): number => {
  if (typeof v !== 'number') throw new Failed('a list is no number');
  return v;
};
const truth = (v: Value): boolean => (typeof v === 'number' ? v !== 0 : v.length > 0);
const flag = (v: boolean): number => (v ? 1 : 0);
const divided = (b: number): number => {
  if (b === 0) throw new Failed('division by zero');
  return b;
};
const modulo = (a: number, b: number): number => a - Math.floor(a / divided(b)) * b;
/** Blender rounds halves away from zero */
const away = (x: number): number => Math.sign(x) * Math.floor(Math.abs(x) + 0.5);
const clamp = (x: number, lo = 0, hi = 1): number => Math.min(Math.max(x, lo), hi);

const CONSTANTS: Names = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI, True: 1, False: 0 };
/** The functions, with how few and how many numbers each takes */
const FUNCTIONS: Record<string, readonly [least: number, most: number, f: (...x: number[]) => number] | undefined> = {
  radians: [1, 1, (x = 0) => (x * Math.PI) / 180], degrees: [1, 1, (x = 0) => (x * 180) / Math.PI], abs: [1, 1, Math.abs], fabs: [1, 1, Math.abs], floor: [1, 1, Math.floor], ceil: [1, 1, Math.ceil], trunc: [1, 1, Math.trunc],
  int: [1, 1, Math.trunc], float: [1, 1, (x = 0) => x], bool: [1, 1, (x) => flag(x !== 0)], round: [1, 2, (x = 0, n = 0) => away(x * 10 ** n) / 10 ** n],
  sin: [1, 1, Math.sin], cos: [1, 1, Math.cos], tan: [1, 1, Math.tan], asin: [1, 1, Math.asin], acos: [1, 1, Math.acos], atan: [1, 1, Math.atan], atan2: [2, 2, Math.atan2],
  sinh: [1, 1, Math.sinh], cosh: [1, 1, Math.cosh], tanh: [1, 1, Math.tanh], asinh: [1, 1, Math.asinh], acosh: [1, 1, Math.acosh], atanh: [1, 1, Math.atanh],
  exp: [1, 1, Math.exp], log: [1, 2, (x = 0, base = Math.E) => Math.log(x) / divided(Math.log(base))], log2: [1, 1, Math.log2], log10: [1, 1, Math.log10], sqrt: [1, 1, Math.sqrt], cbrt: [1, 1, Math.cbrt], pow: [2, 2, (a = 0, b = 0) => a ** b],
  fmod: [2, 2, (a = 0, b = 0) => a % divided(b)], hypot: [0, 9, Math.hypot], copysign: [2, 2, (a = 0, b = 0) => (b < 0 || Object.is(b, -0) ? -1 : 1) * Math.abs(a)],
  clamp: [1, 3, clamp], lerp: [3, 3, (a = 0, b = 0, t = 0) => a * (1 - t) + b * t],
  smoothstep: [3, 3, (a = 0, b = 0, x = 0) => {
    if (x <= a) return 0;
    if (x >= b) return 1;
    const t = (x - a) / (b - a);
    return t * t * (3 - 2 * t);
  }]
};
/** Those that take numbers, or one list of them */
const OVER_LISTS: Record<string, ((x: number[]) => number) | undefined> = { min: (x) => Math.min(...x), max: (x) => Math.max(...x), sum: (x) => x.reduce((a, b) => a + b, 0), len: (x) => x.length };

const TOKEN = /\s*(?:(0[xX][\da-fA-F]+|0[oO][0-7]+|0[bB][01]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*)|(\*\*|\/\/|<=|>=|==|!=|[-+*/%()[\],<>])|(\S))/y;
function tokensOf(text: string): string[] {
  const all: string[] = [];
  TOKEN.lastIndex = 0;
  const end = text.trimEnd().length;
  while (TOKEN.lastIndex < end) {
    const m = TOKEN.exec(text);
    if (!m || m[4] !== undefined) throw new Beyond(m?.[4] ?? '');
    all.push(m[1]?.replaceAll('_', '') ?? m[2] ?? m[3] ?? '');
  }
  return all;
}
const COMPARE: Record<string, ((a: number, b: number) => boolean) | undefined> = { '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b, '==': (a, b) => a === b, '!=': (a, b) => a !== b };
const TERMS: Record<string, ((a: number, b: number) => number) | undefined> = { '+': (a, b) => a + b, '-': (a, b) => a - b };
const FACTORS: Record<string, ((a: number, b: number) => number) | undefined> = { '*': (a, b) => a * b, '/': (a, b) => a / divided(b), '//': (a, b) => Math.floor(a / divided(b)), '%': modulo };

/** Reads an expression once; what it gives is worked out for the values of its names */
export function expression(text: string, names: readonly string[]): (names: Names) => number {
  const tokens = tokensOf(text);
  let i = 0;
  const take = (token: string): boolean => tokens[i] === token && ++i > 0;
  const need = (token: string): void => {
    if (!take(token)) throw new Beyond(tokens[i] ?? 'its end');
  };
  const row = (end: string): Node[] => {
    const all: Node[] = [];
    while (!take(end)) {
      all.push(whole());
      if (!take(',')) {
        need(end);
        break;
      }
    }
    return all;
  };
  const chain = (next: () => Node, table: typeof TERMS): Node => {
    let left = next();
    for (let f = table[tokens[i] ?? '']; f; f = table[tokens[i] ?? '']) {
      i++;
      const [a, b, run] = [left, next(), f];
      left = (n) => run(number(a(n)), number(b(n)));
    }
    return left;
  };
  const whole = (): Node => {
    const then = either();
    if (!take('if')) return then;
    const test = either();
    need('else');
    const other = whole();
    return (n) => (truth(test(n)) ? then(n) : other(n));
  };
  const either = (): Node => {
    const a = both();
    if (!take('or')) return a;
    const b = either();
    return (n) => {
      const v = a(n);
      return truth(v) ? v : b(n);
    };
  };
  const both = (): Node => {
    const a = opposite();
    if (!take('and')) return a;
    const b = both();
    return (n) => {
      const v = a(n);
      return truth(v) ? b(n) : v;
    };
  };
  const opposite = (): Node => {
    if (!take('not')) return compared();
    const of = opposite();
    return (n) => flag(!truth(of(n)));
  };
  const compared = (): Node => {
    const all = [sum()];
    const how: ((a: number, b: number) => boolean)[] = [];
    for (let f = COMPARE[tokens[i] ?? '']; f; f = COMPARE[tokens[i] ?? '']) {
      i++;
      how.push(f);
      all.push(sum());
    }
    const [only] = all;
    if (!how.length && only) return only;
    return (n) => {
      const v = all.map((x) => number(x(n)));
      return flag(how.every((f, k) => f(v[k] ?? 0, v[k + 1] ?? 0)));
    };
  };
  const sum = (): Node => chain(product, TERMS);
  const product = (): Node => chain(signed, FACTORS);
  const signed = (): Node => {
    if (take('-')) {
      const of = signed();
      return (n) => -number(of(n));
    }
    if (take('+')) return signed();
    const base = item();
    if (!take('**')) return base;
    const exponent = signed();
    return (n) => {
      const [a, b] = [number(base(n)), number(exponent(n))];
      if (a === 0 && b < 0) throw new Failed('division by zero');
      return finite(a ** b);
    };
  };
  const item = (): Node => {
    let of = atom();
    while (take('[')) {
      const [list, index] = [of, whole()];
      need(']');
      of = (n) => {
        const [all, k] = [list(n), number(index(n))];
        const v = Array.isArray(all) ? all.at(k) : undefined;
        if (v === undefined) throw new Failed('list index out of range');
        return v;
      };
    }
    return of;
  };
  const atom = (): Node => {
    const token = tokens[i++];
    if (token === undefined) throw new Beyond('its end');
    if (/^[\d.]/.test(token)) return () => Number(token);
    if (token === '[') {
      const all = row(']');
      return (n) => all.map((x) => x(n));
    }
    if (token === '(') {
      const all = row(')');
      const [only] = all;
      return only && all.length === 1 && tokens[i - 2] !== ',' ? only : (n) => all.map((x) => x(n));
    }
    if (!/^\w/.test(token)) throw new Beyond(token);
    if (take('(')) return call(token, row(')'));
    if (names.includes(token)) return (n) => n[token] ?? 0;
    const constant = CONSTANTS[token];
    if (constant === undefined) throw new Beyond(token);
    return () => constant;
  };
  const call = (name: string, of: Node[]): Node => {
    const over = OVER_LISTS[name];
    if (over) return (n) => {
      const v = of.map((x) => x(n));
      const all = v.length === 1 && Array.isArray(v[0]) ? v[0] : v;
      if (!all.length && name.startsWith('m')) throw new Failed(`${name} of nothing`);
      return over(all.map(number));
    };
    const [least, most, f] = FUNCTIONS[name] ?? [];
    if (!f || least === undefined || most === undefined) throw new Beyond(name);
    return (n) => {
      if (of.length < least || of.length > most) throw new Failed(`${name} takes other arguments`);
      const v = of.map((x) => number(x(n)));
      return name === 'exp' ? f(...v) : finite(f(...v));
    };
  };
  const all = whole();
  if (i < tokens.length) throw new Beyond(tokens[i]);
  return (n) => number(all(n));
}
/** Python has an error where a function has no value */
function finite(x: number): number {
  if (!Number.isFinite(x)) throw new Failed('math domain error');
  return x;
}
