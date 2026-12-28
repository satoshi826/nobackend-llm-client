// The Skin modifier: a tube with four sides around every edge, as thick as the skin says at each vertex. Rings of four
// vertices stand at the ends, at the bends and along the edges, where Blender 5.3 puts them; where three or more edges
// meet, the rings nearest the vertex are joined by their convex hull
import { hullTriangles } from './hull';
import { add, angle, at, cross, dot, f32, length, normalize, scale, sub, UP, type Vec3 } from './math';
import { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { unsupported } from './scene';

/** Which way an edge goes, away from the root, and how the sides of its tube stand about it */
interface Way {
  x: Vec3;
  y: Vec3;
  z: Vec3;
  /** The edge is traced from this vertex */
  from: number;
}
interface Ring {
  /** Its four vertices, clockwise seen from where its tube goes */
  verts: number[];
  center: Vec3;
  /** The mean of its two radii */
  radius: number;
}
/** A ring at a branch, and whether its tube goes away from there */
interface Arm {
  ring: Ring;
  away: boolean;
}

export function skin(me: MeshData, s: Settings): MeshData {
  const own = me.skin;
  if (!own) throw unsupported('A Skin modifier on a mesh that was made anew after it, or after a modifier that makes one', 'Add the Skin modifier once the mesh is made, and put it first.');
  const co = Array.from({ length: me.vertCount }, (_, v) => me.vert(v));
  const edges = Array.from({ length: me.edges.length / 2 }, (_, e): [number, number] => [at(me.edges, e * 2), at(me.edges, e * 2 + 1)]);
  const radii = co.map((_, v): [number, number] => own[v]?.radius ?? [0, 0]);
  const roots = co.flatMap((_, v) => (own[v]?.root ? [v] : []));
  const mirrored = [0, 1, 2].filter((k) => s.bool(`use_${'xyz'.charAt(k)}_symmetry`));
  const { points, faces } = skinSurface(co, edges, radii, roots, mirrored);

  const out = new MeshData();
  const used = new Map<number, number>();
  for (const v of faces.flat()) if (!used.has(v)) used.set(v, 0);
  [...used.keys()].sort((a, b) => a - b).forEach((v, i) => {
    used.set(v, i);
    out.addVert(...(points[v] ?? [0, 0, 0]));
  });
  out.addFaces(faces.map((f) => f.map((v) => used.get(v) ?? 0)));
  out.sharpFace = faces.map(() => !s.bool('use_smooth_shade'));
  out.calcEdges();
  return out;
}

export function skinSurface(co: Vec3[], edges: [number, number][], radii: [number, number][], roots: number[], mirrored: number[]): { points: Vec3[]; faces: number[][] } {
  const edgesOf = co.map((): number[] => []);
  edges.forEach(([a, b], e) => {
    edgesOf[a]?.push(e);
    edgesOf[b]?.push(e);
  });
  const degree = (v: number): number => edgesOf[v]?.length ?? 0;
  const ways = traceWays(co, edges, edgesOf, roots);

  const points: Vec3[] = [];
  const p = (v: number): Vec3 => points[v] ?? [0, 0, 0];
  const faces: number[][] = [];
  const ring = (center: Vec3, way: Way, [rx, ry]: [number, number]): Ring => {
    const corners = [[1, -1], [-1, -1], [-1, 1], [1, 1]].map(([a = 0, b = 0]) => points.push(add(center, add(scale(way.x, a * rx), scale(way.y, b * ry)))) - 1);
    // Along -Z a first tube stands as along +Z, so its corners run the other way
    return { verts: dot(cross(way.x, way.y), way.z) < 0 ? corners.reverse() : corners, center, radius: (rx + ry) / 2 };
  };

  // The rings at the vertices: one at an end and at a bend, one for each tube at a root between two, none at a branch
  const ringAt = new Map<string, Ring>();
  co.forEach((c, v) => {
    const r = radii[v] ?? [0, 0];
    const es = edgesOf[v] ?? [];
    if (!es.length && roots.includes(v)) {
      const up: Way = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], from: v };
      const [top, bottom] = [1, -1].map((k) => ring(add(c, [0, 0, (k * (r[0] + r[1])) / 2]), up, r));
      if (top && bottom) faces.push(...tube(bottom.verts, top.verts, p), bottom.verts, [...top.verts].reverse());
    }
    if (es.length > 2) return;
    const into = es.find((e) => ways[e]?.from !== v);
    const away = es.find((e) => ways[e]?.from === v);
    const [i, a] = [ways[into ?? -1], ways[away ?? -1]];
    const shared = i && a ? ring(c, turned(i, normalize(add(i.z, a.z))), r) : undefined;
    for (const e of es) {
      const way = ways[e];
      if (way) ringAt.set(`${v} ${e}`, shared ?? ring(es.length === 1 ? c : add(c, scale(way.z, (r[0] + r[1]) / 2)), way, r));
    }
  });

  // The rings of each edge from its start to its end; at a branch, the one nearest it is the branch's
  const branches = co.map((): Arm[] => []);
  const ends: (() => number[][])[] = [];
  const rows = edges.map(([a, b], e) => {
    const way = ways[e];
    if (!way) return [];
    const row = ringsBetween(sub(co[b] ?? way.z, co[a] ?? way.z), radii[a] ?? [0, 0], radii[b] ?? [0, 0], degree(a) > 2 && degree(b) > 2 ? 2 : 0)
      .map(({ t, radius }) => ring(add(co[a] ?? way.z, scale(sub(co[b] ?? way.z, co[a] ?? way.z), t)), way, radius));
    const start = ringAt.get(`${a} ${e}`);
    const end = ringAt.get(`${b} ${e}`);
    const all = [...(start ? [start] : []), ...row, ...(end ? [end] : [])];
    if (way.from !== a) all.reverse();
    return all;
  });
  edges.forEach(([a, b], e) => {
    const row = rows[e] ?? [];
    const [first, last] = [row[0], row.at(-1)];
    const [from, to] = ways[e]?.from === a ? [a, b] : [b, a];
    if (first && degree(from) > 2) branches[from]?.push({ ring: first, away: true });
    if (last && degree(to) > 2) branches[to]?.push({ ring: last, away: false });
    if (first && degree(from) === 1) ends.push(() => [first.verts]);
    if (last && degree(to) === 1) ends.push(() => [[...last.verts].reverse()]);
  });
  co.forEach((_, v) => {
    const around = branches[v] ?? [];
    if (around.length) faces.push(...branch(points, around, mirrored));
    else if (degree(v) === 2) {
      const [a, q] = (edgesOf[v] ?? []).map((e) => ringAt.get(`${v} ${e}`));
      // A root between two tubes: from the one, turned about, into the other
      if (a && q && a !== q) faces.push(...tube([...q.verts].reverse(), a.verts, p));
    }
  });
  for (const row of rows) row.forEach((r, i) => {
    const next = row[i + 1];
    if (next) faces.push(...tube(r.verts, next.verts, p));
  });
  for (const f of ends) faces.push(...f());
  // Rings that share a vertex leave a side less
  return { points, faces: faces.map((f) => f.filter((v, i) => v !== f[(i + 1) % f.length])).filter((f) => new Set(f).size === f.length && f.length > 2) };
}

