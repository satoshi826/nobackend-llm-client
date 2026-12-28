// Fills outlines with triangles: a Delaunay triangulation that keeps the outlines' edges, and of its triangles those
// the outlines wind around (the nonzero rule) or in turns inside and out (the even-odd rule), as Blender's CDT solver fills a 2D curve and a letter
import { at } from './math';

export type Vec2 = [number, number];

/**
 * turned: which outlines count as running the other way. Outlines that cross get a point where they do: those follow
 * the outlines' own points, which keep their places
 */
export function fill(loops: Vec2[][], turned: boolean[] = [], evenOdd = false): { points: Vec2[]; tris: [number, number, number][] } {
  const points = loops.flat();
  const own = points.length;
  if (own < 3) return { points, tris: [] };
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1;
  // Points at one place are one point
  const first = new Map<string, number>();
  const same = points.map((p, i) => {
    const key = `${p[0]},${p[1]}`;
    const was = first.get(key);
    if (was === undefined) first.set(key, i);
    return was ?? i;
  });
  const edges: [number, number][] = [];
  let start = 0;
  loops.forEach((l, n) => {
    l.forEach((_, i) => {
      const a = at(same, start + i);
      const b = at(same, start + ((i + 1) % l.length));
      if (a !== b) edges.push(turned[n] ? [b, a] : [a, b]);
    });
    start += l.length;
  });
  const pieces = split(points, edges, size * 1e-7);

  const mesh = new Delaunay(points, size);
  // Few and far between first: one after another along an outline each would turn the edges to all the ones before it
  for (const i of coarseFirst(points.length)) if (i >= own || same[i] === i) mesh.insert(i);
  /** How many more times the outlines run along an edge one way than the other */
  const net = new Map<number, number>();
  for (const [a, b] of pieces) {
    mesh.constrain(a, b);
    net.set(mesh.key(a, b), (net.get(mesh.key(a, b)) ?? 0) + 1);
    net.set(mesh.key(b, a), (net.get(mesh.key(b, a)) ?? 0) - 1);
  }
  mesh.relax();
  return { points, tris: mesh.inside(net, evenOdd ? (wind) => wind % 2 !== 0 : (wind) => wind !== 0) };
}

/** The numbers below n: every so many of them, then those halfway between, and so on */
function coarseFirst(n: number): number[] {
  const order = [0];
  for (let step = 2 ** Math.ceil(Math.log2(n)); step > 1; step /= 2) for (let i = step / 2; i < n; i += step) order.push(i);
  return order;
}

const cross = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const at2 = (points: Vec2[], i: number): Vec2 => {
  const p = points[i];
  if (!p) throw new RangeError(`point ${i} of ${points.length}`);
  return p;
};

/** The edges cut where they cross or pass through a point; the crossings are added to the points */
function split(points: Vec2[], edges: [number, number][], near: number): [number, number][] {
  const cuts = edges.map((): { t: number; i: number }[] => []);
  const low = edges.map(([a, b]) => Math.min(at2(points, a)[0], at2(points, b)[0]));
  const high = edges.map(([a, b]) => Math.max(at2(points, a)[0], at2(points, b)[0]));
  const order = edges.map((_, i) => i).sort((p, q) => at(low, p) - at(low, q));
  /** Notes a point on an edge, and says whether it is one */
  const touches = (e: number, i: number): boolean => {
    const [a, b] = edges[e] ?? [0, 0];
    if (i === a || i === b) return true;
    const [p, q, r] = [at2(points, a), at2(points, b), at2(points, i)];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const t = ((r[0] - p[0]) * (q[0] - p[0]) + (r[1] - p[1]) * (q[1] - p[1])) / (l * l);
    if (t <= 0 || t >= 1 || Math.abs(cross(p, q, r)) > near * l) return false;
    if (!cuts[e]?.some((c) => c.i === i)) cuts[e]?.push({ t, i });
    return true;
  };
  order.forEach((e, k) => {
    const [a, b] = edges[e] ?? [0, 0];
    for (let n = k + 1; n < order.length; n++) {
      const f = at(order, n);
      if (at(low, f) > at(high, e) + near) break;
      const [c, d] = edges[f] ?? [0, 0];
      // Each is asked: a point may be noted on either edge
      const met = [touches(e, c), touches(e, d), touches(f, a), touches(f, b)];
      if (met.includes(true)) continue;
      const [p, q, r, s] = [at2(points, a), at2(points, b), at2(points, c), at2(points, d)];
      const [u, v, w, x] = [cross(p, q, r), cross(p, q, s), cross(r, s, p), cross(r, s, q)];
      if (u * v >= 0 || w * x >= 0) continue;
      const t = w / (w - x);
      const place: Vec2 = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      // Where a third edge has crossed one of them already that point serves: two but for rounding at one place cannot be told apart
      const there = [...(cuts[e] ?? []), ...(cuts[f] ?? [])].find((c) => Math.hypot(at2(points, c.i)[0] - place[0], at2(points, c.i)[1] - place[1]) <= near);
      const i = there?.i ?? points.push(place) - 1;
      if (!cuts[e]?.some((c) => c.i === i)) cuts[e]?.push({ t, i });
      if (!cuts[f]?.some((c) => c.i === i)) cuts[f]?.push({ t: u / (u - v), i });
    }
  });
  return edges.flatMap(([a, b], e) => {
    const way = [a, ...(cuts[e] ?? []).sort((p, q) => p.t - q.t).map((c) => c.i), b];
    return way.slice(1).map((to, i): [number, number] => [at(way, i), to]);
  });
}

