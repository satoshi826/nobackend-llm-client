// Font files (TrueType and OpenType, one or a collection of them, plain or as WOFF): the outlines and widths of their
// characters, as the OpenType specification says they are held
import { inflate } from './png';

/** A character's outlines, each closed: its points in the font's units, `on` one or a control point. Cubic curves have two between points, quadratic ones one */
export interface Drawn {
  advance: number;
  outlines: Outline[];
}
export interface Outline {
  cubic: boolean;
  points: { x: number; y: number; on: boolean }[];
}
export interface Face {
  /** Its family and style, as Blender names it */
  name: string;
  /** The font's box from bottom to top, in its units */
  low: number;
  high: number;
  /** How far a line reaches above and below its baseline */
  ascent: number;
  descent: number;
  has(char: string): boolean;
  draw(char: string): Drawn | undefined;
}

/** Reads a file of which the first font counts; undefined when it is none this knows */
export const readFont = (bytes: Uint8Array): Face | undefined => guarded(() => open(bytes));
function guarded<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (e) {
    // A broken file points outside itself, or cannot be unpacked by Python's zlib
    if (e instanceof RangeError || (e instanceof Error && e.name === 'PythonError')) return undefined;
    throw e;
  }
}

const WOFF = 0x774f4646;
const COLLECTION = 0x74746366;
const KINDS = new Set([0x00010000, 0x4f54544f, 0x74727565]);

function open(bytes: Uint8Array): Face | undefined {
  const all = view(bytes);
  if (bytes.length < 12) return undefined;
  const tables = new Map<string, DataView>();
  const woff = all.getUint32(0) === WOFF;
  const start = all.getUint32(0) === COLLECTION ? all.getUint32(12) : 0;
  if (!KINDS.has(all.getUint32(start + (woff ? 4 : 0)))) return undefined;
  const [count, first, size] = woff ? [all.getUint16(12), 44, 20] : [all.getUint16(start + 4), start + 12, 16];
  for (let i = 0; i < count; i++) {
    const at = first + i * size;
    const name = String.fromCharCode(...bytes.subarray(at, at + 4));
    if (woff) {
      const [from, packed, whole] = [all.getUint32(at + 4), all.getUint32(at + 8), all.getUint32(at + 12)];
      const part = bytes.subarray(from, from + packed);
      tables.set(name, view(packed < whole ? inflate(part) : part));
    } else tables.set(name, view(bytes.subarray(all.getUint32(at + 8), all.getUint32(at + 8) + all.getUint32(at + 12))));
  }
  const [head, hhea, hmtx, cmap, maxp] = ['head', 'hhea', 'hmtx', 'cmap', 'maxp'].map((t) => tables.get(t));
  if (!head || !hhea || !hmtx || !cmap || !maxp) return undefined;
  const [glyf, loca, cff] = [tables.get('glyf'), tables.get('loca'), tables.get('CFF ')];
  const wide = hhea.getUint16(34);
  const advance = (glyph: number): number => (wide ? hmtx.getUint16(Math.min(glyph, wide - 1) * 4) : 0);
  /** How far right of its place a glyph starts */
  const bearing = (glyph: number): number => (glyph < wide ? hmtx.getInt16(glyph * 4 + 2) : hmtx.getInt16(wide * 4 + (glyph - wide) * 2));
  const glyphs = cff ? compact(cff, advance) : glyf && loca ? trueType(glyf, loca, head.getInt16(50) !== 0, advance, bearing) : undefined;
  if (!glyphs) return undefined;
  const glyphOf = characters(cmap);
  const glyph = (char: string): number => glyphOf(char.codePointAt(0) ?? 0);
  const [low, high, ascent, descent] = [head.getInt16(38), head.getInt16(42), hhea.getInt16(4), -hhea.getInt16(6)];
  return {
    name: nameIn(tables.get('name')),
    low, high, ascent, descent,
    has: (char) => glyph(char) > 0,
    draw(char) {
      const g = glyph(char);
      return g ? (guarded(() => glyphs(g)) ?? { advance: advance(g), outlines: [] }) : box(high - low, ascent, ascent + descent);
    }
  };
}
/** What Blender draws for a character a font lacks, whatever the font has for it: a frame. em: the height of the font's box, line: of a line */
function box(em: number, ascent: number, line: number): Drawn {
  const [advance, thick] = [line / 2, line / 20];
  const [left, right, top] = [line / 40, advance - em / 20, ascent * (0.9 - (0.1 * line) / em)];
  const straight = (...corners: [number, number][]): Outline => ({ cubic: false, points: corners.map(([x, y]) => ({ x, y, on: true })) });
  // The inner one runs the other way round, which leaves it open
  const [l, r, t] = [left + thick, right - thick, top - thick];
  return { advance, outlines: [straight([left, 0], [left, top], [right, top], [right, 0]), straight([r, thick], [r, t], [l, t], [l, thick])] };
}
/** Family and style, in English where the font says them so */
function nameIn(t: DataView | undefined): string {
  if (!t) return '';
  const text = (id: number): string => {
    let best: { rank: number; text: string } | undefined;
    for (let i = 0; i < t.getUint16(2); i++) {
      const at = 6 + i * 12;
      const [platform, language, length, offset] = [t.getUint16(at), t.getUint16(at + 4), t.getUint16(at + 8), t.getUint16(4) + t.getUint16(at + 10)];
      const rank = platform === 3 ? (language === 0x409 ? 4 : 1) : platform === 1 ? (language ? 0 : 3) : 2;
      if (t.getUint16(at + 6) !== id || rank <= (best?.rank ?? -1)) continue;
      const wide = platform !== 1;
      best = { rank, text: Array.from({ length: wide ? length >> 1 : length }, (_, k) => String.fromCharCode(wide ? t.getUint16(offset + 2 * k) : t.getUint8(offset + k))).join('') };
    }
    return best?.text ?? '';
  };
  return [text(1), text(2)].filter(Boolean).join(' ');
}
const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

