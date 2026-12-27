// UV unwrap, our own: the selected faces, cut along their seams, each piece rolled out flat with its angles kept as well
// as they can be (a least-squares conformal map), at the mesh's own scale, and packed. A piece that does not lie flat, as
// one without a border, is cut into patches as smart_project cuts them.
import { isSeam } from './attributes';
import { at, cross, dot, length, normalize, sub, type Vec3 } from './math';
import { edgeKey, type MeshData } from './mesh';
import { layOut, type FlatIsland } from './uv-pack';
import { newell, patches, projected } from './uv-smart';

/** Two numbers for each of a piece's points */
type Flat = Float64Array;
/** A triangle of a piece: its points, and how each one's place counts in what is left of a map that keeps its angles */
interface Triangle {
  points: [number, number, number];
  weights: [number, number, number, number, number, number];
}

/** Gives the selected faces UVs; tells how many pieces did not lie flat and were cut */
export function unwrap(me: MeshData, margin: number): number {
  const faces = Array.from({ length: me.faceCount }, (_, f) => f).filter((f) => !me.select || me.select.face[f]);
  const { pieces, point } = cutAtSeams(me, faces);
  let cut = 0;
  const flat = pieces.flatMap((piece): FlatIsland[] => {
    const made = rollOut(me, piece, point);
    if (made) return [made];
    cut++;
    return patches(me, piece, CUT_ANGLE);
  });
  layOut(me, flat, margin);
  return cut;
}
const CUT_ANGLE = (66 * Math.PI) / 180;

/** The faces that hang together other than across seams, and for each corner the first corner of the point it is at: a vertex on a seam is a point on each side */
function cutAtSeams(me: MeshData, faces: number[]): { pieces: number[][]; point: (corner: number) => number } {
  const seams = me.attributes.find(isSeam)?.v;
  const marked = new Set<number>();
  seams?.forEach((s, e) => s && marked.add(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1))));
  // Along each edge, the corner at the start of its side of each face, and the one after
  const sides = new Map<number, { face: number; from: number; to: number }[]>();
  for (const face of faces) {
    const [start, n] = [at(me.loopStart, face), at(me.loopTotal, face)];
    for (let i = 0; i < n; i++) {
      const [from, to] = [start + i, start + ((i + 1) % n)];
      const key = edgeKey(at(me.loopVert, from), at(me.loopVert, to));
      const have = sides.get(key);
      if (have) have.push({ face, from, to });
      else sides.set(key, [{ face, from, to }]);
    }
  }
  const [points, whole] = [new Joined(me.loopCount), new Joined(me.faceCount)];
  for (const [key, [one, other, more]] of sides) {
    // Two faces that run an edge the same way look to opposite sides
    if (!one || !other || more || marked.has(key) || me.loopVert[one.from] !== me.loopVert[other.to]) continue;
    points.join(one.from, other.to);
    points.join(one.to, other.from);
    whole.join(one.face, other.face);
  }
  const pieces = new Map<number, number[]>();
  for (const f of faces) {
    const first = whole.first(f);
    const piece = pieces.get(first);
    if (piece) piece.push(f);
    else pieces.set(first, [f]);
  }
  return { pieces: [...pieces.values()], point: (corner) => points.first(corner) };
}

/** Numbers put together: each is known by the first of those it is with */
class Joined {
  private readonly up: Int32Array;
  constructor(n: number) {
    this.up = Int32Array.from({ length: n }, (_, i) => i);
  }
  first(i: number): number {
    let x = i;
    while (at(this.up, x) !== x) x = this.up[x] = at(this.up, at(this.up, x));
    return x;
  }
  join(a: number, b: number): void {
    const [x, y] = [this.first(a), this.first(b)];
    this.up[Math.max(x, y)] = Math.min(x, y);
  }
}

