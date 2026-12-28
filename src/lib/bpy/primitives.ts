// Blender's primitives (bmesh.ops.create_* and the mesh.primitive_*_add operators): the same vertices, faces, corner
// order, edges and UVs as Blender 5.3 makes them, built into a BMesh through a matrix
import { UvLayer } from './columns';
import { add, at, f32, f32v, length32, scale, sub, transformPoint, type Mat4, type Vec3 } from './math';
import { BMesh, BMVert, weld, type BMFace } from './bmesh';
import { doubleTargets } from './doubles';
import { MeshData } from './mesh';

/** A face's UVs, in the mesh's UV map: a mesh without one gets none, as in Blender (the operators make it first) */
const setUv = (bm: BMesh, f: BMFace, uv: number[]) => {
  const [layer] = bm.uvLayers;
  if (layer !== undefined) f.uv.set(layer, [...uv]);
};

function vert(bm: BMesh, m: Mat4, p: Vec3): BMVert {
  return bm.newVert(transformPoint(m, p));
}

const CUBE_FACES = [[0, 1, 3, 2], [2, 3, 7, 6], [6, 7, 5, 4], [4, 5, 1, 0], [2, 6, 4, 0], [7, 3, 1, 5]];
const CUBE_UVS = [
  [0.375, 0, 0.625, 0, 0.625, 0.25, 0.375, 0.25],
  [0.375, 0.25, 0.625, 0.25, 0.625, 0.5, 0.375, 0.5],
  [0.375, 0.5, 0.625, 0.5, 0.625, 0.75, 0.375, 0.75],
  [0.375, 0.75, 0.625, 0.75, 0.625, 1, 0.375, 1],
  [0.125, 0.5, 0.375, 0.5, 0.375, 0.75, 0.125, 0.75],
  [0.625, 0.5, 0.875, 0.5, 0.875, 0.75, 0.625, 0.75]
];

export function createCube(bm: BMesh, m: Mat4, size: number, calcUvs: boolean): BMVert[] {
  const h = f32(size) / 2;
  const vs: BMVert[] = [];
  for (const x of [-h, h]) for (const y of [-h, h]) for (const z of [-h, h]) vs.push(vert(bm, m, [x, y, z]));
  CUBE_FACES.forEach((f, i) => {
    const face = bm.newFace(f.map((k) => vs[k]).filter((v): v is BMVert => !!v), false);
    if (calcUvs) setUv(bm, face, CUBE_UVS[i] ?? []);
  });
  return vs;
}

export function createGrid(bm: BMesh, m: Mat4, xSeg: number, ySeg: number, size: number, calcUvs: boolean): BMVert[] {
  // Blender takes at least one segment each way: the vertex count is segments + 1
  const nx = Math.max(xSeg, 1) + 1;
  const ny = Math.max(ySeg, 1) + 1;
  const vs: BMVert[] = [];
  const along = (i: number, n: number) => f32(f32(f32(i * f32(2 / (n - 1))) - 1) * f32(size));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) vs.push(vert(bm, m, [along(i, nx), along(j, ny), 0]));
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const k = j * nx + i;
    const face = bm.newFace([k, k + 1, k + 1 + nx, k + nx].map((x) => vs[x]).filter((v): v is BMVert => !!v), false);
    const u0 = i / (nx - 1), u1 = (i + 1) / (nx - 1), v0 = j / (ny - 1), v1 = (j + 1) / (ny - 1);
    if (calcUvs) setUv(bm, face, [u0, v0, u1, v0, u1, v1, u0, v1]);
  }
  return vs;
}

export type Fill = 'NOTHING' | 'NGON' | 'TRIFAN';