// Which glyph a character is ------------------------------------------------------------------------------------

/** The best of the tables: whole Unicode, its first plane, or the symbols a font has at 0xf000 */
function characters(cmap: DataView): (code: number) => number {
  const ranks = new Map([['3,10', 5], ['0,6', 4], ['0,4', 4], ['3,1', 3], ['0,3', 2], ['0,2', 2], ['0,1', 2], ['0,0', 2], ['3,0', 1], ['1,0', 0]]);
  let best: { rank: number; at: number; symbols: boolean } | undefined;
  for (let i = 0; i < cmap.getUint16(2); i++) {
    const at = 4 + i * 8;
    const key = `${cmap.getUint16(at)},${cmap.getUint16(at + 2)}`;
    const rank = ranks.get(key);
    if (rank !== undefined && rank > (best?.rank ?? -1)) best = { rank, at: cmap.getUint32(at + 4), symbols: key === '3,0' };
  }
  if (!best) return () => 0;
  const { at, symbols } = best;
  const find = lookup(new DataView(cmap.buffer, cmap.byteOffset + at, cmap.byteLength - at));
  return symbols ? (code) => find(code) || (code < 0x100 ? find(0xf000 + code) : 0) : find;
}

function lookup(t: DataView): (code: number) => number {
  const format = t.getUint16(0);
  if (format === 0) return (code) => (code < 256 ? t.getUint8(6 + code) : 0);
  if (format === 6) {
    const [first, count] = [t.getUint16(6), t.getUint16(8)];
    return (code) => (code >= first && code < first + count ? t.getUint16(10 + (code - first) * 2) : 0);
  }
  if (format === 4) {
    const n = t.getUint16(6) / 2;
    const [ends, starts, deltas, offsets] = [14, 16 + 2 * n, 16 + 4 * n, 16 + 6 * n];
    return (code) => {
      if (code > 0xffff) return 0;
      for (let i = 0; i < n; i++) {
        if (code > t.getUint16(ends + 2 * i)) continue;
        const start = t.getUint16(starts + 2 * i);
        if (code < start) return 0;
        const offset = t.getUint16(offsets + 2 * i);
        const glyph = offset ? t.getUint16(offsets + 2 * i + offset + (code - start) * 2) : code;
        return glyph ? (glyph + t.getUint16(deltas + 2 * i)) & 0xffff : 0;
      }
      return 0;
    };
  }
  if (format === 12 || format === 13) {
    const n = t.getUint32(12);
    return (code) => {
      let [a, b] = [0, n - 1];
      while (a <= b) {
        const k = (a + b) >> 1;
        const at = 16 + k * 12;
        if (code < t.getUint32(at)) b = k - 1;
        else if (code > t.getUint32(at + 4)) a = k + 1;
        else return t.getUint32(at + 8) + (format === 12 ? code - t.getUint32(at) : 0);
      }
      return 0;
    };
  }
  return () => 0;
}