/** A piece laid flat, or nothing for one without a border or without area, and for a ring or the like that would lie on itself */
function rollOut(me: MeshData, faces: number[], point: (corner: number) => number): FlatIsland | undefined {
  const numbers = new Map<number, number>();
  const places: Vec3[] = [];
  const outline = new Map<number, [number, number]>();
  const rings = faces.map((f) => {
    const start = at(me.loopStart, f);
    const ring = Array.from({ length: at(me.loopTotal, f) }, (_, i) => {
      const p = point(start + i);
      const have = numbers.get(p);
      if (have !== undefined) return have;
      numbers.set(p, places.length);
      return places.push(me.vert(at(me.loopVert, start + i))) - 1;
    });
    // What two faces have is no border
    ring.forEach((a, i) => {
      const b = at(ring, (i + 1) % ring.length);
      if (!outline.delete(edgeKey(a, b))) outline.set(edgeKey(a, b), [a, b]);
    });
    return ring;
  });
  const normals = faces.map((f) => newell(me, f));
  const area = normals.reduce((sum, n) => sum + length(n) / 2, 0);
  const facing = normals.reduce<Vec3>((sum, n) => [sum[0] + n[0], sum[1] + n[1], sum[2] + n[2]], [0, 0, 0]);
  if (!outline.size || !area) return undefined;

  const seen = projected(me, faces, length(facing) > 1e-6 * area ? normalize(facing) : normalize(normals[0] ?? facing));
  const flat = new Float64Array(places.length * 2);
  rings.flat().forEach((p, i) => flat.set(seen[i] ?? [0, 0], p * 2));
  const triangles = rings.flatMap((ring, i) => trianglesOf(ring, ring.map((p) => places[p] ?? [0, 0, 0]), normals[i] ?? facing));
  const ends = furthest([...outline.values()].map(([a]) => a), places);
  // The two points held stay as far apart as they are
  const [a, b] = ends;
  const [x, y] = [at(flat, b * 2) - at(flat, a * 2), at(flat, b * 2 + 1) - at(flat, a * 2 + 1)];
  const [seenApart, apart] = [Math.hypot(x, y), length(sub(places[b] ?? facing, places[a] ?? facing))];
  flat.set(seenApart > 0.1 * apart ? [at(flat, a * 2) + (x * apart) / seenApart, at(flat, a * 2 + 1) + (y * apart) / seenApart] : [at(flat, a * 2) + apart, at(flat, a * 2 + 1)], b * 2);
  const wrong = solve(triangles, flat, ends);

  const got = rings.reduce((sum, ring) => sum + Math.abs(ring.reduce((s, p, i) => {
    const q = at(ring, (i + 1) % ring.length);
    return s + (at(flat, p * 2) * at(flat, q * 2 + 1) - at(flat, q * 2) * at(flat, p * 2 + 1)) / 2;
  }, 0)), 0);
  const edges = (rings.flat().length + outline.size) / 2;
  if (places.length - edges + faces.length !== 1 && wrong > 0.05 * got) return undefined;
  const by = got > 0 ? Math.sqrt(area / got) : 1;
  return { faces, corners: rings.flat().map((p) => [at(flat, p * 2) * by, at(flat, p * 2 + 1) * by]) };
}

/** A face's triangles from its first corner, as they lie in its plane. One that lies backwards there, as in a face that turns inward, counts the same way round as the face */
function trianglesOf(ring: number[], corners: Vec3[], normal: Vec3): Triangle[] {
  const [first] = corners;
  const [p0] = ring;
  if (!first || p0 === undefined || !length(normal)) return [];
  const n = normalize(normal);
  const u = normalize(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0], n));
  const v = cross(n, u);
  const flat = corners.map((c): [number, number] => [dot(sub(c, first), u), dot(sub(c, first), v)]);
  return ring.slice(1, -1).flatMap((p1, i): Triangle[] => {
    const [[x1, y1] = [0, 0], [x2, y2] = [0, 0]] = [flat[i + 1], flat[i + 2]];
    const twice = Math.abs(x1 * y2 - x2 * y1);
    if (twice < 1e-12) return [];
    const by = 1 / Math.sqrt(twice);
    return [{ points: [p0, p1, at(ring, i + 2)], weights: [(x2 - x1) * by, (y2 - y1) * by, -x2 * by, -y2 * by, x1 * by, y1 * by] }];
  });
}