/** create_circle: a ring of edges, empty, with one face, or with a fan around a vertex in the middle; gives its vertices, the middle first */
export function createCircle(bm: BMesh, m: Mat4, segments: number, radius: number, fill: Fill, calcUvs: boolean): BMVert[] {
  const middle = fill === 'TRIFAN' ? [vert(bm, m, [0, 0, 0])] : [];
  // From the top to the left. The map has the circle as large as it can be
  const places = Array.from({ length: segments }, (_, i) => unitCircle(segments - i, segments));
  const ring = places.map(([x, y]) => vert(bm, m, [f32(f32(radius) * x), f32(f32(radius) * y), 0]));
  const uv = (i: number): number[] => (places[i % segments] ?? [0, 0]).map((x) => 0.5 + x / 2);
  ring.forEach((v, i) => {
    const next = ring[(i + 1) % segments] ?? v;
    bm.newEdge(next, v, false);
    for (const c of middle) {
      const face = bm.newFace([c, v, next], false);
      if (calcUvs) setUv(bm, face, [0.5, 0.5, ...uv(i), ...uv(i + 1)]);
    }
  });
  if (fill === 'NGON') {
    const face = bm.newFace(ring, false);
    if (calcUvs) setUv(bm, face, ring.flatMap((_, i) => uv(i)));
  }
  return [...middle, ...ring];
}

/**
 * create_cone (and the cylinder and cone operators): rings at the bottom (radius1) and top (radius2); a ring of
 * radius 0 is one vertex. Caps are n-gons or triangle fans. The corner and edge orders are Blender's
 */