// TrueType outlines ------------------------------------------------------------------------------------------------

const ON = 1;
const [SHORT_X, SHORT_Y, REPEAT, SAME_X, SAME_Y] = [2, 4, 8, 16, 32];
const [WORDS, OFFSETS, SCALE, MORE, SCALE_XY, MATRIX, METRICS] = [1, 2, 8, 32, 64, 128, 512];
/** How deep glyphs may be made of others */
const DEPTH = 8;

/** A glyph before it is moved to start where the font says: by shift */
interface Shape extends Drawn {
  shift: number;
}

function trueType(glyf: DataView, loca: DataView, long: boolean, advance: (glyph: number) => number, bearing: (glyph: number) => number): (glyph: number) => Drawn {
  const place = (i: number): number => (long ? loca.getUint32(i * 4) : loca.getUint16(i * 2) * 2);
  const read = (glyph: number, depth: number): Shape => {
    const at = place(glyph);
    if (place(glyph + 1) <= at || depth > DEPTH) return { advance: advance(glyph), outlines: [], shift: 0 };
    const count = glyf.getInt16(at);
    const own: Shape = { advance: advance(glyph), outlines: [], shift: bearing(glyph) - glyf.getInt16(at + 2) };
    return count < 0 ? composed(at + 10, depth, own) : { ...own, outlines: simple(at + 10, count) };
  };
  const simple = (from: number, count: number): Outline[] => {
    let at = from;
    const ends = Array.from({ length: count }, (_, i) => glyf.getUint16(at + 2 * i));
    at += 2 * count;
    at += 2 + glyf.getUint16(at);
    const total = (ends.at(-1) ?? -1) + 1;
    const flags: number[] = [];
    while (flags.length < total) {
      const f = glyf.getUint8(at++);
      const times = f & REPEAT ? glyf.getUint8(at++) + 1 : 1;
      for (let i = 0; i < times; i++) flags.push(f);
    }
    const along = (short: number, same: number): number[] => {
      let v = 0;
      return flags.slice(0, total).map((f) => {
        if (f & short) v += glyf.getUint8(at++) * (f & same ? 1 : -1);
        else if (!(f & same)) {
          v += glyf.getInt16(at);
          at += 2;
        }
        return v;
      });
    };
    const xs = along(SHORT_X, SAME_X);
    const ys = along(SHORT_Y, SAME_Y);
    return ends.map((end, i) => {
      const first = i ? (ends[i - 1] ?? 0) + 1 : 0;
      return { cubic: false, points: xs.slice(first, end + 1).map((x, k) => ({ x, y: ys[first + k] ?? 0, on: ((flags[first + k] ?? 0) & ON) !== 0 })) };
    });
  };
  const composed = (from: number, depth: number, start: Shape): Shape => {
    const out: Outline[] = [];
    let at = from;
    let { advance, shift } = start;
    for (let flags = MORE; flags & MORE; ) {
      flags = glyf.getUint16(at);
      const part = read(glyf.getUint16(at + 2), depth + 1);
      // It starts and ends where this part of it does
      if (flags & METRICS) ({ advance, shift } = part);
      at += 4;
      const [p, q] = flags & WORDS ? [glyf.getInt16(at), glyf.getInt16(at + 2)] : [glyf.getInt8(at), glyf.getInt8(at + 1)];
      at += flags & WORDS ? 4 : 2;
      const share = (): number => {
        at += 2;
        return glyf.getInt16(at - 2) / 0x4000;
      };
      let [a, b, c, d] = [1, 0, 0, 1];
      if (flags & SCALE) a = d = share();
      else if (flags & SCALE_XY) [a, d] = [share(), share()];
      else if (flags & MATRIX) [a, b, c, d] = [share(), share(), share(), share()];
      const turned = part.outlines.map((o) => ({ ...o, points: o.points.map(({ x, y, on }) => ({ x: a * x + c * y, y: b * x + d * y, on })) }));
      // Told by two of the points where not by how far
      const [before, own] = [out.flatMap((o) => o.points), turned.flatMap((o) => o.points)];
      const [to, of] = [before[p & 0xffff], own[q & 0xffff]];
      const [dx, dy] = flags & OFFSETS ? [p, q] : [(to?.x ?? 0) - (of?.x ?? 0), (to?.y ?? 0) - (of?.y ?? 0)];
      out.push(...turned.map((o) => ({ ...o, points: o.points.map(({ x, y, on }) => ({ x: x + dx, y: y + dy, on })) })));
    }
    return { advance, outlines: out, shift };
  };
  return (glyph) => {
    const { advance, outlines, shift } = read(glyph, 0);
    return { advance, outlines: outlines.map((o) => ({ ...o, points: o.points.map((p) => ({ ...p, x: p.x + shift })) })) };
  };
}

