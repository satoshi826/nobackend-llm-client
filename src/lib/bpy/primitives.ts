// Blender's primitives (bmesh.ops.create_* and the mesh.primitive_*_add operators): the same vertices, faces, corner
// order, edges and UVs as Blender 5.3 makes them, built into a BMesh through a matrix
import { UvLayer } from './columns';
import { add, at, f32, f32v, scale, sub, transformPoint, type Mat4, type Vec3 } from './math';
import { doubleTargets } from './doubles';
import { BMesh, BMVert, weld, type BMFace } from './bmesh';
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

export function createCircle(bm: BMesh, m: Mat4, segments: number, radius: number, fill: Fill, calcUvs: boolean): BMVert[] {
  const center = fill === 'TRIFAN' ? vert(bm, m, [0, 0, 0]) : undefined;
  const ring: BMVert[] = [];
  const r = f32(radius);
  const pos = (i: number): Vec3 => {
    const [x, y] = unitCircle(i, segments);
    return [f32(-r * x), f32(r * y), 0];
  };
  const uvOf = (i: number) => {
    const a = (2 * Math.PI * i) / segments;
    return [0.5 - 0.5 * Math.sin(a), 0.5 + 0.5 * Math.cos(a)];
  };
  for (let i = 0; i < segments; i++) {
    const v = vert(bm, m, pos(i));
    const prev = ring[ring.length - 1];
    ring.push(v);
    if (prev) {
      bm.newEdge(v, prev, false);
      if (center) {
        bm.newEdge(v, center, false);
        const f = bm.newFace([center, prev, v], false);
        if (calcUvs) setUv(bm, f, [0.5, 0.5, ...uvOf(i - 1), ...uvOf(i)]);
      }
    }
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first && last && first !== last) {
    bm.newEdge(first, last, false);
    if (center) {
      const f = bm.newFace([center, last, first], false);
      if (calcUvs) setUv(bm, f, [0.5, 0.5, ...uvOf(segments - 1), ...uvOf(0)]);
    } else if (fill === 'NGON') {
      const f = bm.newFace(ring, false);
      if (calcUvs) setUv(bm, f, ring.flatMap((_, i) => uvOf(i)));
    }
  }
  return center ? [center, ...ring] : ring;
}

/**
 * create_cone (and the cylinder and cone operators): rings at the bottom (radius1) and top (radius2); a ring of
 * radius 0 is one vertex. Caps are n-gons or triangle fans. The corner and edge orders are Blender's, which come out
 * of its building the caps as fans and dissolving them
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

/** How near the copies of a point have to be, against the sphere's radius */
const MERGE = 1e-5;

