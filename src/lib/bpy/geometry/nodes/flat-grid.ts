// The triangles of a UV map in a grid of cells, to find the one a place on the map is in
import { at, f32, type Vec3 } from '../../math';

/** How far beside a triangle, as a part of it, a place still counts as on its edge */
const EDGE = 1e-5;

export class FlatGrid {
  private readonly uv: ArrayLike<number>;
  private readonly side: number;
  private readonly low: number[];
  private readonly step: number[];
  /** The triangles of cell i are those from starts[i] to starts[i + 1] */
  private readonly starts: Int32Array;
  private readonly tris: Int32Array;

  /** uv: two numbers for each corner of each triangle in a row */
  constructor(uv: ArrayLike<number>) {
    this.uv = uv;
    const count = uv.length / 6;
    this.side = Math.max(1, Math.ceil(Math.sqrt(count)));
    const [low, high] = [[Infinity, Infinity], [-Infinity, -Infinity]];
    for (let i = 0; i < uv.length; i++) {
      low[i % 2] = Math.min(at(low, i % 2), at(uv, i));
      high[i % 2] = Math.max(at(high, i % 2), at(uv, i));
    }
    this.low = low;
    this.step = low.map((x, k) => (at(high, k) - x) / this.side || 1);
    const { side } = this;
    this.starts = new Int32Array(side * side + 1);
    const over = (take: (cell: number, tri: number) => void): void => {
      for (let tri = 0; tri < count; tri++) {
        const [[u0, u1], [v0, v1]] = [this.span(tri, 0), this.span(tri, 1)];
        for (let v = v0; v <= v1; v++) for (let u = u0; u <= u1; u++) take(v * side + u, tri);
      }
    };
    over((cell) => (this.starts[cell + 1] = at(this.starts, cell + 1) + 1));
    for (let i = 0; i < side * side; i++) this.starts[i + 1] = at(this.starts, i + 1) + at(this.starts, i);
    const next = this.starts.slice();
    this.tris = new Int32Array(at(this.starts, side * side));
    over((cell, tri) => {
      this.tris[at(next, cell)] = tri;
      next[cell] = at(next, cell) + 1;
    });
  }

  private cell(x: number, k: number): number {
    return Math.min(this.side - 1, Math.max(0, Math.floor((x - at(this.low, k)) / at(this.step, k))));
  }
  /** The first and the last cell of a triangle along an axis, a little wider for the places just beside it */
  private span(tri: number, k: number): [number, number] {
    const [a, b, c] = [at(this.uv, tri * 6 + k), at(this.uv, tri * 6 + 2 + k), at(this.uv, tri * 6 + 4 + k)];
    const [low, high] = [Math.min(a, b, c), Math.max(a, b, c)];
    const room = (high - low) * 2 * EDGE;
    return [this.cell(low - room, k), this.cell(high + room, k)];
  }

  /** The triangle a place is in and how much of it is each corner's; on the edge of several, the one it is deepest in, or
   * the last. None where it is within more than one, or in none */
  find(u: number, v: number): { tri: number; parts: Vec3 } | undefined {
    if (!this.tris.length) return undefined;
    const cell = this.cell(v, 1) * this.side + this.cell(u, 0);
    let best: { tri: number; parts: Vec3 } | undefined;
    let depth = -EDGE;
    let within = 0;
    for (let i = at(this.starts, cell); i < at(this.starts, cell + 1); i++) {
      const tri = at(this.tris, i);
      const parts = this.partsAt(tri, u, v);
      const least = parts ? f32(Math.min(...parts)) : -Infinity;
      if (!parts || !(least > -EDGE)) continue;
      if (least > EDGE && ++within > 1) return undefined;
      if (least < depth) continue;
      depth = least;
      best = { tri, parts };
    }
    return best;
  }

  private partsAt(tri: number, u: number, v: number): Vec3 | undefined {
    const c = (i: number): number => this.uv[tri * 6 + i] ?? 0;
    const area = (c(2) - c(0)) * (c(5) - c(1)) - (c(4) - c(0)) * (c(3) - c(1));
    if (area === 0) return undefined;
    const a = ((c(2) - u) * (c(5) - v) - (c(4) - u) * (c(3) - v)) / area;
    const b = ((c(4) - u) * (c(1) - v) - (c(0) - u) * (c(5) - v)) / area;
    return [a, b, 1 - a - b];
  }
}