// Compact outlines (CFF, with Type 2 charstrings) --------------------------------------------------------------------

type Dict = Map<number, number[]>;
const [CHARSTRINGS, PRIVATE, SUBRS] = [17, 18, 19];
const [CID, FD_ARRAY, FD_SELECT] = [0x0c1e, 0x0c24, 0x0c25];

function compact(t: DataView, advance: (glyph: number) => number): (glyph: number) => Drawn {
  const bytes = new Uint8Array(t.buffer, t.byteOffset, t.byteLength);
  /** Parts one after the other, and where they end */
  const index = (at: number): { parts: Uint8Array[]; end: number } => {
    const count = t.getUint16(at);
    if (!count) return { parts: [], end: at + 2 };
    const size = t.getUint8(at + 2);
    const offset = (i: number): number => {
      let v = 0;
      for (let k = 0; k < size; k++) v = v * 256 + t.getUint8(at + 3 + i * size + k);
      return v;
    };
    const base = at + 2 + (count + 1) * size;
    return { parts: Array.from({ length: count }, (_, i) => bytes.subarray(base + offset(i), base + offset(i + 1))), end: base + offset(count) };
  };
  const names = index(t.getUint8(2));
  const tops = index(names.end);
  const strings = index(tops.end);
  const shared = index(strings.end).parts;
  const top = dict(tops.parts[0] ?? new Uint8Array());
  const codes = index(top.get(CHARSTRINGS)?.[0] ?? 0).parts;
  const own = (d: Dict): Uint8Array[] => {
    const [size = 0, at = 0] = d.get(PRIVATE) ?? [];
    const subrs = dict(bytes.subarray(at, at + size)).get(SUBRS)?.[0];
    return subrs ? index(at + subrs).parts : [];
  };
  if (!top.has(CID)) {
    const subrs = own(top);
    return (glyph) => ({ advance: advance(glyph), outlines: drawn(codes[glyph] ?? new Uint8Array(), shared, subrs) });
  }
  // One of many characters has a dictionary for each kind of them
  const kinds = index(top.get(FD_ARRAY)?.[0] ?? 0).parts.map((p) => own(dict(p)));
  const select = top.get(FD_SELECT)?.[0] ?? 0;
  const kindOf = (glyph: number): number => {
    if (t.getUint8(select) === 0) return t.getUint8(select + 1 + glyph);
    let [a, b] = [0, t.getUint16(select + 1) - 1];
    while (a < b) {
      const k = (a + b + 1) >> 1;
      if (t.getUint16(select + 3 + 3 * k) <= glyph) a = k;
      else b = k - 1;
    }
    return t.getUint8(select + 5 + 3 * a);
  };
  return (glyph) => ({ advance: advance(glyph), outlines: drawn(codes[glyph] ?? new Uint8Array(), shared, kinds[kindOf(glyph)] ?? []) });
}