/** create_uvsphere: the poles and rings of each meridian, from the top */
export function createUvSphere(bm: BMesh, m: Mat4, u: number, v: number, radius: number, calcUvs: boolean): BMVert[] {
  // A half circle turned about its lower pole in u steps; then the poles' copies merge, and the last half circle with
  // the first. The steps are in 32 bits, as their rounding decides which copy stays, and so the order of the vertices
  const R = f32(radius);
  if (!R) return [vert(bm, m, [0, 0, 0])];
  const turn = f32((2 * Math.PI) / u);
  const c = f32(Math.cos(turn));
  const s = f32(Math.sin(turn));
  const zz = f32(f32(1 - c) + c);
  const drop = f32(f32(zz * R) - R);
  let arc = Array.from({ length: v + 1 }, (_, r): Vec3 => {
    const [y, z] = unitCircle(r, 2 * v);
    return [0, f32(R * y), f32(R * z)];
  });
  const points: Vec3[] = [];
  for (let j = 0; j <= u; j++) {
    points.push(...arc);
    arc = arc.map(([x, y, z]): Vec3 => [f32(f32(c * x) + f32(s * y)), f32(f32(-s * x) + f32(c * y)), f32(f32(zz * z) + drop)]);
  }
  // Made and merged apart, then given to the mesh in the order that leaves
  const own = new BMesh();
  if (calcUvs) own.uvLayers = [''];
  let last = arc.map((_, r) => own.newVert(point(points, r)));
  const made = [...last];
  last.slice(1).forEach((x, r) => own.newEdge(last[r] ?? x, x));
  const k = Math.floor((3 * u) / 4);
  for (let j = 0; j < u; j++) {
    const next = last.map((_, r) => own.newVert(point(points, (j + 1) * (v + 1) + r)));
    next.slice(1).forEach((x, r) => own.newEdge(next[r] ?? x, x));
    const a = (((k - j) % u) + u) % u || u;
    const uv = (side: number, r: number) => [r % v ? (a - side) / u : (2 * a - 1) / u / 2, 1 - r / v];
    // From the lower pole up
    for (let r = v - 1; r >= 0; r--) {
      const f = own.newFace([...last.slice(r, r + 2).reverse(), ...next.slice(r, r + 2)], false);
      if (calcUvs) setUv(own, f, [...uv(0, r + 1), ...uv(0, r), ...uv(1, r), ...uv(1, r + 1)]);
    }
    made.push(...next);
    last = next;
  }
  const into = new Map<BMVert, BMVert>();
  for (const [i, t] of doubleTargets(points, MERGE * radius)) {
    const [x, y] = [made[i], made[t]];
    if (x && y) into.set(x, y);
  }
  weld(own, into);
  const verts = new Map(own.verts.all.map((x) => [x, vert(bm, m, x.co)]));
  const to = (x: BMVert): BMVert => verts.get(x) ?? x;
  for (const e of own.edges.all) bm.newEdge(to(e.v1), to(e.v2), false);
  for (const f of own.faces.all) {
    const copy = bm.newFace(f.verts.map(to), false);
    if (calcUvs) setUv(bm, copy, f.uv.get('') ?? []);
  }
  return [...verts.values()];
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
/** An eleventh, rounded up as Blender's table has it, and the rows */
const icoAcross = (x: number) => Math.ceil((x / 11) * 1e6) / 1e6;
const ICO_ROWS = [0, 0.157461, 0.314921, 0.472382];

const point = (ps: Vec3[], i: number): Vec3 => ps[i] ?? [0, 0, 0];

/** create_icosphere: an icosahedron, each edge cut in 2^(subdivisions - 1), the new points moved onto the sphere */
export function createIcosphere(bm: BMesh, m: Mat4, subdivisions: number, radius: number, calcUvs: boolean): BMVert[] {
  const n = 2 ** (Math.max(1, subdivisions) - 1);
  const size = f32(radius);
  const unit = f32(size / 200);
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
  const corners = ICO_VERTS.map((p): Vec3 => f32v(scale(f32v(scale(p, 200)), unit)));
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

/** A 32-bit angle within half a turn of zero, as mathutils takes one */
function turned(a: number): number {
  const [half, turn] = [f32(Math.PI), f32(2 * Math.PI)];
  const x = f32(f32(a) + half);
  return f32(x - turn * Math.floor(x / turn) - half);
}

/** The torus operator's mesh (Blender's add_mesh_torus.py), with its UVs */
export function torusMesh(majorR: number, minorR: number, majorSeg: number, minorSeg: number): MeshData {
  const me = new MeshData();
  const faces: number[][] = [];
  const tot = majorSeg * minorSeg;
  let i1 = 0;
  for (let mi = 0; mi < majorSeg; mi++) {
    const a = turned((mi / majorSeg) * 2 * Math.PI);
    const c = f32(Math.cos(a)), s = f32(Math.sin(a));
    for (let ni = 0; ni < minorSeg; ni++) {
      const b = (2 * Math.PI * ni) / minorSeg;
      const x = f32(f32(majorR) + Math.cos(b) * f32(minorR));
      me.addVert(c * x, s * x, Math.sin(b) * f32(minorR));
      let i2: number, i3: number, i4: number;
      if (ni + 1 === minorSeg) {
        i2 = mi * minorSeg;
        i3 = i1 + minorSeg;
        i4 = i2 + minorSeg;
      } else {
        i2 = i1 + 1;
        i3 = i1 + minorSeg;
        i4 = i3 + 1;
      }
      faces.push([i1, i3 % tot, i4 % tot, i2 % tot]);
      i1++;
    }
  }
  me.addFaces(faces);
  me.calcEdges();
  const uv = new Float32Array(me.loopCount * 2);
  const uStep = 1 / majorSeg, vStep = 1 / minorSeg;
  const uInit = 0.5 + (0.5 % uStep), vInit = 0.5 + (0.5 % vStep);
  const uWrap = 1 - uStep / 2, vWrap = 1 - vStep / 2;
  let f = 0;
  let uPrev = uInit, uNext = uPrev + uStep;
  for (let mi = 0; mi < majorSeg; mi++) {
    let vPrev = vInit, vNext = vPrev + vStep;
    for (let ni = 0; ni < minorSeg; ni++) {
      const l = f * 4;
      const set = (k: number, u: number, v: number) => {
        uv[(l + k) * 2] = u;
        uv[(l + k) * 2 + 1] = v;
      };
      set(0, uPrev, vPrev);
      set(1, uNext, vPrev);
      set(3, uPrev, vNext);
      set(2, uNext, vNext);
      vPrev = vNext > vWrap ? vNext - 1 : vNext;
      vNext = vPrev + vStep;
      f++;
    }
    uPrev = uNext > uWrap ? uNext - 1 : uNext;
    uNext = uPrev + uStep;
  }
  me.uvLayers = [new UvLayer('UVMap', uv)];
  // The operator makes its faces flat
  me.sharpFace.fill(1);
  return me;
}

