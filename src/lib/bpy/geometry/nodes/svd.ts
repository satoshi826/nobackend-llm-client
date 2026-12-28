// Matrix SVD: a matrix as a turn, a scale along the axes and another turn
import { at, type Mat4 } from '../../math';
import { each } from '../field';
import type { NodeFn } from '../node';

const AXES = [0, 1, 2];
/** The pairs of axes, in the order they are turned */
const PAIRS = [[1, 0], [2, 0], [2, 1]] as const;
/** Two columns of a 3 by 3 matrix by rows, each made of both: x' = c x - s y and y' = s x + c y */
function turnColumns(m: number[], p: number, q: number, c: number, s: number): void {
  for (let r = 0; r < 9; r += 3) {
    const [x, y] = [at(m, r + p), at(m, r + q)];
    m[r + p] = c * x - s * y;
    m[r + q] = s * x + c * y;
  }
}

/**
 * The singular value decomposition m = u s v^T of the first 3 by 3 numbers of a matrix, u and v by rows, s from the
 * largest to the smallest. Jacobi's method from both sides (Kogbetliantz, 1955): pair of axes after pair of axes, m is
 * turned from the left and from the right so that the two numbers beside its diagonal become 0, until all are
 */
function decomposed(from: Mat4): { u: number[]; s: number[]; v: number[] } {
  const m = AXES.flatMap((r) => AXES.map((c) => at(from, r * 4 + c)));
  const [u, v] = [[1, 0, 0, 0, 1, 0, 0, 0, 1], [1, 0, 0, 0, 1, 0, 0, 0, 1]];
  const small = 1e-15 * Math.max(...m.map(Math.abs));
  for (let round = 0, turned = true; turned && round < 30; round++) {
    turned = false;
    for (const [p, q] of PAIRS) {
      const [a, b, c, d] = [at(m, p * 4), at(m, p * 3 + q), at(m, q * 3 + p), at(m, q * 4)];
      if (Math.max(Math.abs(b), Math.abs(c)) <= small) continue;
      turned = true;
      // Turned by this from the left, the two by two numbers are symmetric
      const even = b === c ? 0 : Math.atan2(c - b, a + d);
      const [cos, sin] = [Math.cos(even), Math.sin(even)];
      const [first, beside, last] = [cos * a + sin * c, cos * b + sin * d, cos * d - sin * b];
      // And then by the smaller of the two angles that make them diagonal, from both sides
      const half = (last - first) / 2;
      const angle = beside ? Math.atan((half < 0 ? -beside : beside) / (Math.abs(half) + Math.hypot(half, beside))) : 0;
      const [x, y] = [Math.cos(angle), Math.sin(angle)];
      turnColumns(m, p, q, x, y);
      turnColumns(v, p, q, x, y);
      const [l, k] = [Math.cos(angle - even), Math.sin(angle - even)];
      turnColumns(u, p, q, l, k);
      for (const r of AXES) {
        const [e, f] = [at(m, p * 3 + r), at(m, q * 3 + r)];
        m[p * 3 + r] = l * e - k * f;
        m[q * 3 + r] = k * e + l * f;
      }
    }
  }
  const sizes = AXES.map((k) => Math.abs(at(m, k * 4)));
  // Largest first, each time in place of the one that stood there
  const order = [...AXES];
  for (const k of AXES) {
    const most = order.indexOf(order.slice(k).reduce((a, b) => (at(sizes, b) > at(sizes, a) ? b : a)));
    [order[k], order[most]] = [at(order, most), at(order, k)];
  }
  const arranged = (w: number[], sign: (k: number) => number): number[] => AXES.flatMap((r) => order.map((k) => at(w, r * 3 + k) * sign(k)));
  return { u: arranged(u, (k) => (at(m, k * 4) < 0 ? -1 : 1)), s: order.map((k) => at(sizes, k)), v: arranged(v, () => 1) };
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