/** The most rings along an edge */
const MOST_RINGS = 128;
/**
 * The rings between the ends of an edge: as many as go in at the thickness of the two ends together, and closer to each
 * other near a thin start than near a thick end. t is the share of the way
 */
function ringsBetween(along: Vec3, start: [number, number], end: [number, number], least: number): { t: number; radius: [number, number] }[] {
  const [first, last] = [(start[0] + start[1]) / 2, (end[0] + end[1]) / 2];
  const count = Math.max(least, Math.min(MOST_RINGS, Math.floor(f32(length(along) / (first + last))) || 0));
  const power = first ? (first + last) / (2 * first) : 1;
  return Array.from({ length: count }, (_, i) => {
    const t = ((i + 1) / (count + 1)) ** power;
    return { t, radius: [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t] };
  });
}

/** The way of every edge, from the roots on, each tube turned as little as it can from the one before */
function traceWays(co: Vec3[], edges: [number, number][], edgesOf: number[][], roots: number[]): (Way | undefined)[] {
  const ways: (Way | undefined)[] = edges.map(() => undefined);
  const reached = new Set(roots);
  // Around a loop the last edge of a vertex is walked first, and the last root's walk goes before the others'
  const waiting = roots.map((from): { from: number; before?: Way } => ({ from }));
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { from, before } = next;
    const e = edgesOf[from]?.findLast((k) => !ways[k]);
    if (e === undefined) continue;
    waiting.push(next);
    const [a, b] = edges[e] ?? [0, 0];
    const to = a === from ? b : a;
    const z = normalize(sub(co[to] ?? UP, co[from] ?? UP));
    const way = { ...(before && edgesOf[from]?.length === 2 && !roots.includes(from) ? turned(before, z) : firstWay(z)), from };
    ways[e] = way;
    waiting.push({ from: to, before: way });
    reached.add(to);
  }
  if (co.some((_, v) => !reached.has(v))) throw unsupported('A Skin modifier on a part of a mesh without a root', 'Mark a vertex of each connected part as one: mesh.skin_vertices[0].data[i].use_root = True.');
  return ways;
}

