// Small arithmetic that the page's parts share

export type Triple = [number, number, number];

/** Three numbers, each made from its place */
export const each = (make: (k: 0 | 1 | 2) => number): Triple => [make(0), make(1), make(2)];
export const clamp = (value: number, least = 0, most = 1): number => Math.min(most, Math.max(least, value));
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
export const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** 0 at and below `from`, 1 at and above `to`, smooth between */
export function smooth(from: number, to: number, x: number): number {
  const s = clamp((x - from) / (to - from));
  return s * s * (3 - 2 * s);
}

/** Numbers from 0 to 1 that are the same on every run for the same seed (mulberry32) */
export function seeded(seed: number): (from?: number, to?: number) => number {
  let state = seed >>> 0;
  return (from = 0, to = 1) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x = (x + Math.imul(x ^ (x >>> 7), x | 61)) ^ x;
    return from + (((x ^ (x >>> 14)) >>> 0) / 4294967296) * (to - from);
  };
}

/** Smooth noise, 0 to 1, that repeats after `across` and `along` cells of x and y (a cell is 1 wide) */
export function noise(seed: number, across: number, along = across): (x: number, y: number) => number {
  const random = seeded(seed);
  const grid = Float32Array.from({ length: across * along }, () => random());
  const at = (x: number, y: number): number => grid[(((y % along) + along) % along) * across + (((x % across) + across) % across)] ?? 0;
  return (x, y) => {
    const [x0, y0] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [smooth(0, 1, x - x0), smooth(0, 1, y - y0)];
    return mix(mix(at(x0, y0), at(x0 + 1, y0), fx), mix(at(x0, y0 + 1), at(x0 + 1, y0 + 1), fx), fy);
  };
}
