// Faces cut into triangles as Blender cuts them (the exporter, the Triangulate modifier, the Boolean's input)
import { at, type Vec3 } from './math';
import type { MeshData } from './mesh';

/**
 * The triangles of a face: a quad split from its first corner, or from its second when that split would fold it (its
 * two triangles facing apart, as Blender's is_quad_flip_v3_first_third_fast finds); other n-gons by ear clipping
 */
export function triangulate(me: MeshData, f: number): number[] {
  const n = at(me.loopTotal, f);
  const s = at(me.loopStart, f);
  if (n === 3) return [s, s + 1, s + 2];
  if (n === 4) {
    const [a, b, c, d] = me.faceVerts(f).map((v) => me.vert(v));
    if (a && b && c && d) {
      const d13 = sub3(c, a);
      if (dot3(crossV(sub3(b, a), d13), crossV(sub3(d, a), d13)) > 0) return [s, s + 1, s + 3, s + 1, s + 2, s + 3];
    }
    return [s, s + 1, s + 2, s, s + 2, s + 3];
  }
  return earClip(me, f).map((i) => s + i);
}

/**
 * Blender's polyfill (BLI_polyfill_calc) in the face's plane: from the first corner, the next ear is cut, and the
 * search goes on from the corner after the next; an ear is a convex corner whose triangle holds no reflex corner,
 * not even on its edges. The last three corners make the last triangle, in their order
 */
const sub3 = (a: Vec3, b: Vec3): Vec3 => [Math.fround(a[0] - b[0]), Math.fround(a[1] - b[1]), Math.fround(a[2] - b[2])];
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function earClip(me: MeshData, f: number): number[] {
  const vs = me.faceVerts(f).map((v) => me.vert(v));
  const n = vs.length;
  const nrm = me.faceNormal(f);
  // Two axes in the plane, so that the face runs counter-clockwise
  const helper: Vec3 = Math.abs(nrm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(crossV(helper, nrm));
  const w = crossV(nrm, u);
  const p = vs.map((v) => [v[0] * u[0] + v[1] * u[1] + v[2] * u[2], v[0] * w[0] + v[1] * w[1] + v[2] * w[2]]);
  const prev = Array.from({ length: n }, (_, i) => (i + n - 1) % n);
  const next = Array.from({ length: n }, (_, i) => (i + 1) % n);
  const area = (a: number, b: number, c: number) => {
    const A = p[a] ?? [0, 0], B = p[b] ?? [0, 0], C = p[c] ?? [0, 0];
    return (at(B, 0) - at(A, 0)) * (at(C, 1) - at(A, 1)) - (at(C, 0) - at(A, 0)) * (at(B, 1) - at(A, 1));
  };
  const sign = (i: number) => {
    const a = area(at(prev, i), i, at(next, i));
    return a > 1e-12 ? 1 : a < -1e-12 ? -1 : 0;
  };
  const isEar = (i: number, alive: Set<number>) => {
    if (sign(i) !== 1) return false;
    const a = at(prev, i), c = at(next, i);
    for (const q of alive) {
      if (q === a || q === i || q === c || sign(q) !== -1) continue;
      if (area(a, i, q) >= 0 && area(i, c, q) >= 0 && area(c, a, q) >= 0) return false;
    }
    return true;
  };
  const alive = new Set(Array.from({ length: n }, (_, i) => i));
  const out: number[] = [];
  let head = 0;
  let init = 0;
  while (alive.size > 3) {
    let ear = init;
    let k = init;
    for (let t = 0; t < alive.size; t++) {
      if (isEar(k, alive)) {
        ear = k;
        break;
      }
      k = at(next, k);
    }
    const a = at(prev, ear), c = at(next, ear);
    out.push(a, ear, c);
    init = at(next, c);
    next[a] = c;
    prev[c] = a;
    alive.delete(ear);
    if (head === ear) head = c;
  }
  const a = head, b = at(next, a), c = at(next, b);
  out.push(a, b, c);
  return out;
}

const crossV = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

