// Format String: a text with values put in at its braces, written as Python's format does, or as the # of a path do.
// Where the text is wrong the node gives an empty one, as in Blender
import { unsupported } from '../../scene';
import { Thing, type NodeCall, type NodeFn } from '../node';

/** A value to put in, under its name */
export type Item = { name: string; t: 'INT' | 'VALUE'; v: number } | { name: string; t: 'STRING'; v: string };

/** The first digits of a row of them, the last one rounded: a half goes to the even digit, as C writes it */
function cut(digits: string, keep: number): string {
  const [kept, rest] = [BigInt(digits.slice(0, keep) || '0'), digits.slice(keep).padEnd(1, '0')];
  const half = `5${'0'.repeat(rest.length - 1)}`;
  return (kept + (rest > half || (rest === half && kept % 2n === 1n) ? 1n : 0n)).toString().padStart(keep, '0');
}
/** The most digits JavaScript writes after the point: all there are of a number of 32 bits, but for the smallest */
const MOST = 100;
/** A number with a number of decimals */
export function fixed(x: number, decimals: number): string {
  if (decimals > MOST) throw unsupported(`A number written with ${decimals} decimals in a geometry node tree`, `Use ${MOST} at most.`);
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'nan' : x < 0 ? '-inf' : 'inf';
  const size = Math.abs(x);
  // A number this large is whole
  const [whole = '', part = ''] = (size >= 1e21 ? `${BigInt(size)}.${'0'.repeat(MOST)}` : size.toFixed(MOST)).split('.');
  const text = cut(whole + part, whole.length + decimals);
  const point = text.length - decimals;
  return (x < 0 || Object.is(x, -0) ? '-' : '') + text.slice(0, point) + (decimals ? `.${text.slice(point)}` : '');
}
/** With an exponent, of two digits at least */
function spread(x: number, decimals: number): string {
  if (decimals > MOST) throw unsupported(`A number written with ${decimals} decimals in a geometry node tree`, `Use ${MOST} at most.`);
  const [digits = '', e = ''] = Math.abs(x).toExponential(MOST).replace('.', '').split('e');
  const text = cut(digits, decimals + 1);
  // 9.99 may have become 10.0
  const exponent = Number(e) + text.length - decimals - 1;
  return `${x < 0 || Object.is(x, -0) ? '-' : ''}${text.slice(0, 1)}${decimals ? `.${text.slice(1, decimals + 1)}` : ''}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
}
const exponentOf = (x: number, decimals: number): number => Number(spread(x, decimals).split('e')[1]);
/** With so many digits in all and no zeros after the last, and with an exponent where the number is large or small for them */
function general(x: number, digits: number): string {
  const p = Math.max(1, digits);
  const exponent = exponentOf(x, p - 1);
  const text = exponent < -4 || exponent >= p ? spread(x, p - 1) : fixed(x, p - 1 - exponent);
  return text.includes('.') ? text.replace(/\.?0+(?=e|$)/, '') : text;
}
/** The fewest digits that tell a number of 32 bits from the next */
function shortest(x: number): string {
  if (!Number.isFinite(x)) return fixed(x, 0);
  let digits = 1;
  while (digits < 9 && Math.fround(Number(x.toPrecision(digits))) !== x) digits++;
  const exponent = exponentOf(x, digits - 1);
  return exponent < -4 || exponent >= 7 ? spread(x, digits - 1) : fixed(x, Math.max(0, digits - 1 - exponent));
}

/** How wide a text is where letters of East Asia take two places */
const wide = (c: string): boolean => /[\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3040-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1f64f}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/u.test(c);
const widthOf = (s: string): number => Array.from(s).reduce((n, c) => n + (wide(c) ? 2 : 1), 0);

const SPEC = /^(?:([\x20-\x7e])?([<>^]))?([+\- ])?(0)?([1-9]\d*)?(?:\.(\d+))?([a-zA-Z])?$/;
const BASES: Record<string, number | undefined> = { d: 10, x: 16, X: 16, o: 8, b: 2, B: 2 };

/** A number with zeros between its sign and its digits */
const zeros = (s: string, width: number): string => (s.startsWith('-') ? `-${s.slice(1).padStart(width - 1, '0')}` : s.padStart(width, '0'));

/** A value by the letters after the colon; none: they do not fit it */
function written(item: Item, spec: string): string | undefined {
  if (!spec) return item.t === 'STRING' ? item.v : item.t === 'INT' ? String(item.v) : shortest(item.v).replace(/^-?\d+$/, '$&.0');
  const path = /^(#*)(?:\.(#+))?$/.exec(spec);
  if (path) {
    if (item.t === 'STRING') return undefined;
    const [, whole = '', part = ''] = path;
    if (part || !Number.isFinite(item.v)) return zeros(fixed(item.v, part.length), whole.length + 1 + part.length);
    return zeros(String(BigInt(Math.sign(item.v) * Math.floor(Math.abs(item.v) + 0.5))), whole.length);
  }
  const m = SPEC.exec(spec);
  if (!m) return undefined;
  const [, fill = ' ', align, sign, zero, wanted = '0', precision, type] = m;
  const width = Number(wanted);
  if (width > 0x7fffffff || Number(precision ?? 0) > 0x7fffffff) return undefined;
  if (width > 1e6) throw unsupported(`A value ${width} letters wide in the geometry node Format String`, 'Use a smaller width.');
  let text: string;
  if (item.t === 'STRING') {
    if (sign || zero || (type && type !== 's')) return undefined;
    text = '';
    for (const c of item.v) {
      if (precision !== undefined && widthOf(text + c) > Number(precision)) break;
      text += c;
    }
  } else {
    const { t, v } = item;
    if (type && (t === 'INT' ? 'c' : 'aA').includes(type)) throw unsupported(`The type "${type}" of a value in the geometry node Format String`, 'Use d, x, f, e or g.');
    if (t === 'INT') {
      const base = BASES[type ?? 'd'];
      if (!base || precision !== undefined) return undefined;
      text = v.toString(base);
    } else {
      const p = precision === undefined ? 6 : Number(precision);
      const how = type?.toLowerCase();
      if (how && !'efg'.includes(how)) return undefined;
      text = !Number.isFinite(v) ? shortest(v) : how === 'f' ? fixed(v, p) : how === 'e' ? spread(v, p) : how === 'g' || precision !== undefined ? general(v, p) : shortest(v);
    }
    if (type && 'XEFG'.includes(type)) text = text.toUpperCase();
    if ((sign === '+' || sign === ' ') && !text.startsWith('-')) text = sign + text;
    if (zero && !align && Number.isFinite(v)) return /^[+\- ]/.test(text) ? text.slice(0, 1) + text.slice(1).padStart(width - 1, '0') : text.padStart(width, '0');
  }
  const room = Math.max(0, width - widthOf(text));
  const before = align === '^' ? Math.floor(room / 2) : align === '>' || (!align && item.t !== 'STRING') ? room : 0;
  return fill.repeat(before) + text + fill.repeat(room - before);
}

/** The text with its values, or an empty one where it is wrong */
export function formatted(format: string, items: Item[]): string {
  let out = '';
  // Values without a name go in turn, and only as long as none was asked for by its name or number
  let next: number | undefined = 0;
  for (const [part] of format.matchAll(/\{\{|\}\}|\{[^{}]*\}|[^{}]+|[{}]/g)) {
    if (part === '{{' || part === '}}') out += part.slice(1);
    else if (part === '{' || part === '}') {
      if (/\{[^{}]*:[^{}]*\{\w*\}/.test(format)) throw unsupported('Braces inside braces in the geometry node Format String', 'Write the width as a number.');
      return '';
    } else if (part.startsWith('{')) {
      const [, name = '', spec = ''] = /^\{([^:]*):?(.*)\}$/s.exec(part) ?? [];
      const item: Item | undefined = name ? (/^\d+$/.test(name) ? items[Number(name)] : items.find((x) => x.name === name)) : next === undefined ? undefined : items[next++];
      if (name) next = undefined;
      const text = item && written(item, spec);
      if (text === undefined) return '';
      out += text;
    } else out += part;
  }
  return out;
}

const itemOf = (c: NodeCall, s: { id: string; n: string; t: string }): Item[] => (s.t === 'STRING' ? [{ name: s.n, t: 'STRING', v: c.text(s.id) }] : s.t === 'INT' ? [{ name: s.n, t: 'INT', v: c.int(s.id) }] : s.t === 'VALUE' ? [{ name: s.n, t: 'VALUE', v: c.num(s.id) }] : []);

export const FORMAT_NODES: Record<string, NodeFn> = {
  FunctionNodeFormatString: (c) => ({ String: () => new Thing(formatted(c.text('Format'), c.node.kind.inputs.filter((s) => s.id !== 'Format').flatMap((s) => itemOf(c, s)))) })
};
