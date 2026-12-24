// The triangles of a mesh in a tree of boxes, to find the one nearest a point or first hit by a ray. What runs for
// every triangle looked at uses `?? 0` and not at(), which reads every kind of array and so is slow here
import { add, at, cross, dot, normalize, scale, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { triangulate } from './polyfill';

/** A point on a triangle: which triangle, how much of it is each corner's, and how far it is */
export interface Spot {
  tri: number;
  parts: Vec3;
  far: number;
}

export class TriTree {
  /** The corners (loops) of each triangle and the face it is from */
  readonly loops: number[] = [];
  readonly faceOf: number[] = [];
  /** Nine coordinates a triangle */
  private readonly co: Float64Array;
  /** The triangles, those of a box next to each other */
  private readonly order: Int32Array;
  /** Per box: its corners, and the part of the order it holds. A box of more than LEAF has its halves at 2i+1 and 2i+2 */
  private readonly boxes: Float64Array;

  constructor(me: MeshData) {
    for (let f = 0; f < me.faceCount; f++) {
      const ls = triangulate(me, f);
      for (const l of ls) this.loops.push(l);
      for (let i = 0; i < ls.length; i += 3) this.faceOf.push(f);
    }
    const n = this.faceOf.length;
    this.co = new Float64Array(n * 9);
    this.loops.forEach((l, i) => this.co.set(me.vert(at(me.loopVert, l)), i * 3));
    this.order = new Int32Array(n).map((_, i) => i);
    this.boxes = new Float64Array(6 * boxCount(n));
    const middle = new Float64Array(n * 3);
    for (let i = 0; i < n * 9; i++) {
      const m = Math.floor(i / 9) * 3 + (i % 3);
      middle[m] = (middle[m] ?? 0) + (this.co[i] ?? 0);
    }
    if (n) this.build(0, 0, n, middle, 0);
  }

  /** Fills a box and those in it; above is the axis the box around it was halved along, which orders the triangles of a last box */
  private build(box: number, from: number, to: number, middle: Float64Array, above: number): void {
    const b = box * 6;
    this.boxes.fill(Infinity, b, b + 3).fill(-Infinity, b + 3, b + 6);
    for (let i = from; i < to; i++) for (let k = 0; k < 9; k++) {
      const x = this.co[(this.order[i] ?? 0) * 9 + k] ?? 0;
      const lo = b + (k % 3);
      if (x < (this.boxes[lo] ?? 0)) this.boxes[lo] = x;
      if (x > (this.boxes[lo + 3] ?? 0)) this.boxes[lo + 3] = x;
    }
    if (to - from <= LEAF) {
      this.order.subarray(from, to).sort((x, y) => (middle[x * 3 + above] ?? 0) - (middle[y * 3 + above] ?? 0) || x - y);
      return;
    }
    const wide = [0, 1, 2].map((k) => at(this.boxes, b + 3 + k) - at(this.boxes, b + k));
    const axis = wide.indexOf(Math.max(...wide));
    const half = (from + to) >> 1;
    this.halve(from, to - 1, half, middle, axis);
    this.build(box * 2 + 1, from, half, middle, axis);
    this.build(box * 2 + 2, half, to, middle, axis);
  }

  /** Moves the triangles of a part of the order so that those before half come before the others along the axis (Hoare's selection) */
  private halve(from: number, to: number, half: number, middle: Float64Array, axis: number): void {
    const { order } = this;
    while (from < to) {
      const pivot = order[(from + to) >> 1] ?? 0;
      const mid = middle[pivot * 3 + axis] ?? 0;
      /** Below 0 where the triangle comes before the pivot, above 0 where after */
      const side = (tri: number) => (middle[tri * 3 + axis] ?? 0) - mid || tri - pivot;
      let [i, j] = [from, to];
      while (i <= j) {
        while (side(order[i] ?? 0) < 0) i++;
        while (side(order[j] ?? 0) > 0) j--;
        if (i > j) break;
        const x = order[i] ?? 0;
        order[i++] = order[j] ?? 0;
        order[j--] = x;
      }
      if (half <= j) to = j;
      else if (half >= i) from = i;
      else return;
    }
  }

  /** Runs over the triangles in the boxes nearer than what is found: far says how far a box is, take a triangle's distance */
  private search(far: (box: number) => number, take: (tri: number) => number, reach = Infinity): void {
    let best = reach;
    const visit = (box: number, from: number, to: number): void => {
      if (to - from <= LEAF) {
        for (let i = from; i < to; i++) best = Math.min(best, take(this.order[i] ?? 0));
        return;
      }
      const half = (from + to) >> 1;
      const a = far(box * 2 + 1);
      const b = far(box * 2 + 2);
      // The nearer one first
      if (a <= b && a <= best) visit(box * 2 + 1, from, half);
      if (b <= best) visit(box * 2 + 2, half, to);
      if (!(a <= b) && a <= best) visit(box * 2 + 1, from, half);
    };
    if (this.order.length) visit(0, 0, this.order.length);
  }

  /** The nearest point of the triangles, up to so far; of some as near, on the first. The triangle is -1 when there is none */
  nearest(p: Vec3, reach = Infinity): Spot {
    let found: Spot = { tri: -1, parts: [0, 0, 0], far: reach };
    this.search(
      (box) => {
        let d = 0;
        for (let k = 0; k < 3; k++) {
          const x = p[k] ?? 0;
          const away = Math.max((this.boxes[box * 6 + k] ?? 0) - x, 0, x - (this.boxes[box * 6 + 3 + k] ?? 0));
          d += away * away;
        }
        return Math.sqrt(d) - TIE;
      },
      (tri) => {
        const { parts, far } = this.nearestOn(tri, p);
        const tie = Math.abs(far - found.far) <= TIE;
        if (tie ? tri < found.tri : far < found.far) found = { tri, parts, far: Math.min(far, found.far) };
        return far;
      },
      reach
    );
    return found;
  }

  /** Where a point on a triangle is */
  point(tri: number, parts: Vec3): Vec3 {
    const [a, b, c] = this.corners(tri);
    return add(add(scale(a, parts[0]), scale(b, parts[1])), scale(c, parts[2]));
  }
  private corners(tri: number): [Vec3, Vec3, Vec3] {
    const { co } = this;
    const c = (i: number): Vec3 => [co[tri * 9 + i] ?? 0, co[tri * 9 + i + 1] ?? 0, co[tri * 9 + i + 2] ?? 0];
    return [c(0), c(3), c(6)];
  }

  private nearestOn(tri: number, p: Vec3): { parts: Vec3; far: number } {
    const t = this.corners(tri);
    const [a, b, c] = t;
    const n = cross(sub(b, a), sub(c, a));
    const l = dot(n, n);
    /** How much of the point across from a side is the third corner's: twice the triangle on that side, along the normal */
    const part = (u: Vec3, v: Vec3): number => {
      const [ex, ey, ez] = [v[0] - u[0], v[1] - u[1], v[2] - u[2]];
      const [x, y, z] = [p[0] - u[0], p[1] - u[1], p[2] - u[2]];
      return ((ey * z - ez * y) * n[0] + (ez * x - ex * z) * n[1] + (ex * y - ey * x) * n[2]) / l;
    };
    const parts: Vec3 = [part(b, c), part(c, a), part(a, b)];
    if (l > 0 && parts[0] >= 0 && parts[1] >= 0 && parts[2] >= 0) return { parts, far: Math.abs(dot(sub(p, a), n)) / Math.sqrt(l) };
    // On one of its sides
    let side = -1;
    let along = 0;
    let least = Infinity;
    for (let i = 0; i < 3; i++) {
      const [u, v] = [t[i] ?? a, t[(i + 1) % 3] ?? a];
      const [ex, ey, ez] = [v[0] - u[0], v[1] - u[1], v[2] - u[2]];
      const s = Math.max(0, Math.min(1, ((p[0] - u[0]) * ex + (p[1] - u[1]) * ey + (p[2] - u[2]) * ez) / (ex * ex + ey * ey + ez * ez || 1)));
      const [x, y, z] = [p[0] - (u[0] + ex * s), p[1] - (u[1] + ey * s), p[2] - (u[2] + ez * s)];
      const far = Math.sqrt(x * x + y * y + z * z);
      if (far >= least) continue;
      [side, along, least] = [i, s, far];
    }
    if (side < 0) return { parts, far: least };
    const on: Vec3 = [0, 0, 0];
    on[side] = 1 - along;
    on[(side + 1) % 3] = along;
    return { parts: on, far: least };
  }

  /** How far along the line through p a triangle is, ahead (positive) or behind: the nearest; Infinity when there is none */
  along(p: Vec3, way: Vec3): number {
    return this.cast(p, way, -Infinity, Infinity).far;
  }
  /** The first triangle ahead of p, up to so far: -1 when there is none */
  ahead(p: Vec3, way: Vec3, reach: number): { tri: number; far: number } {
    return this.cast(p, way, 0, reach);
  }

  /** The triangle nearest p on the line through it, from so far behind it to so far ahead */
  private cast(p: Vec3, way: Vec3, least: number, most: number): { tri: number; far: number } {
    const found = { tri: -1, far: Infinity };
    this.search(
      (box) => {
        let from = least;
        let to = most;
        for (let k = 0; k < 3; k++) {
          const lo = (this.boxes[box * 6 + k] ?? 0) - TIE;
          const hi = (this.boxes[box * 6 + 3 + k] ?? 0) + TIE;
          const o = p[k] ?? 0;
          const d = way[k] ?? 0;
          if (d === 0) {
            if (o < lo || o > hi) return NaN;
            continue;
          }
          const s = (lo - o) / d;
          const t = (hi - o) / d;
          from = Math.max(from, Math.min(s, t));
          to = Math.min(to, Math.max(s, t));
        }
        return from > to ? NaN : Math.max(from, -to, 0);
      },
      (tri) => {
        const [a, b, c] = this.corners(tri);
        const [e1, e2] = [sub(b, a), sub(c, a)];
        const h = cross(way, e2);
        const det = dot(e1, h);
        if (Math.abs(det) < 1e-14) return Infinity;
        const s = sub(p, a);
        const u = dot(s, h) / det;
        const q = cross(s, e1);
        const v = dot(way, q) / det;
        if (u < -EDGE || v < -EDGE || u + v > 1 + EDGE) return Infinity;
        const t = dot(e2, q) / det;
        if (t < least || t > most) return Infinity;
        if (Math.abs(t) < Math.abs(found.far)) Object.assign(found, { tri, far: t });
        return Math.abs(t);
      }
    );
    return found;
  }

  /** The way a triangle faces */
  normal(tri: number): Vec3 {
    const [a, b, c] = this.corners(tri);
    return normalize(cross(sub(b, a), sub(c, a)));
  }
}

const LEAF = 4;
/** What counts as equally far, and how far beside its edge a triangle is still hit */
const TIE = 1e-6;
const EDGE = 1e-5;
/** The boxes of a tree over n triangles */
const boxCount = (n: number): number => 2 ** (Math.ceil(Math.log2(Math.max(1, n / LEAF))) + 2);
