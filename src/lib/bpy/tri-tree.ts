// The triangles of a mesh in a tree of boxes, to find the one nearest a point or first hit by a ray. What runs for
// every triangle looked at uses `?? 0` and not at(), which reads every kind of array and so is slow here
import { add, at, cross, normalize, scale, sub, type Vec3 } from './math';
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
  /** Where cast keeps the boxes it has still to look into: three numbers each, and how far each is. No more than one a level wait, and the last two */
  private readonly waiting = new Int32Array(3 * 64);
  private readonly distance = new Float64Array(64);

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
  private search(far: (box: number) => number, take: (tri: number) => number, reach: number): void {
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

  /**
   * The nearest point of the triangles, up to so far; of some as near, on the first. The triangle is -1 when there is
   * none. on: which point of a triangle counts, not nearer than its nearest: gives how far it is, Infinity for none, and
   * puts how much of it is each corner's into parts
   */
  nearest(p: Vec3, reach = Infinity, on = (tri: number, parts: Vec3): number => this.nearestOn(tri, p, parts)): Spot {
    const { boxes, co } = this;
    const [x, y, z] = p;
    /** How far p is from the box around a triangle, squared */
    const around = (tri: number): number => {
      let d = 0;
      for (let k = 0; k < 3; k++) {
        const a = co[tri * 9 + k] ?? 0;
        const b = co[tri * 9 + k + 3] ?? 0;
        const c = co[tri * 9 + k + 6] ?? 0;
        const q = k === 0 ? x : k === 1 ? y : z;
        const away = Math.max(Math.min(a, b, c) - q, 0, q - Math.max(a, b, c));
        d += away * away;
      }
      return d;
    };
    const found: Spot = { tri: -1, parts: [0, 0, 0], far: reach };
    let parts: Vec3 = [0, 0, 0];
    this.search(
      (box) => {
        const b = box * 6;
        const dx = Math.max((boxes[b] ?? 0) - x, 0, x - (boxes[b + 3] ?? 0));
        const dy = Math.max((boxes[b + 1] ?? 0) - y, 0, y - (boxes[b + 4] ?? 0));
        const dz = Math.max((boxes[b + 2] ?? 0) - z, 0, z - (boxes[b + 5] ?? 0));
        return Math.sqrt(dx * dx + dy * dy + dz * dz) - TIE;
      },
      (tri) => {
        if (around(tri) > (found.far + 2 * TIE) ** 2) return Infinity;
        const far = on(tri, parts);
        if (Math.abs(far - found.far) <= TIE ? tri < found.tri : far < found.far) {
          found.tri = tri;
          [found.parts, parts] = [parts, found.parts];
          if (far < found.far) found.far = far;
        }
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
  corners(tri: number): [Vec3, Vec3, Vec3] {
    const { co } = this;
    const c = (i: number): Vec3 => [co[tri * 9 + i] ?? 0, co[tri * 9 + i + 1] ?? 0, co[tri * 9 + i + 2] ?? 0];
    return [c(0), c(3), c(6)];
  }

  /** How far a triangle is from p; puts how much of its nearest point is each corner's into parts */
  nearestOn(tri: number, [px, py, pz]: Vec3, parts: Vec3): number {
    const { co } = this;
    const a = tri * 9;
    const [ax, ay, az] = [co[a] ?? 0, co[a + 1] ?? 0, co[a + 2] ?? 0];
    const [ux, uy, uz] = [(co[a + 3] ?? 0) - ax, (co[a + 4] ?? 0) - ay, (co[a + 5] ?? 0) - az];
    const [vx, vy, vz] = [(co[a + 6] ?? 0) - ax, (co[a + 7] ?? 0) - ay, (co[a + 8] ?? 0) - az];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const l = nx * nx + ny * ny + nz * nz;
    let inside = l > 0;
    let side = -1;
    let along = 0;
    let least = Infinity;
    for (let i = 0; i < 3; i++) {
      const u = a + i * 3;
      const v = a + ((i + 1) % 3) * 3;
      const ex = (co[v] ?? 0) - (co[u] ?? 0);
      const ey = (co[v + 1] ?? 0) - (co[u + 1] ?? 0);
      const ez = (co[v + 2] ?? 0) - (co[u + 2] ?? 0);
      const x = px - (co[u] ?? 0);
      const y = py - (co[u + 1] ?? 0);
      const z = pz - (co[u + 2] ?? 0);
      // Twice the triangle of this side and the point, along the normal: how much of it is the corner's across
      const part = (parts[(i + 2) % 3] = ((ey * z - ez * y) * nx + (ez * x - ex * z) * ny + (ex * y - ey * x) * nz) / l);
      if (!(part >= 0)) inside = false;
      const s = Math.max(0, Math.min(1, (x * ex + y * ey + z * ez) / (ex * ex + ey * ey + ez * ez || 1)));
      const dx = px - ((co[u] ?? 0) + ex * s);
      const dy = py - ((co[u + 1] ?? 0) + ey * s);
      const dz = pz - ((co[u + 2] ?? 0) + ez * s);
      const far = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (far >= least) continue;
      side = i;
      along = s;
      least = far;
    }
    if (inside) return Math.abs((px - ax) * nx + (py - ay) * ny + (pz - az) * nz) / Math.sqrt(l);
    if (side < 0) return least;
    parts[side] = 1 - along;
    parts[(side + 1) % 3] = along;
    parts[(side + 2) % 3] = 0;
    return least;
  }

  /** How far along the line through p a triangle is, ahead (positive) or behind: the nearest; Infinity when there is none */
  along(p: Vec3, way: Vec3): number {
    return this.cast(p, way, -Infinity, Infinity).far;
  }
  /** The first triangle ahead of p, up to so far: -1 when there is none */
  ahead(p: Vec3, way: Vec3, reach: number): { tri: number; far: number } {
    return this.cast(p, way, 0, reach);
  }

  /** The triangle nearest p on the line through it, from so far behind it to so far ahead. Bakes cast a ray a pixel: nothing here makes an array */
  private cast(p: Vec3, way: Vec3, least: number, most: number): { tri: number; far: number } {
    const { boxes, co, order } = this;
    const [ox, oy, oz] = p;
    const [dx, dy, dz] = way;
    const [ix, iy, iz] = [1 / dx, 1 / dy, 1 / dz];
    // Where a box has the sides that the line meets first, and what to take from those and from the ones met last: they lie a little out. Without a comparison, whose outcome the processor could not foresee, a box takes half the time
    const x0 = ix < 0 ? 3 : 0;
    const y0 = iy < 0 ? 4 : 1;
    const z0 = iz < 0 ? 5 : 2;
    const ex = ix < 0 ? ox - TIE : ox + TIE;
    const ey = iy < 0 ? oy - TIE : oy + TIE;
    const ez = iz < 0 ? oz - TIE : oz + TIE;
    const fx = ix < 0 ? ox + TIE : ox - TIE;
    const fy = iy < 0 ? oy + TIE : oy - TIE;
    const fz = iz < 0 ? oz + TIE : oz - TIE;
    let hit = -1;
    let along = Infinity;
    /** The boxes still to look into, the next one last */
    const { waiting, distance } = this;
    let n = 0;
    if (order.length) {
      waiting[0] = 0;
      waiting[1] = 0;
      waiting[2] = order.length;
      distance[n++] = 0;
    }
    while (n) {
      if ((distance[--n] ?? 0) > Math.abs(along)) continue;
      const box = waiting[n * 3] ?? 0;
      const from = waiting[n * 3 + 1] ?? 0;
      const to = waiting[n * 3 + 2] ?? 0;
      if (to - from > LEAF) {
        const half = (from + to) >> 1;
        // How far along the line each half is; -1 when the line misses it. A line along a side of the boxes gives Infinity, which leaves out those it is beside
        let a = -1;
        let b = -1;
        for (let c = box * 12 + 6; c <= box * 12 + 12; c += 6) {
          const near = Math.max(least, ((boxes[c + x0] ?? 0) - ex) * ix, ((boxes[c + y0] ?? 0) - ey) * iy, ((boxes[c + z0] ?? 0) - ez) * iz);
          const end = Math.min(most, ((boxes[c + 3 - x0] ?? 0) - fx) * ix, ((boxes[c + 5 - y0] ?? 0) - fy) * iy, ((boxes[c + 7 - z0] ?? 0) - fz) * iz);
          const away = near > end ? -1 : near > 0 ? near : end < 0 ? -end : 0;
          if (c === box * 12 + 6) a = away;
          else b = away;
        }
        // The nearer one last, to be looked into first
        const left = b < 0 || a <= b;
        for (let k = 0; k < 2; k++) {
          const first = (k === 0) !== left;
          const away = first ? a : b;
          if (away < 0) continue;
          waiting[n * 3] = box * 2 + (first ? 1 : 2);
          waiting[n * 3 + 1] = first ? from : half;
          waiting[n * 3 + 2] = first ? half : to;
          distance[n++] = away;
        }
        continue;
      }
      for (let i = from; i < to; i++) {
        const tri = order[i] ?? 0;
        const c = tri * 9;
        const ax = co[c] ?? 0;
        const ay = co[c + 1] ?? 0;
        const az = co[c + 2] ?? 0;
        const ux = (co[c + 3] ?? 0) - ax;
        const uy = (co[c + 4] ?? 0) - ay;
        const uz = (co[c + 5] ?? 0) - az;
        const vx = (co[c + 6] ?? 0) - ax;
        const vy = (co[c + 7] ?? 0) - ay;
        const vz = (co[c + 8] ?? 0) - az;
        const hx = dy * vz - dz * vy;
        const hy = dz * vx - dx * vz;
        const hz = dx * vy - dy * vx;
        const det = ux * hx + uy * hy + uz * hz;
        if (Math.abs(det) < 1e-14) continue;
        const sx = ox - ax;
        const sy = oy - ay;
        const sz = oz - az;
        const u = (sx * hx + sy * hy + sz * hz) / det;
        if (u < -EDGE || u > 1 + EDGE) continue;
        const qx = sy * uz - sz * uy;
        const qy = sz * ux - sx * uz;
        const qz = sx * uy - sy * ux;
        const v = (dx * qx + dy * qy + dz * qz) / det;
        if (v < -EDGE || u + v > 1 + EDGE) continue;
        const t = (vx * qx + vy * qy + vz * qz) / det;
        if (t < least || t > most || Math.abs(t) >= Math.abs(along)) continue;
        hit = tri;
        along = t;
      }
    }
    return { tri: hit, far: along };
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