/** Two points of some that are far from each other */
function furthest(points: number[], places: Vec3[]): [number, number] {
  const from = (p: number): number => {
    const start = places[p] ?? [0, 0, 0];
    const away = points.map((q) => length(sub(places[q] ?? start, start)));
    return at(points, away.indexOf(away.reduce((m, x) => Math.max(m, x), 0)));
  };
  const a = from(points[0] ?? 0);
  return [a, from(a)];
}

/** Moves the points, but for those held, to where the triangles' angles change least: conjugate gradients on the normal equations. Gives what is left, as an area */
function solve(triangles: Triangle[], flat: Flat, held: number[]): number {
  const n = flat.length;
  const points = Int32Array.from(triangles.flatMap((t) => t.points.map((p) => p * 2)));
  const w = Float64Array.from(triangles.flatMap((t) => t.weights));
  const stiff = new Float64Array(n);
  for (let i = 0; i < points.length; i++) {
    const s = at(w, i * 2) ** 2 + at(w, i * 2 + 1) ** 2;
    for (const k of [0, 1]) stiff[at(points, i) + k] = at(stiff, at(points, i) + k) + s;
  }
  const free = Float64Array.from(stiff, (s) => (s > 0 ? 1 / s : 0));
  for (const p of held) free.fill(0, p * 2, p * 2 + 2);
  /** out = -Aᵀ A x, zero where a point does not move; gives |A x|² */
  const pull = (x: Flat, out: Flat): number => {
    let sum = 0;
    out.fill(0);
    for (let c = 0; c < points.length; c += 3) {
      let re = 0;
      let im = 0;
      for (let i = c; i < c + 3; i++) {
        const p = points[i] ?? 0;
        const a = w[i * 2] ?? 0;
        const b = w[i * 2 + 1] ?? 0;
        const u = x[p] ?? 0;
        const v = x[p + 1] ?? 0;
        re += a * u - b * v;
        im += b * u + a * v;
      }
      sum += re * re + im * im;
      for (let i = c; i < c + 3; i++) {
        const p = points[i] ?? 0;
        const a = w[i * 2] ?? 0;
        const b = w[i * 2 + 1] ?? 0;
        out[p] = (out[p] ?? 0) - a * re - b * im;
        out[p + 1] = (out[p + 1] ?? 0) + b * re - a * im;
      }
    }
    for (let i = 0; i < n; i++) if (!free[i]) out[i] = 0;
    return sum;
  };
  const inner = (a: Flat, b: Flat): number => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += (a[i] ?? 0) * (b[i] ?? 0);
    return sum;
  };
  const [left, moved] = [new Float64Array(n), new Float64Array(n)];
  let wrong = pull(flat, left) / 2;
  const way = left.map((x, i) => x * at(free, i));
  let size = inner(left, way);
  let before = Infinity;
  const enough = size * 1e-16;
  for (let step = 0; step < 4 * n && size > enough; step++) {
    // Many flat forms keep the angles nearly as well: the rest of the way to the best one is long and changes little
    if (step % 100 === 0) {
      if (wrong > 0.95 * before) break;
      before = wrong;
    }
    pull(way, moved);
    const by = -size / inner(way, moved);
    wrong -= (by * size) / 2;
    for (let i = 0; i < n; i++) {
      flat[i] = (flat[i] ?? 0) + by * (way[i] ?? 0);
      left[i] = (left[i] ?? 0) + by * (moved[i] ?? 0);
    }
    let next = 0;
    for (let i = 0; i < n; i++) next += (left[i] ?? 0) ** 2 * (free[i] ?? 0);
    const keep = next / size;
    for (let i = 0; i < n; i++) way[i] = (left[i] ?? 0) * (free[i] ?? 0) + keep * (way[i] ?? 0);
    size = next;
  }
  return wrong;
}
