// The triangles of a mesh in a tree of boxes, to find the one nearest a point or first hit by a ray. What runs for
// every triangle looked at uses `?? 0` and not at(), which reads every kind of array and so is slow here
import { at, cross, dot, normalize, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { triangulate } from './polyfill';

/** A point on a triangle: which triangle, and how much of it is each corner's */
export interface Spot {
  tri: number;
  parts: Vec3;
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
      this.loops.push(...ls);
      for (let i = 0; i < ls.length; i += 3) this.faceOf.push(f);
    }
    const n = this.faceOf.length;
    this.co = Float64Array.from(this.loops.flatMap((l) => me.vert(at(me.loopVert, l))));
    this.order = Int32Array.from({ length: n }, (_, i) => i);
    this.boxes = new Float64Array(6 * boxCount(n));
    const middle = Float64Array.from({ length: n * 3 }, (_, i) => {
      const [t, k] = [Math.floor(i / 3) * 9, i % 3];
      return at(this.co, t + k) + at(this.co, t + 3 + k) + at(this.co, t + 6 + k);
    });
    if (n) this.build(0, 0, n, middle);
  }

  private build(box: number, from: number, to: number, middle: Float64Array): void {
    const b = box * 6;
    this.boxes.fill(Infinity, b, b + 3).fill(-Infinity, b + 3, b + 6);
    for (let i = from; i < to; i++) for (let k = 0; k < 9; k++) {
      const x = this.co[(this.order[i] ?? 0) * 9 + k] ?? 0;
      const lo = b + (k % 3);
      if (x < (this.boxes[lo] ?? 0)) this.boxes[lo] = x;
      if (x > (this.boxes[lo + 3] ?? 0)) this.boxes[lo + 3] = x;
    }
    if (to - from <= LEAF) return;
    const wide = [0, 1, 2].map((k) => at(this.boxes, b + 3 + k) - at(this.boxes, b + k));
    const axis = wide.indexOf(Math.max(...wide));
    this.order.subarray(from, to).sort((x, y) => (middle[x * 3 + axis] ?? 0) - (middle[y * 3 + axis] ?? 0) || x - y);
    const half = (from + to) >> 1;
    this.build(box * 2 + 1, from, half, middle);
    this.build(box * 2 + 2, half, to, middle);
  }

  /** Runs over the triangles in the boxes nearer than what is found: far says how far a box is, take a triangle's distance */
  private search(far: (box: number) => number, take: (tri: number) => number): void {
    let best = Infinity;
    const visit = (box: number, from: number, to: number): void => {
      if (to - from <= LEAF) {
        for (let i = from; i < to; i++) best = Math.min(best, take(this.order[i] ?? 0));
        return;
      }
      const half = (from + to) >> 1;
      const [a, b] = [box * 2 + 1, box * 2 + 2];
      const [da, db] = [far(a), far(b)];
      const first = () => da <= best && visit(a, from, half);
      const second = () => db <= best && visit(b, half, to);
      if (da <= db) {
        first();
        second();
      } else {
        second();
        first();
      }
    };
    if (this.order.length) visit(0, 0, this.order.length);
  }

  /** The nearest point of the triangles; of some as near, on the first */
  nearest(p: Vec3): Spot {
    let found: Spot = { tri: -1, parts: [0, 0, 0] };
    let least = Infinity;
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
        const tie = Math.abs(far - least) <= TIE;
        if (tie ? tri < found.tri : far < least) found = { tri, parts };
        least = Math.min(least, far);
        return far;
      }
    );
    return found;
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
    const parts: Vec3 = [dot(cross(sub(c, b), sub(p, b)), n) / l, dot(cross(sub(a, c), sub(p, c)), n) / l, dot(cross(sub(b, a), sub(p, a)), n) / l];
    if (l > 0 && parts.every((x) => x >= 0)) return { parts, far: Math.abs(dot(sub(p, a), n)) / Math.sqrt(l) };
    // On one of its sides
    let best = { parts, far: Infinity };
    for (const i of [0, 1, 2]) {
      const [u, v] = [t[i] ?? a, t[(i + 1) % 3] ?? a];
      const e = sub(v, u);
      const s = Math.max(0, Math.min(1, dot(sub(p, u), e) / (dot(e, e) || 1)));
      const away = sub(p, [u[0] + e[0] * s, u[1] + e[1] * s, u[2] + e[2] * s]);
      const far = Math.sqrt(dot(away, away));
      if (far >= best.far) continue;
      const on: Vec3 = [0, 0, 0];
      on[i] = 1 - s;
      on[(i + 1) % 3] = s;
      best = { parts: on, far };
    }
    return best;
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
        let [from, to] = [least, most];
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