/** Operators to their numbers; the two-byte ones from 0x0c00 */
function dict(b: Uint8Array): Dict {
  const out: Dict = new Map();
  let stack: number[] = [];
  for (let i = 0; i < b.length; ) {
    const v = b[i++] ?? 0;
    if (v <= 21) {
      out.set(v === 12 ? 0x0c00 + (b[i++] ?? 0) : v, stack);
      stack = [];
    } else if (v === 30) {
      // A number in digits of four bits, which 0xf ends
      let text = '';
      for (let done = false; !done && i < b.length; ) {
        const pair = b[i++] ?? 0;
        for (const x of [pair >> 4, pair & 15]) {
          if (x === 15) done = true;
          else if (!done) text += ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', '', '-'][x] ?? '';
        }
      }
      stack.push(Number(text));
    } else if (v === 28) stack.push((((b[i++] ?? 0) << 24) | ((b[i++] ?? 0) << 16)) >> 16);
    else if (v === 29) stack.push(((b[i++] ?? 0) << 24) | ((b[i++] ?? 0) << 16) | ((b[i++] ?? 0) << 8) | (b[i++] ?? 0));
    else if (v < 247) stack.push(v - 139);
    else stack.push(v < 251 ? (v - 247) * 256 + (b[i++] ?? 0) + 108 : -(v - 251) * 256 - (b[i++] ?? 0) - 108);
  }
  return out;
}

