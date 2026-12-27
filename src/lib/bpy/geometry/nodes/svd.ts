// Matrix SVD: a matrix as a turn, a scale along the axes and another turn, by Jacobi's method from both sides. Which of
// the two turns takes a mirroring is as the method ends with, and as in Blender. Where two scales are equal the turns are
// not settled: rounding decides, here and in Blender, and each may give others
import { at, type Mat4 } from '../../math';
import { each } from '../field';
import type { NodeFn } from '../node';

type Turn = { c: number; s: number };
/** Below this share of the largest number on the diagonal another counts as zero, for numbers of 32 bits */
const SMALL = 2 ** -22;
const LEAST = 2 ** -126;

/** Turns two rows of a 3 by 3 matrix */
function rows(m: number[], p: number, q: number, { c, s }: Turn): void {
  for (let k = 0; k < 3; k++) {
    const [x, y] = [at(m, p * 3 + k), at(m, q * 3 + k)];
    m[p * 3 + k] = c * x + s * y;
    m[q * 3 + k] = c * y - s * x;
  }
}
function columns(m: number[], p: number, q: number, { c, s }: Turn): void {
  for (let k = 0; k < 3; k++) {
    const [x, y] = [at(m, k * 3 + p), at(m, k * 3 + q)];
    m[k * 3 + p] = c * x - s * y;
    m[k * 3 + q] = c * y + s * x;
  }
}
/** The turns from the left and from the right that leave nothing beside the diagonal of a 2 by 2 matrix */
function turns(a: number, b: number, c: number, d: number): [Turn, Turn] {
  // First one that makes it symmetric
  const apart = c - b;
  const size = Math.hypot(a + d, apart);
  const even: Turn = Math.abs(apart) < LEAST ? { c: 1, s: 0 } : { c: ((a + d) / size) * Math.sign(apart), s: Math.abs(apart) / size };
  const [x, y, z] = [even.c * a + even.s * c, even.c * b + even.s * d, even.c * d - even.s * b];
  if (2 * Math.abs(y) < LEAST) return [even, { c: 1, s: 0 }];
  const tau = (x - z) / (2 * Math.abs(y));
  const t = tau > 0 ? 1 / (tau + Math.hypot(tau, 1)) : 1 / (tau - Math.hypot(tau, 1));
  const n = 1 / Math.hypot(t, 1);
  const right = { c: n, s: -t * Math.sign(y) * n };
  return [{ c: even.c * right.c + even.s * right.s, s: even.s * right.c - even.c * right.s }, right];
}

function decomposed(m: Mat4): { u: number[]; s: number[]; v: number[] } {
  const unit = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const [u, v] = [[...unit], [...unit]];
  const own = [0, 1, 2, 4, 5, 6, 8, 9, 10].map((i) => at(m, i));
  const scale = Math.max(...own.map(Math.abs)) || 1;
  const w = own.map((x) => x / scale);
  const diagonal = (): number => Math.max(...[0, 4, 8].map((i) => Math.abs(at(w, i))));
  let largest = diagonal();
  for (let done = false, round = 0; !done && round < 50; round++) {
    done = true;
    for (const [p, q] of [[1, 0], [2, 0], [2, 1]] as const) {
      const limit = Math.max(LEAST, SMALL * largest);
      if (Math.abs(at(w, p * 3 + q)) <= limit && Math.abs(at(w, q * 3 + p)) <= limit) continue;
      done = false;
      const [left, right] = turns(at(w, p * 4), at(w, p * 3 + q), at(w, q * 3 + p), at(w, q * 4));
      rows(w, p, q, left);
      columns(u, p, q, { c: left.c, s: -left.s });
      columns(w, p, q, right);
      columns(v, p, q, right);
      largest = Math.max(largest, Math.abs(at(w, p * 4)), Math.abs(at(w, q * 4)));
    }
  }
  const s = [0, 1, 2].map((i) => Math.abs(at(w, i * 4)) * scale);
  for (let i = 0; i < 3; i++) if (at(w, i * 4) < 0) for (let k = 0; k < 3; k++) u[k * 3 + i] = -at(u, k * 3 + i);
  // The largest first
  for (let i = 0; i < 3; i++) {
    const most = s.indexOf(Math.max(...s.slice(i)), i);
    if (!at(s, most) || most === i) continue;
    [s[i], s[most]] = [at(s, most), at(s, i)];
    for (const x of [u, v]) for (let k = 0; k < 3; k++) [x[k * 3 + i], x[k * 3 + most]] = [at(x, k * 3 + most), at(x, k * 3 + i)];
  }
  return { u, s, v };
}

export const SVD_NODES: Record<string, NodeFn> = {
  FunctionNodeMatrixSVD: (c) => {
    const all = (which: 'u' | 'v') =>
      each('MATRIX', [c.field('Matrix')], (get, put) => {
        const x = decomposed(Array.from({ length: 16 }, (_, k) => get(0, k)))[which];
        for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) put(r * 4 + k, at(x, r * 3 + k));
        put(15, 1);
      });
    return { U: all('u'), S: each('VECTOR', [c.field('Matrix')], (get, put) => decomposed(Array.from({ length: 16 }, (_, k) => get(0, k))).s.forEach((x, k) => put(k, x))), V: all('v') };
  }
};
