// Fonts of our own making (scripts/bpy-diff/inter.otf is the one with cubic outlines)
import { deflateSync } from 'node:zlib';
import { loadPyodide } from 'pyodide';
import { beforeAll, expect, test } from 'vitest';
import { readFont } from './font';
import { setPacking } from './png';
import { pythonPacking } from './python-packing';
import interUrl from '../../../scripts/bpy-diff/inter.otf?url&inline';

beforeAll(async () => setPacking(pythonPacking(await loadPyodide())), 60_000);

const u8 = (v: number): number[] => [v & 255];
const u16 = (v: number): number[] => [(v >> 8) & 255, v & 255];
const u32 = (v: number): number[] => [...u16(v >>> 16), ...u16(v)];
const zeros = (n: number): number[] => Array.from({ length: n }, () => 0);
const utf16 = (s: string): number[] => Array.from(s).flatMap((c) => u16(c.charCodeAt(0)));

/** Glyph 1 is a square with one corner cut by a curve, 2 is two of it: one at half its size, one moved, which says where it starts */
const SQUARE = [...u16(1), ...zeros(8), ...u16(3), ...u16(0),
  // on, on, off, on; whole numbers of two bytes
  1, 1, 0, 1, ...u16(0), ...u16(100), ...u16(0), ...u16(-100), ...u16(0), ...u16(0), ...u16(100), ...u16(0)];
const TWO = [...u16(-1), ...zeros(8), ...u16(0x2 | 0x8 | 0x20), ...u16(1), ...u8(10), ...u8(-20), ...u16(0x2000), ...u16(0x1 | 0x2 | 0x200), ...u16(1), ...u16(300), ...u16(0)];
const NAMES = ['Mine', 'Bold'].map(utf16);
const TABLES: Record<string, number[]> = {
  head: [...zeros(36), ...u16(0), ...u16(-50), ...u16(400), ...u16(150), ...zeros(6), ...u16(1), ...u16(0)],
  hhea: [...zeros(4), ...u16(200), ...u16(-60), ...zeros(26), ...u16(2)],
  maxp: [...zeros(4), ...u16(3)],
  hmtx: [...u16(50), ...u16(0), ...u16(120), ...u16(7), ...u16(0)],
  // A and B, and none after
  cmap: [...u16(0), ...u16(1), ...u16(3), ...u16(1), ...u32(12), ...u16(4), ...u16(32), ...u16(0), ...u16(4), ...zeros(6), ...u16(66), ...u16(0xffff), ...u16(0), ...u16(65), ...u16(0xffff), ...u16(-64), ...u16(1), ...u16(0), ...u16(0)],
  loca: [0, 0, SQUARE.length, SQUARE.length + TWO.length].flatMap(u32),
  glyf: [...SQUARE, ...TWO],
  name: [...u16(0), ...u16(2), ...u16(30), ...NAMES.flatMap((n, i) => [...u16(3), ...u16(1), ...u16(0x409), ...u16(i + 1), ...u16(n.length), ...u16(i ? (NAMES[0]?.length ?? 0) : 0)]), ...NAMES.flat()]
};
const tag = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));

function trueType(woff = false): Uint8Array {
  const all = Object.entries(TABLES);
  const [head, entry] = woff ? [44, 20] : [12, 16];
  let at = head + entry * all.length;
  const [list, data]: [number[], number[]] = [[], []];
  for (const [name, t] of all) {
    const packed = woff ? [...deflateSync(Uint8Array.from(t))] : t;
    const held = packed.length < t.length ? packed : t;
    list.push(...tag(name), ...(woff ? [...u32(at), ...u32(held.length), ...u32(t.length), ...u32(0)] : [...u32(0), ...u32(at), ...u32(t.length)]));
    data.push(...held);
    at += held.length;
  }
  const start = woff ? [...tag('wOFF'), ...u32(0x10000), ...u32(at), ...u16(all.length), ...zeros(30)] : [...u32(0x10000), ...u16(all.length), ...zeros(6)];
  return Uint8Array.from([...start, ...list, ...data]);
}

test.each([['plain', false], ['WOFF', true]])('a TrueType font, %s, gives its names, sizes and outlines, also of glyphs made of others', (_, woff) => {
  const f = readFont(trueType(woff));
  expect(f).toMatchObject({ name: 'Mine Bold', low: -50, high: 150, ascent: 200, descent: 60 });
  expect(['A', 'B', 'C'].map((c) => f?.has(c))).toEqual([true, true, false]);
  const square = [[0, 0, true], [100, 0, true], [100, 100, false], [0, 100, true]] as const;
  const points = (by: number, x: number, y: number) => square.map(([a, b, on]) => ({ x: a * by + x, y: b * by + y, on }));
  expect(f?.draw('A')).toEqual({ advance: 120, outlines: [{ cubic: false, points: points(1, 7, 0) }] });
  // Glyphs past the last width have that one
  expect(f?.draw('B')).toEqual({ advance: 120, outlines: [{ cubic: false, points: points(0.5, 17, -20) }, { cubic: false, points: points(1, 307, 0) }] });
  // As Blender draws one that a font lacks
  expect(f?.draw('C')).toMatchObject({ advance: 130, outlines: [{ points: [{ x: 6.5, y: 0 }, { y: 154 }, { x: 120 }, {}] }, { points: [{ x: 107, y: 13 }, { y: 141 }, { x: 19.5 }, {}] }] });
});

test('an OpenType font has cubic outlines', () => {
  const f = readFont(new Uint8Array(Buffer.from(interUrl.slice(interUrl.indexOf(',') + 1), 'base64')));
  const o = f?.draw('o');
  expect(o?.outlines.map((l) => l.cubic)).toEqual([true, true]);
  expect(f?.draw('I')?.outlines.map((l) => l.points.every((p) => p.on) && l.points.length)).toEqual([4]);
  const xs = o?.outlines.flatMap((l) => l.points.map((p) => p.x)) ?? [];
  expect([Math.min(...xs) > 0, Math.max(...xs) < (o?.advance ?? 0)]).toEqual([true, true]);
});

test('what is no font, or ends too soon, is none or has letters without outlines', () => {
  expect(readFont(new Uint8Array())).toBeUndefined();
  expect(readFont(Uint8Array.from(tag('wOF2').concat(zeros(60))))).toBeUndefined();
  for (const whole of [trueType(), trueType(true)]) for (let n = 0; n < whole.length; n += 3) {
    const f = readFont(whole.slice(0, n));
    expect(() => f?.draw('B')).not.toThrow();
  }
});