export function createCone(bm: BMesh, m: Mat4, segments: number, r1: number, r2: number, depth: number, fill: Fill, calcUvs: boolean): BMVert[] {
  const n = segments;
  const h = f32(depth) / 2;
  const ang = (i: number) => (2 * Math.PI * i) / n;
  const ringPos = (r: number, z: number, i: number): Vec3 => {
    const [x, y] = unitCircle(i, n);
    return [f32(f32(r) * x), f32(f32(r) * y), z];
  };
  const caps = fill !== 'NOTHING';
  // The UVs: sides across the top half (all of it without caps), from u = 1 down; caps as circles at the lower left (top) and right (bottom)
  const vLow = caps ? 0.5 : 0;
  const sideUv = (i: number, top: boolean) => [1 - i / n, top ? 1 : vLow];
  const capUv = (cx: number, i: number) => [cx + 0.24 * Math.sin(ang(i)), 0.25 + 0.24 * Math.cos(ang(i))];
  // A cone's sides are a circle as well: the whole map of one without a base
  const tipUv = (cx: number) => (caps ? [cx, 0.25] : [0.5, 0.5]);
  const rimUv = (cx: number, i: number) => (caps ? capUv(cx, i) : [0.5 + 0.5 * Math.sin(ang(i)), 0.5 + 0.5 * Math.cos(ang(i))]);
  const out: BMVert[] = [];
  const face = (vs: (BMVert | undefined)[], uv: number[]) => {
    const f = bm.newFace(vs.filter((v): v is BMVert => !!v), false);
    if (calcUvs) setUv(bm, f, uv);
    return f;
  };
  const apexTop = r2 === 0;
  const apexBottom = r1 === 0 && !apexTop;
  if (!apexTop && !apexBottom) {
    const c1 = fill === 'TRIFAN' ? vert(bm, m, [0, 0, -h]) : undefined;
    const c2 = fill === 'TRIFAN' ? vert(bm, m, [0, 0, h]) : undefined;
    const b: BMVert[] = [];
    const t: BMVert[] = [];
    for (let i = 0; i < n; i++) {
      b.push(vert(bm, m, ringPos(r1, -h, i)));
      t.push(vert(bm, m, ringPos(r2, h, i)));
    }
    if (c1 && c2) out.push(c1, c2);
    for (let i = 0; i < n; i++) out.push(b[i] ?? b[0] ?? c1 ?? out[0] ?? vert(bm, m, [0, 0, 0]), t[i] ?? t[0] ?? out[0] ?? vert(bm, m, [0, 0, 0]));
    const side = (i: number) => face([b[i], t[i], t[(i + 1) % n], b[(i + 1) % n]], [...sideUv(i, false), ...sideUv(i, true), ...sideUv(i + 1, true), ...sideUv(i + 1, false)]);
    if (fill === 'NGON') {
      // The edges in Blender's order, then the faces: sides, with the top cap after the side n - 2 and the bottom last
      const e = (p: BMVert | undefined, q: BMVert | undefined) => p && q && bm.newEdge(p, q, false);
      e(b[0], b[1]);
      e(t[1], t[0]);
      e(b[0], t[0]);
      e(t[1], b[1]);
      for (let i = 1; i < n - 1; i++) {
        e(b[i], b[i + 1]);
        e(t[i + 1], t[i]);
        e(t[i + 1], b[i + 1]);
      }
      e(b[n - 1], b[0]);
      e(t[0], t[n - 1]);
      const top = topCap(n);
      for (let i = 0; i < n; i++) {
        if (i === Math.max(2, n - 2)) face(top.map((k) => t[k]), top.flatMap((k) => capUv(0.25, k)));
        side(i);
      }
      face(b, b.flatMap((_, k) => capUv(0.75, k)));
    } else {
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        if (c1 && c2) {
          face([c1, b[i], b[j]], [0.75, 0.25, ...capUv(0.75, i), ...capUv(0.75, j)]);
          face([c2, t[j], t[i]], [0.25, 0.25, ...capUv(0.25, j), ...capUv(0.25, i)]);
        }
        side(i);
      }
    }
    return out;
  }
  // A cone: one ring and an apex, which comes before the ring where it is at the bottom
  const [z, r] = apexTop ? [-h, r1] : [h, r2];
  const c = fill === 'TRIFAN' ? vert(bm, m, [0, 0, z]) : undefined;
  const bottom = apexBottom ? vert(bm, m, [0, 0, -h]) : undefined;
  const ring = Array.from({ length: n }, (_, i) => vert(bm, m, ringPos(r, z, i)));
  const apex = bottom ?? vert(bm, m, [0, 0, h]);
  out.push(...(c ? [c] : []), ...(bottom ? [apex, ...ring] : [...ring, apex]));
  // Its base looks away from the apex, and the sides' corners start at the ring, or at an apex at the bottom
  const base = apexTop ? ring.map((_, i) => i) : topCap(n);
  const [sideAt, baseAt] = apexTop ? [0.25, 0.75] : [0.75, 0.25];
  const edge = (a: BMVert, b: BMVert) => (apexTop ? bm.newEdge(a, b, false) : bm.newEdge(b, a, false));
  if (fill === 'NGON')
    ring.forEach((v, i) => {
      const next = ring[(i + 1) % n] ?? v;
      edge(v, next);
      edge(v, apex);
      edge(apex, next);
    });
  for (let i = 0; i < n; i++) {
    const k = (i + 1) % n;
    if (c) {
      const [a, b] = apexTop ? [i, k] : [k, i];
      face([c, ring[a], ring[b]], [baseAt, 0.25, ...capUv(baseAt, a), ...capUv(baseAt, b)]);
    }
    if (fill === 'NGON' && i === (apexTop ? n - 2 : Math.max(2, n - 2))) face(base.map((x) => ring[x]), base.flatMap((x) => capUv(baseAt, x)));
    const [v, next] = [ring[i] ?? apex, ring[k] ?? apex];
    if (apexTop) {
      face([v, apex, next], [...rimUv(sideAt, i), ...tipUv(sideAt), ...rimUv(sideAt, k)]);
      continue;
    }
    edge(v, apex);
    edge(next, v);
    edge(apex, next);
    face([apex, v, next], [...tipUv(sideAt), ...rimUv(sideAt, i), ...rimUv(sideAt, k)]);
  }
  return out;
}

/** The corners of a cap that looks up, by their places in its ring */
const topCap = (n: number): number[] => [1, 0, ...Array.from({ length: n - 2 }, (_, k) => n - 1 - k)];