/** A tube that follows none stands upright: one pair of its sides is level */
function firstWay(z: Vec3): Omit<Way, 'from'> {
  if (Math.abs(z[2]) > 1 - 1e-7) return { x: [1, 0, 0], y: [0, 1, 0], z };
  const x = normalize([-z[1], z[0], 0]);
  return { x, y: cross(z, x), z };
}

/** A way turned to another direction, about the axis across both */
function turned(way: Way, z: Vec3): Way {
  const across = cross(way.z, z);
  const sin = length(across);
  if (sin < 1e-7) return { ...way, z };
  const axis = scale(across, 1 / sin);
  const cos = dot(way.z, z);
  const turn = (v: Vec3): Vec3 => add(add(scale(v, cos), scale(cross(axis, v), sin)), scale(axis, dot(axis, v) * (1 - cos)));
  return { ...way, x: turn(way.x), y: turn(way.y), z };
}

/**
 * The sides from a ring to the next, or from a hole of three or four corners, turned so that they are the least long; from
 * three corners, one side takes two edges of the ring
 */
function tube(from: number[], ring: number[], p: (v: number) => Vec3): number[][] {
  const n = from.length;
  const steps = n === 4 ? [[0, 1, 2, 3]] : [[0, 1, 2], [0, 1, 3], [0, 2, 3]];
  const ways = [0, 1, 2, 3].flatMap((k) => steps.map((step) => step.map((i) => (i + k) % 4)));
  const far = (to: number[]): number => to.reduce((sum, j, i) => sum + length(sub(p(at(from, i)), p(at(ring, j)))) ** 2, 0);
  const best = ways.reduce((a, b) => (far(b) < far(a) - 1e-9 ? b : a));
  return from.map((v, i) => {
    const next = (i + 1) % n;
    const side = Array.from({ length: ((at(best, next) - at(best, i) + 4) % 4) + 1 }, (_, k) => at(ring, (at(best, i) + k) % 4));
    return [...side, at(from, next), v];
  });
}

/** The surface where tubes meet: vertices closer than the tubes are thick become one, and the hull of the rings is open where a tube goes on */
function branch(points: Vec3[], arms: Arm[], mirrored: number[]): number[][] {
  const rings = arms.map((a) => a.ring);
  const p = (v: number): Vec3 => points[v] ?? [0, 0, 0];
  const facing = (f: number[]): Vec3 => f.map((v, i) => cross(p(v), p(at(f, (i + 1) % f.length)))).reduce(add);
  rings.forEach((a, i) => rings.slice(i + 1).forEach((b) => {
    for (const v of a.verts) for (const w of b.verts) {
      if (v === w || !a.verts.includes(v) || length(sub(p(v), p(w))) >= Math.min(a.radius, b.radius)) continue;
      points[v] = scale(add(p(v), p(w)), 0.5);
      for (const r of rings) r.verts = r.verts.map((x) => (x === w ? v : x));
    }
  }));
  const corners = [...new Set(rings.flatMap((r) => r.verts))];
  // Arms that lie side by side have all their corners in one ring, and go out from it with nothing in between, as in Blender
  const hull = (hullTriangles(corners.map(p)) ?? []).map((t) => t.map((i) => at(corners, i)));
  const within = (r: Ring): number[][] => hull.filter((t) => t.every((v) => r.verts.includes(v)));
  const loose = arms.filter(({ ring: r }) => within(r).length !== new Set(r.verts).size - 2);
  const open = new Set(arms.filter((a) => !loose.includes(a)).flatMap((a) => within(a.ring)));
  let faces = paired(hull.filter((t) => !open.has(t)), p, mirrored);
  // A ring the hull bulges out of: its tube comes out of the nearest face of the hull that looks its way, or else the nearest
  for (const { ring: r, away } of loose) {
    const way = scale(facing(r.verts), away ? -1 : 1);
    const far = (f: number[]): number => length(sub(scale(f.map(p).reduce(add), 1 / f.length), r.center));
    const [hole] = faces.toSorted((f, g) => Number(dot(facing(g), way) > 0) - Number(dot(facing(f), way) > 0) || far(f) - far(g));
    if (!hole) continue;
    faces = faces.filter((f) => f !== hole);
    r.verts = r.verts.map((v) => points.push([...p(v)]) - 1);
    faces.push(...tube([...hole].reverse(), away ? r.verts : [...r.verts].reverse(), p));
  }
  return faces;
}

