// Hash Value: the bits of a value of any kind as one whole number, the same as in Blender 5.3
import { each } from '../field';
import { bitsOf, hash2, hash3 } from '../hash';
import type { NodeCall, NodeFn } from '../node';
import { WIDTH } from '../set';

const rot = (x: number, k: number): number => (x << k) | (x >>> (32 - k));
/** What a hash of n whole numbers starts from */
const startOf = (n: number): number => (0xdeadbeef + (n << 2) + 13) | 0;

/** One whole number of four, as lookup3 takes more than three (public domain): it mixes the first three, then goes on with the last */
function hash4(x: number, y: number, z: number, w: number): number {
  const start = startOf(4);
  let [a, b, c] = [(start + x) | 0, (start + y) | 0, (start + z) | 0];
  const step = (to: number, from: number, k: number): number => (to - from) ^ rot(from, k);
  a = step(a, c, 4);
  c = (c + b) | 0;
  b = step(b, a, 6);
  a = (a + c) | 0;
  c = step(c, b, 8);
  b = (b + a) | 0;
  a = step(a, c, 16);
  c = (c + b) | 0;
  b = step(b, a, 19);
  a = (a + c) | 0;
  c = step(c, b, 4);
  b = (b + a) | 0;
  // The last steps are those hash3 ends with, which adds its own start to each
  const last = startOf(3);
  return hash3(a + w - last, b - last, c - last);
}
const hash1 = (x: number): number => hash3(x + startOf(1) - startOf(3), startOf(1) - startOf(3), startOf(1) - startOf(3));

/** A text's number: each byte added to 37 times what came before */
const hashText = (s: string): number => new TextEncoder().encode(s).reduce((h, byte) => (Math.imul(h, 37) + byte) | 0, 0);

const hashNode: NodeFn = (c: NodeCall) => {
  const seed = c.field('Seed');
  if (c.prop('data_type') === 'STRING') {
    const text = hashText(c.text('Value'));
    return { Hash: each('INT', [seed], (get, put) => put(0, hash2(text, get(0)))) };
  }
  const value = c.field('Value');
  const whole = value.t === 'INT';
  const width = WIDTH[value.t];
  return {
    Hash: each('INT', [value, seed], (get, put) => {
      const part = (k: number): number => (whole ? get(0, k) : bitsOf(get(0, k)));
      const four = (from: number, step: number): number => hash4(part(from), part(from + step), part(from + 2 * step), part(from + 3 * step));
      // A matrix is hashed by its columns
      const all = width === 1 ? hash1(part(0)) : width === 3 ? hash3(part(0), part(1), part(2)) : width === 4 ? four(0, 1) : hash4(four(0, 4), four(1, 4), four(2, 4), four(3, 4));
      put(0, hash2(all, get(1)));
    })
  };
};

export const HASH_NODES: Record<string, NodeFn> = { FunctionNodeHashValue: hashNode };