/** create_uvsphere: u segments around and v rings from pole to pole; gives its vertices */
export function createUvSphere(bm: BMesh, m: Mat4, u: number, v: number, radius: number, calcUvs: boolean): BMVert[] {
  // An arc from the top to the bottom, turned step by step until it is back where it began, then welded there and at the
  // poles. Each step rounds, and which of the points that meet stays gives the order of what is left: both show
  const places = Array.from({ length: v + 1 }, (_, j): Vec3 => {
    const [out, up] = unitCircle(j, 2 * v);
    return [0, f32(f32(radius) * out), f32(f32(radius) * up)];
  });
  const step = f32((2 * Math.PI) / u);
  const [cos, sin] = [f32(Math.cos(step)), f32(Math.sin(step))];
  // Along the axis nothing would move, but for the rounding: Rodrigues' formula has 1 - cos + cos there, from the lower pole on
  const along = f32(f32(1 - cos) + cos);
  const bottom = f32(-radius);
  const down = f32(bottom - f32(along * bottom));
  for (let i = 0; i < u * (v + 1); i++) {
    const [x, y, z] = point(places, i);
    places.push([f32(f32(cos * x) + f32(sin * y)), f32(f32(cos * y) - f32(sin * x)), f32(f32(along * z) + down)]);
  }
  const vs = places.map((p) => vert(bm, m, p));
  const segments: BMFace[][] = [];
  for (let i = 0; i <= u; i++) {
    const on = (arc: number, j: number): BMVert[] => vs.slice(arc * (v + 1) + j, arc * (v + 1) + j + 1);
    for (let j = 0; j < v; j++) for (const [a, b] of [[...on(i, j), ...on(i, j + 1)]]) if (a && b) bm.newEdge(a, b, false);
    const faces: BMFace[] = [];
    for (let j = v; i && j > 0; j--) faces.push(bm.newFace([...on(i - 1, j), ...on(i - 1, j - 1), ...on(i, j - 1), ...on(i, j)], false));
    if (i) segments.push(faces);
  }
  // The nearest of points that do not meet are those beside each other in the first ring
  const meet = radius * Math.min(1 / v, Math.sin(Math.PI / v) * Math.sin(Math.PI / u));
  const target = new Map<BMVert, BMVert>();
  for (const [i, j] of doubleTargets(places, meet)) {
    const [from, into] = [vs[i], vs[j]];
    if (from && into) target.set(from, into);
  }
  weld(bm, target);
  if (calcUvs) mapSphere(bm, segments, new Map(vs.map((x, i) => [x, point(places, i)])));
  return vs.filter((x) => x.alive);
}

/** Gives a sphere's faces their UVs by where its points lie as seen from the middle, moved to the left as far as there is nothing on the map */
function mapSphere(bm: BMesh, segments: BMFace[][], places: Map<BMVert, Vec3>): void {
  const n = segments.length;
  const isPole = ([x, y]: Vec3): boolean => x === 0 && y === 0;
  // A size and not a share of the radius: spheres of a ten thousandth and less have all their points here
  const nearAxis = ([x, y]: Vec3): boolean => Math.max(Math.abs(x), Math.abs(y)) < f32(1e-4);
  const across = ([x, y]: Vec3): number => f32(f32(f32(Math.atan2(y, x)) / f32(2 * Math.PI)) + 0.5);
  const up = (p: Vec3): number => f32(1 - f32(f32(Math.acos(f32(p[2] / length32(p)))) / f32(Math.PI)));
  const mapped = segments.flatMap((faces, i) => {
    // The first segment starts three quarters across. In quarter segments, whole numbers tell which one the map's end cuts
    const middle = (((3 * n - 2 - 4 * i) % (4 * n)) + 4 * n) % (4 * n);
    return faces.filter((f) => f.alive).map((f) => {
      const at = f.verts.map((v): Vec3 => places.get(v) ?? [0, 0, 0]);
      const pole = at.findIndex(isPole);
      // A cut segment goes on past the end, but for what has nothing away from the axis
      const beside = (middle < 2 && !(pole >= 0 && at.every(nearAxis)) ? middle + 4 * n : middle) / (4 * n);
      const us = at.map((p) => {
        const x = across(p);
        return f32(x + Math.round(beside - x));
      });
      // A pole lies between the two other corners, and so does what is as good as at the pole beside it
      const [one = 0, two = 0] = us.filter((_, k) => k !== pole);
      return { f, at, us: us.map((u, k) => (pole >= 0 && at.slice(k, k + 1).every(nearAxis) ? f32((one + two) / 2) : u)) };
    });
  });
  // Not under 0, where a point on the map's end may come out by a rounding
  const left = Math.max(0, mapped.reduce((a, { us }) => Math.min(a, ...us), 1));
  for (const { f, at, us } of mapped) setUv(bm, f, at.flatMap((p, k) => [f32((us[k] ?? 0) - left), up(p)]));
}