/** A triangulation, held as the third corner of the triangle to the left of each edge */
class Delaunay {
  private readonly third = new Map<number, number>();
  /** For each point, one it has an edge to */
  private readonly to: number[] = [];
  private readonly fixed = new Set<number>();
  private last: [number, number];
  private readonly all: Vec2[];
  private readonly n: number;

  constructor(points: Vec2[], size: number) {
    const [x, y] = at2(points, 0);
    const far = size * 1000;
    // Around all the points, three more
    this.n = points.length;
    this.all = [...points, [x - far, y - far], [x + far, y - far], [x, y + far]];
    this.last = [this.n, this.n + 1];
    this.add(this.n, this.n + 1, this.n + 2);
  }

  key(a: number, b: number): number {
    return a * this.all.length + b;
  }
  private add(a: number, b: number, c: number): void {
    for (const [p, q, r] of [[a, b, c], [b, c, a], [c, a, b]] as const) {
      this.third.set(this.key(p, q), r);
      this.to[p] = q;
    }
    this.last = [a, b];
  }
  private drop(a: number, b: number, c: number): void {
    for (const [p, q] of [[a, b], [b, c], [c, a]] as const) this.third.delete(this.key(p, q));
  }
  private left(a: number, b: number): number | undefined {
    return this.third.get(this.key(a, b));
  }
  private side(a: number, b: number, c: number): number {
    return cross(at2(this.all, a), at2(this.all, b), at2(this.all, c));
  }

  insert(p: number): void {
    let [a, b] = this.last;
    for (;;) {
      const c = this.left(a, b);
      if (c === undefined) return;
      if (this.side(b, c, p) < 0) a = c;
      else if (this.side(c, a, p) < 0) b = c;
      else if (this.side(a, b, p) < 0) [a, b] = [b, a];
      else {
        // On an edge, both triangles beside it are cut
        const on = ([[a, b, c], [b, c, a], [c, a, b]] as const).find(([u, v]) => this.side(u, v, p) === 0);
        const across = on && this.left(on[1], on[0]);
        this.drop(a, b, c);
        if (on && across !== undefined) {
          const [u, v, w] = on;
          this.drop(v, u, across);
          for (const [s, t] of [[v, w], [w, u], [u, across], [across, v]] as const) this.add(s, t, p);
          for (const [s, t] of [[v, w], [w, u], [u, across], [across, v]] as const) this.legalize(s, t);
        } else {
          for (const [s, t] of [[a, b], [b, c], [c, a]] as const) this.add(s, t, p);
          for (const [s, t] of [[a, b], [b, c], [c, a]] as const) this.legalize(s, t);
        }
        return;
      }
    }
  }

  /** Turns the edge between two triangles to join their other corners */
  private flip(a: number, b: number, c: number, d: number): void {
    this.drop(a, b, c);
    this.drop(b, a, d);
    this.add(a, d, c);
    this.add(d, b, c);
  }

