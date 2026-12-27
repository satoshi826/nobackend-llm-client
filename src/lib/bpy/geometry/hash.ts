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

/** The numbers from 0 to 1 a node draws one after another: the 48-bit generator of drand48, started from a hash */
export function draws(seed: number): () => number {
  // The state in two halves of 24 bits, for whole numbers to stay exact
  let [hi, lo] = [seed >>> 8, ((seed & 0xff) << 16) | 0x330e];
  return () => {
    const low = lo * 0xece66d + 11;
    hi = (Math.floor(low / 0x1000000) + hi * 0xece66d + lo * 0x5de) % 0x1000000;
    lo = low % 0x1000000;
    return Math.fround((hi * 128 + (lo >>> 17)) / 0x80000000);
  };
}
const bits = new DataView(new ArrayBuffer(4));
/** The bits of a float, which a hash takes in place of the number */
export function bitsOf(x: number): number {
  bits.setFloat32(0, x);
  return bits.getUint32(0);
}