/** The place of a point round the unit circle, from the top towards the right, exact where a whole one is and alike in each eighth */
function unitCircle(r: number, n: number): [number, number] {
  const quarter = Math.round((4 * r) / n);
  const rest = 4 * r - quarter * n;
  const angle = f32(f32(Math.PI / 2) * f32(Math.abs(rest) / n));
  const s = f32(Math.sin(angle)) * Math.sign(rest);
  const c = f32(Math.cos(angle));
  if (quarter === 1) return [c, -s];
  if (quarter === 2) return [-s, -c];
  return quarter === 3 ? [-c, s] : [s, c];
}

const ICO_VERTS: Vec3[] = [
  [0, 0, -1], [0.7236, -0.52572, -0.447215], [-0.276385, -0.85064, -0.447215], [-0.894425, 0, -0.447215], [-0.276385, 0.85064, -0.447215], [0.7236, 0.52572, -0.447215],
  [0.276385, -0.85064, 0.447215], [-0.7236, -0.52572, 0.447215], [-0.7236, 0.52572, 0.447215], [0.276385, 0.85064, 0.447215], [0.894425, 0, 0.447215], [0, 0, 1]
];
/** In the order Blender cuts them */
const ICO_EDGES = [[2, 0], [0, 1], [1, 2], [5, 1], [0, 5], [3, 0], [2, 3], [4, 0], [3, 4], [4, 5], [10, 1], [5, 10], [6, 2], [1, 6], [7, 3], [2, 7], [8, 4], [3, 8], [9, 5], [4, 9], [10, 6], [6, 7], [7, 8], [8, 9], [9, 10], [11, 6], [10, 11], [11, 7], [11, 8], [11, 9]];
const ICO_FACES = [[0, 1, 2], [1, 0, 5], [0, 2, 3], [0, 3, 4], [0, 4, 5], [1, 5, 10], [2, 1, 6], [3, 2, 7], [4, 3, 8], [5, 4, 9], [1, 10, 6], [2, 6, 7], [3, 7, 8], [4, 8, 9], [5, 9, 10], [6, 10, 11], [7, 6, 11], [8, 7, 11], [9, 8, 11], [10, 9, 11]];

/** The faces laid out flat, corner by corner: elevenths across, and rows of triangles up */
const ICO_UVS = [[[2, 0], [3, 1], [1, 1]], [[3, 1], [4, 0], [5, 1]], [[10, 0], [11, 1], [9, 1]], [[8, 0], [9, 1], [7, 1]], [[6, 0], [7, 1], [5, 1]], [[3, 1], [5, 1], [4, 2]], [[1, 1], [3, 1], [2, 2]], [[9, 1], [11, 1], [10, 2]], [[7, 1], [9, 1], [8, 2]], [[5, 1], [7, 1], [6, 2]], [[3, 1], [4, 2], [2, 2]], [[1, 1], [2, 2], [0, 2]], [[9, 1], [10, 2], [8, 2]], [[7, 1], [8, 2], [6, 2]], [[5, 1], [6, 2], [4, 2]], [[2, 2], [4, 2], [3, 3]], [[0, 2], [2, 2], [1, 3]], [[8, 2], [10, 2], [9, 3]], [[6, 2], [8, 2], [7, 3]], [[4, 2], [6, 2], [5, 3]]];
/** An eleventh, rounded up as in Blender's UVs, and the rows */
const icoAcross = (x: number) => Math.ceil((x / 11) * 1e6) / 1e6;
const ICO_ROWS = [0, 0.157461, 0.314921, 0.472382];