/** Triangles joined into quads, the flattest and most even first; none across a plane of symmetry unless it is the same on both sides */
function paired(hull: number[][], p: (v: number) => Vec3, mirrored: number[]): number[][] {
  const normal = (t: number[]): Vec3 => {
    const [a, b, c] = [p(at(t, 0)), p(at(t, 1)), p(at(t, 2))];
    return normalize(cross(sub(b, a), sub(c, a)));
  };
  const even = (quad: number[]): boolean => mirrored.every((k) => {
    const far = quad.map((v) => at(p(v), k));
    if (far.every((x) => x > -NEAR) || far.every((x) => x < NEAR)) return true;
    return quad.every((v) => quad.some((w) => p(v).every((x, i) => Math.abs(x - (i === k ? -1 : 1) * at(p(w), i)) < NEAR)));
  });
  const uneven = (quad: number[]): number => {
    const c = quad.map(p);
    const corners = c.map((x, j) => angle(sub(c[(j + 3) % 4] ?? x, x), sub(c[(j + 1) % 4] ?? x, x)));
    return Math.max(...corners) - Math.min(...corners);
  };
  // What is flat is cut anew: how the hull cut it says nothing
  const quads: number[][] = [];
  const triangles = flats(hull, normal).flatMap(({ outline, parts }) => {
    if (!outline) return parts;
    const cuts: number[][] = [];
    let left = outline;
    while (left.length > 3) {
      const cut = left.map((_, i) => [...left.slice(i), ...left.slice(0, i)]).filter((l) => even(l.slice(0, 4))).reduce<number[] | undefined>((a, b) => (a && uneven(a.slice(0, 4)) <= uneven(b.slice(0, 4)) + 1e-6 ? a : b), undefined);
      if (!cut) return parts;
      cuts.push(cut.slice(0, 4));
      left = cut.length > 4 ? [at(cut, 0), ...cut.slice(3)] : [];
    }
    quads.push(...cuts);
    return left.length ? [left] : [];
  });
  const pairs: { a: number; b: number; quad: number[]; off: number }[] = [];
  triangles.forEach((s, a) => triangles.slice(a + 1).forEach((t, k) => {
    const i = s.findIndex((v) => !t.includes(v));
    const other = t.filter((v) => !s.includes(v));
    if (other.length !== 1) return;
    const quad = [at(s, i), at(s, (i + 1) % 3), at(other, 0), at(s, (i + 2) % 3)];
    const off = angle(normal(s), normal(t)) + uneven(quad);
    if (off < MOST_UNEVEN && even(quad)) pairs.push({ a, b: a + 1 + k, quad, off });
  }));
  const done = new Set<number>();
  for (const { a, b, quad } of pairs.sort((x, y) => x.off - y.off)) {
    if (done.has(a) || done.has(b)) continue;
    done.add(a).add(b);
    quads.push(quad);
  }
  return [...triangles.filter((_, i) => !done.has(i)), ...quads];
}
/** Triangles put together where they lie in one plane, with the outline of what they make; none where it has a hole */
function flats(triangles: number[][], normal: (t: number[]) => Vec3): { outline: number[] | undefined; parts: number[][] }[] {
  const left = new Set(triangles);
  const out: { outline: number[] | undefined; parts: number[][] }[] = [];
  for (const first of triangles) {
    if (!left.delete(first)) continue;
    const parts = [first];
    const n = normal(first);
    for (const s of parts) for (const t of left) {
      if (t.filter((v) => s.includes(v)).length < 2 || dot(n, normal(t)) < 1 - 1e-6) continue;
      parts.push(t);
      left.delete(t);
    }
    const sides = parts.flatMap((t) => t.map((v, i) => [v, at(t, (i + 1) % 3)] as const));
    const next = new Map(sides.filter(([a, b]) => !sides.some(([c, d]) => a === d && b === c)));
    const outline = [at(first, 0)];
    for (let v = next.get(outline[0] ?? 0); v !== undefined && v !== outline[0] && outline.length <= next.size; v = next.get(v)) outline.push(v);
    out.push({ outline: outline.length === next.size && next.size === parts.length + 2 ? outline : undefined, parts });
  }
  return out;
}
const NEAR = 1e-3;
const MOST_UNEVEN = (150 * Math.PI) / 180;
