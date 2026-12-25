// The hash behind Random Value and the other nodes that give numbers by chance: Bob Jenkins' lookup3 (public domain),
// with the mixing of whole numbers that gives Blender 5.3's values (found by comparing with what Blender gives)
const rot = (x: number, k: number): number => ((x << k) | (x >>> (32 - k))) >>> 0;

function final(a: number, b: number, c: number): number {
  c ^= b;
  c = (c - rot(b, 14)) >>> 0;
  a ^= c;
  a = (a - rot(c, 11)) >>> 0;
  b ^= a;
  b = (b - rot(a, 25)) >>> 0;
  c ^= b;
  c = (c - rot(b, 16)) >>> 0;
  a ^= c;
  a = (a - rot(c, 4)) >>> 0;
  b ^= a;
  b = (b - rot(a, 14)) >>> 0;
  c ^= b;
  c = (c - rot(b, 24)) >>> 0;
  return c >>> 0;
}

/** One whole number of two, of 32 bits */
export function hash2(x: number, y: number): number {
  const start = (0xdeadbeef + (2 << 2) + 13) >>> 0;
  return final((start + (x >>> 0)) >>> 0, (start + (y >>> 0)) >>> 0, start);
}
/** One whole number of three */
export function hash3(x: number, y: number, z: number): number {
  const start = (0xdeadbeef + (3 << 2) + 13) >>> 0;
  return final((start + (x >>> 0)) >>> 0, (start + (y >>> 0)) >>> 0, (start + (z >>> 0)) >>> 0);
}
/** A hash as a number from 0 to 1 */
export const unit = (h: number): number => h / 0xffffffff;