const point = (ps: Vec3[], i: number): Vec3 => ps[i] ?? [0, 0, 0];

/** The corners of an icosahedron (ICO_VERTS, of radius 1) for a radius, in 32 bits as Blender rounds them */
function icoCorners(radius: number): Vec3[] {
  // Hundredths of the radius times a hundred times the corner: the two round otherwise than the corner times the radius
  const part = f32(f32(radius) / 100);
  return ICO_VERTS.map((v) => f32v(scale(f32v(scale(v, 100)), part)));
}

/** create_icosphere: an icosahedron, each edge cut in 2^(subdivisions - 1), the new points moved onto the sphere */
export function createIcosphere(bm: BMesh, m: Mat4, subdivisions: number, radius: number, calcUvs: boolean): BMVert[] {
  const n = 2 ** (Math.max(1, subdivisions) - 1);
  const size = f32(radius);
  // Once an edge is cut, every point is moved onto the sphere; the corners alone lie a little off it
  const onSphere = (p: Vec3): Vec3 => {
    const [x, y, z] = p;
    return n > 1 ? f32v(scale(p, f32(size / f32(Math.sqrt(f32(f32(f32(x * x) + f32(y * y)) + f32(z * z))))))) : p;
  };
  /** The points that cut a line in so many parts, each a step from the one before */
  const cut = (a: Vec3, b: Vec3, parts: number): Vec3[] => {
    let p = a;
    return Array.from({ length: parts - 1 }, (_, k) => (p = f32v(add(p, f32v(scale(f32v(sub(b, p)), f32(1 / (parts - k))))))));
  };
  const corners = icoCorners(size);
  const on = corners.map(onSphere);
  const vs = on.map((p) => vert(bm, m, p));
  const put = (p: Vec3): number => {
    on.push(onSphere(p));
    return vs.push(vert(bm, m, point(on, on.length - 1))) - 1;
  };
  // The points inside each edge, from either end
  const onEdge = new Map<string, number[]>();
  const lines = ICO_EDGES.map(([a = 0, b = 0]) => {
    const ids = cut(point(corners, a), point(corners, b), n).map(put);
    onEdge.set(`${a},${b}`, ids);
    onEdge.set(`${b},${a}`, [...ids].reverse());
    return [a, ...ids, b];
  });
  const edge = (i: number, j: number) => {
    const [a, b] = [vs[i], vs[j]];
    if (a && b) bm.newEdge(a, b, false);
  };
  /** The edges along a line that was one edge: that one is its last piece, and the others are new */
  const pieces = (line: number[]) => line.slice(1, -1).forEach((x, k) => edge(at(line, k), x));
  for (const l of lines) edge(at(l, l.length - 2), at(l, l.length - 1));
  lines.forEach(pieces);
  // Blender's order: the piece at the first corner of every face, then the other pieces from the last face to the first
  interface Piece {
    face: number;
    /** Its corners as [row from the face's last corner, place in the row] */
    at: [number, number][];
    vs: number[];
  }
  const firsts: Piece[] = [];
  const others: Piece[] = [];
  for (let face = ICO_FACES.length - 1; face >= 0; face--) {
    const [a = 0, b = 0, c = 0] = ICO_FACES[face] ?? [];
    const side = (from: number, to: number) => onEdge.get(`${from},${to}`) ?? [];
    const rows: number[][] = [[c]];
    for (let r = 1; r < n; r++) {
      const [left, right] = [at(side(c, a), r - 1), at(side(c, b), r - 1)];
      const row = [left, ...cut(point(on, left), point(on, right), r).map(put), right];
      edge(at(row, r - 1), right);
      pieces(row);
      rows.push(row);
    }
    rows.push([a, ...side(a, b), b]);
    for (let r = 2; r <= n; r++) {
      const [up = [], row = []] = [rows[r - 1], rows[r]];
      row.slice(1, -1).forEach((x, k) => {
        edge(at(up, k), x);
        edge(at(up, k + 1), x);
      });
    }
    const piece = (...at3: [number, number][]): Piece => ({ face, at: at3, vs: at3.map(([r, j]) => at(rows[r] ?? [], j)) });
    for (let r = 1; r <= n; r++) (r < n ? others : firsts).push(piece([r, 0], [r, 1], [r - 1, 0]));
    for (let r = 2; r <= n; r++) for (let j = 1; j < r; j++) others.push(piece([r - 1, j - 1], [r, j], [r - 1, j]), piece([r, j], [r, j + 1], [r - 1, j]));
  }
  for (const p of [...firsts.reverse(), ...others]) {
    const made = bm.newFace(p.vs.map((i) => vs[i]).filter((v): v is BMVert => !!v), false);
    if (!calcUvs) continue;
    const [ua = [], ub = [], uc = []] = (ICO_UVS[p.face] ?? []).map(([x = 0, y = 0]) => [icoAcross(x), at(ICO_ROWS, y)]);
    setUv(bm, made, p.at.flatMap(([r, j]) => [0, 1].map((k) => (at(uc, k) * (n - r) + at(ua, k) * (r - j) + at(ub, k) * j) / n)));
  }
  return vs;
}