  /** Turns an edge whose circle holds the point across it, and then those around */
  private legalize(a: number, b: number): void {
    const stack: [number, number][] = [[a, b]];
    for (let e = stack.pop(); e; e = stack.pop()) {
      const [u, v] = e;
      const c = this.left(u, v);
      const d = this.left(v, u);
      if (c === undefined || d === undefined || this.fixed.has(this.key(u, v)) || !this.within(u, v, c, d)) continue;
      this.flip(u, v, c, d);
      stack.push([u, d], [d, v], [v, c], [c, u]);
    }
  }

  private within(a: number, b: number, c: number, d: number): boolean {
    const o = at2(this.all, d);
    const [p, q, r] = [a, b, c].map((i) => {
      const x = at2(this.all, i)[0] - o[0];
      const y = at2(this.all, i)[1] - o[1];
      return { x, y, l: x * x + y * y };
    });
    if (!p || !q || !r) return false;
    const [pq, qr, rp] = [p.x * q.y - q.x * p.y, q.x * r.y - r.x * q.y, r.x * p.y - p.x * r.y];
    // Four points on a circle, but for rounding, may stay as they are
    return p.l * qr + q.l * rp + r.l * pq > 1e-12 * (p.l * Math.abs(qr) + q.l * Math.abs(rp) + r.l * Math.abs(pq));
  }

  /** Makes a line between two points an edge, turning those it crosses */
  constrain(a: number, b: number): void {
    this.fixed.add(this.key(a, b)).add(this.key(b, a));
    if (this.left(a, b) !== undefined) return;
    // The triangle at a that the line leaves through
    let u = at(this.to, a);
    let v = this.left(a, u);
    for (let i = 0; v !== undefined && !(this.side(a, b, u) < 0 && this.side(a, b, v) > 0) && i < this.all.length; i++) {
      u = v;
      v = this.left(a, u);
    }
    if (v === undefined) return;
    const crossed: [number, number][] = [];
    while (u !== b && v !== b) {
      crossed.push([u, v]);
      const w = this.left(v, u);
      if (w === undefined) return;
      if (w === b) break;
      if (this.side(a, b, w) > 0) v = w;
      else u = w;
    }
    for (let e = crossed.shift(), turns = 0; e && turns < 1e5; e = crossed.shift(), turns++) {
      const [p, q] = e;
      const c = this.left(p, q);
      const d = this.left(q, p);
      if (c === undefined || d === undefined) continue;
      if (!(this.side(d, c, p) * this.side(d, c, q) < 0 && this.side(p, q, c) > 0)) {
        crossed.push(e);
        continue;
      }
      this.flip(p, q, c, d);
      if (c !== a && c !== b && d !== a && d !== b && this.side(a, b, c) * this.side(a, b, d) < 0) crossed.push(this.side(a, b, c) < 0 ? [c, d] : [d, c]);
    }
  }

  /** Makes it Delaunay again around the edges that were kept */
  relax(): void {
    for (const k of Array.from(this.third.keys())) this.legalize(Math.floor(k / this.all.length), k % this.all.length);
  }

  /** The triangles the outlines wind around */
  inside(net: Map<number, number>, takes: (wind: number) => boolean): [number, number, number][] {
    const tris: [number, number, number][] = [];
    const seen = new Set<number>();
    const stack: { a: number; b: number; wind: number }[] = [{ a: this.n + 1, b: this.n, wind: 0 }];
    // From the outside in: the first is beside the outermost edge, whose far side has no triangle
    const outer = this.left(this.n, this.n + 1);
    if (outer !== undefined) stack.push({ a: this.n, b: this.n + 1, wind: 0 });
    for (let e = stack.pop(); e; e = stack.pop()) {
      const { a, b, wind } = e;
      const c = this.left(a, b);
      if (c === undefined || seen.has(this.key(a, b))) continue;
      for (const [p, q] of [[a, b], [b, c], [c, a]] as const) {
        seen.add(this.key(p, q));
        stack.push({ a: q, b: p, wind: wind - (net.get(this.key(p, q)) ?? 0) });
      }
      if (takes(wind)) tris.push([a, b, c]);
    }
    return tris;
  }
}