/** Runs a Type 2 charstring */
function drawn(code: Uint8Array, shared: Uint8Array[], own: Uint8Array[]): Outline[] {
  const out: Outline[] = [];
  let points: Outline['points'] = [];
  let [x, y, hints] = [0, 0, 0];
  let stack: number[] = [];
  const bias = (subrs: Uint8Array[]): number => (subrs.length < 1240 ? 107 : subrs.length < 33900 ? 1131 : 32768);
  const n = (i: number): number => stack[i] ?? 0;
  const go = (dx: number, dy: number, on: boolean) => points.push({ x: (x += dx), y: (y += dy), on });
  const move = (dx: number, dy: number) => {
    close();
    go(dx, dy, true);
  };
  const close = () => {
    const [a, b] = [points[0], points.at(-1)];
    if (points.length > 1 && b?.on && a?.x === b.x && a.y === b.y) points.pop();
    if (points.length > 1) out.push({ cubic: true, points });
    points = [];
  };
  const curve = (a: number, b: number, c: number, d: number, e: number, f: number) => {
    go(a, b, false);
    go(c, d, false);
    go(e, f, true);
  };
  /** Curves that start along an axis and end along the other */
  const turns = (across: boolean) => {
    for (let i = 0, flat = across; i + 4 <= stack.length; i += 4, flat = !flat) {
      const last = stack.length - i === 5 ? n(i + 4) : 0;
      if (flat) curve(n(i), 0, n(i + 1), n(i + 2), last, n(i + 3));
      else curve(0, n(i), n(i + 1), n(i + 2), n(i + 3), last);
    }
  };
  const run = (b: Uint8Array, depth: number): boolean => {
    for (let i = 0; i < b.length; ) {
      const v = b[i++] ?? 0;
      if (v >= 32 || v === 28) {
        if (v === 28) stack.push((((b[i++] ?? 0) << 24) | ((b[i++] ?? 0) << 16)) >> 16);
        else if (v < 247) stack.push(v - 139);
        else if (v < 251) stack.push((v - 247) * 256 + (b[i++] ?? 0) + 108);
        else if (v < 255) stack.push(-(v - 251) * 256 - (b[i++] ?? 0) - 108);
        else stack.push((((b[i++] ?? 0) << 24) | ((b[i++] ?? 0) << 16) | ((b[i++] ?? 0) << 8) | (b[i++] ?? 0)) / 65536);
        continue;
      }
      if (v === 10 || v === 29) {
        const subrs = v === 10 ? own : shared;
        const part = subrs[(stack.pop() ?? 0) + bias(subrs)];
        if (part && depth < 10 && run(part, depth + 1)) return true;
        continue;
      }
      if (v === 11) return false;
      if (v === 1 || v === 3 || v === 18 || v === 23 || v === 19 || v === 20) {
        hints += stack.length >> 1;
        if (v === 19 || v === 20) i += (hints + 7) >> 3;
      } else if (v === 21) move(n(stack.length - 2), n(stack.length - 1));
      else if (v === 22) move(n(stack.length - 1), 0);
      else if (v === 4) move(0, n(stack.length - 1));
      else if (v === 5) for (let k = 0; k + 2 <= stack.length; k += 2) go(n(k), n(k + 1), true);
      else if (v === 6 || v === 7) stack.forEach((d, k) => ((v === 6) === (k % 2 === 0) ? go(d, 0, true) : go(0, d, true)));
      else if (v === 8 || v === 24) {
        let k = 0;
        for (; k + 6 <= stack.length; k += 6) curve(n(k), n(k + 1), n(k + 2), n(k + 3), n(k + 4), n(k + 5));
        if (v === 24) go(n(k), n(k + 1), true);
      } else if (v === 25) {
        let k = 0;
        for (; k + 8 <= stack.length; k += 2) go(n(k), n(k + 1), true);
        curve(n(k), n(k + 1), n(k + 2), n(k + 3), n(k + 4), n(k + 5));
      } else if (v === 26 || v === 27) {
        const odd = stack.length % 4 ? 1 : 0;
        for (let k = odd; k + 4 <= stack.length; k += 4) {
          const side = odd && k === 1 ? n(0) : 0;
          if (v === 26) curve(side, n(k), n(k + 1), n(k + 2), 0, n(k + 3));
          else curve(n(k), side, n(k + 1), n(k + 2), n(k + 3), 0);
        }
      } else if (v === 30 || v === 31) turns(v === 31);
      else if (v === 12) flex(b[i++] ?? 0);
      else if (v === 14) {
        close();
        return true;
      }
      stack = [];
    }
    return false;
  };
  const flex = (v: number) => {
    if (v === 35) {
      curve(n(0), n(1), n(2), n(3), n(4), n(5));
      curve(n(6), n(7), n(8), n(9), n(10), n(11));
    } else if (v === 34) {
      curve(n(0), 0, n(1), n(2), n(3), 0);
      curve(n(4), 0, n(5), -n(2), n(6), 0);
    } else if (v === 36) {
      curve(n(0), n(1), n(2), n(3), n(4), 0);
      curve(n(5), 0, n(6), n(7), n(8), -(n(1) + n(3) + n(7)));
    } else if (v === 37) {
      const [dx, dy] = [n(0) + n(2) + n(4) + n(6) + n(8), n(1) + n(3) + n(5) + n(7) + n(9)];
      const flat = Math.abs(dx) > Math.abs(dy);
      curve(n(0), n(1), n(2), n(3), n(4), n(5));
      curve(n(6), n(7), n(8), n(9), flat ? n(10) : -dx, flat ? -dy : n(10));
    }
  };
  run(code, 0);
  close();
  return out;
}