const PI32 = f32(Math.PI);
/** Cosine and sine of an angle of 0 or more as mathutils' Matrix.Rotation has them: brought within half a turn in 32 bits first */
function turn32(angle: number): [number, number] {
  const a = f32((f32(f32(angle) + PI32) % (2 * PI32)) - PI32);
  return [f32(Math.cos(a)), f32(Math.sin(a))];
}

/** The column of the UV map that a torus's first segment has, or the row that its first ring's first corner has */
const firstOnMap = (segments: number): number => {
  // What is left over of half a map after whole segments goes on top of it. Where a segment's share of the map rounds up
  // (a tenth, for one), nearly a whole segment is left over
  const share = 1 / segments;
  return Math.round((0.5 + (0.5 % share)) * segments);
};

/** mesh.primitive_torus_add: rings about Z from +X, each of them from its outermost point up. A quad starts at its ring's corner */
export function torusMesh(major: number, minor: number, majorSegments: number, minorSegments: number, uvs: boolean): MeshData {
  const me = new MeshData();
  const ring = Array.from({ length: minorSegments }, (_, j): [number, number] => {
    const a = (2 * Math.PI * j) / minorSegments;
    return [f32(major + minor * Math.cos(a)), f32(minor * Math.sin(a))];
  });
  const co: number[] = [];
  const faces: number[][] = [];
  const uv: number[] = [];
  const [u0, v0] = [firstOnMap(majorSegments), firstOnMap(minorSegments)];
  for (let i = 0; i < majorSegments; i++) {
    const [c, s] = turn32((2 * Math.PI * i) / majorSegments);
    const [here, next] = [i * minorSegments, ((i + 1) % majorSegments) * minorSegments];
    const column = (u0 + i) % majorSegments;
    const [left, right] = [column / majorSegments, (column + 1) / majorSegments];
    ring.forEach(([r, z], j) => {
      co.push(c * r, s * r, z);
      const up = (j + 1) % minorSegments;
      faces.push([here + j, next + j, next + up, here + up]);
      const row = (v0 + j) % minorSegments;
      const [low, high] = [row / minorSegments, (row + 1) / minorSegments];
      uv.push(left, low, right, low, right, high, left, high);
    });
  }
  me.co = co;
  me.addFaces(faces);
  me.sharpFace.fill(1);
  me.calcEdges();
  if (uvs) me.uvLayers.push(new UvLayer('UVMap', uv));
  return me;
}

