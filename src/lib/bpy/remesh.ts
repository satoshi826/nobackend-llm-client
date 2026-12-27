// Remesh (VOXEL): the distance to the surface on a grid, then a vertex in each cell the surface crosses and a quad
// for each grid edge it crosses. Blender leaves both to OpenVDB (Apache-2.0); this follows OpenVDB's method, so the
// vertices come out where Blender has them and in its order
import { evalNotes } from './eval-notes';
import { at, dot, f32, type Vec3 } from './math';
import { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { triangulate } from './polyfill';
import { octreeRemesh } from './remesh-octree';
import { BpyError, unsupported } from './scene';

export function remesh(me: MeshData, s: Settings): MeshData {
  const [mode, size] = [s.str('mode'), s.num('voxel_size')];
  const voxels = mode === 'VOXEL';
  if (voxels && !(size > 0)) {
    evalNotes.add('Warning: a Remesh with voxel_size 0 leaves nothing.');
    return new MeshData();
  }
  if (mode === 'SHARP' && s.num('sharpness') < 0.1) throw unsupported('RemeshModifier.sharpness below 0.1', 'Use the mode SMOOTH for rounder edges.');
  const out = voxels ? voxelSurface(me, size, 0) : octreeRemesh(me, { mode, depth: s.num('octree_depth'), share: s.num('scale'), least: s.bool('use_remove_disconnected') ? s.num('threshold') : 0 });
  if (!s.bool('use_smooth_shade')) out.sharpFace.fill(1);
  out.calcEdges();
  return out;
}

/** The surface this many voxels outside a mesh, without edges */
export function voxelSurface(me: MeshData, size: number, outward: number): MeshData {
  const out = new MeshData();
  const tris: number[] = [];
  for (let f = 0; f < me.faceCount; f++) for (const c of triangulate(me, f)) for (let k = 0; k < 3; k++) tris.push(f32(at(me.co, at(me.loopVert, c) * 3 + k) / size));
  if (!tris.length) return out;
  const grid = field(Float64Array.from(tris), size);
  // Beyond one voxel, OpenVDB gives every point the same distance
  if (outward) for (const i of grid.points) grid.dist[i] = Math.min(at(grid.dist, i), size) - outward * size;
  surface(grid, size, out);
  return out;
}

/** Distances on a grid of points one voxel apart, three axes deep: a point's index grows by z, then y, then x */
interface Field {
  /** The point at index 0 */
  origin: Vec3;
  /** How far apart in the arrays neighbors along x, y and z are */
  step: Vec3;
  /** The distance from the surface: negative inside */
  dist: Float32Array;
  /** The points near the surface, lowest first */
  points: Int32Array;
}

/** The most points a grid may have: about 340 along each side of a cube */
const MOST = 4e7;
/** Squared: within this of a point, the surface may cross the cube around it */
const NEAR = 0.75;
/** The distance, in voxels, given to points no triangle is near */
const FAR = 4;

function field(tris: Float64Array, voxel: number): Field {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  tris.forEach((x, i) => {
    lo[i % 3] = Math.min(at(lo, i % 3), x);
    hi[i % 3] = Math.max(at(hi, i % 3), x);
  });
  const origin: Vec3 = [Math.floor(lo[0]) - 4, Math.floor(lo[1]) - 4, Math.floor(lo[2]) - 4];
  const size: Vec3 = [Math.ceil(hi[0]) + 5 - origin[0], Math.ceil(hi[1]) + 5 - origin[1], Math.ceil(hi[2]) + 5 - origin[2]];
  const n = size[0] * size[1] * size[2];
  if (!(n <= MOST)) throw new BpyError('RuntimeError', `Remesh: voxel_size ${+voxel.toPrecision(4)} makes a grid of ${size.join(' x ')} points, more than the ${MOST / 1e6} million this bpy can hold. Use a larger voxel_size.`);
  const step: Vec3 = [size[1] * size[2], size[2], 1];
  const around: number[] = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) around.push(x * step[0] + y * step[1] + z);
  // The point in hand, the triangle asked about and its point nearest to that one: numbers rather than vectors, as
  // there are millions of these
  let px = 0, py = 0, pz = 0;
  const goTo = (i: number) => {
    px = Math.floor(i / step[0]) + origin[0];
    py = Math.floor((i % step[0]) / step[1]) + origin[1];
    pz = (i % step[1]) + origin[2];
  };
  const nearest: Vec3 = [0, 0, 0];

  // From one of each triangle's corners out to the points beside the cubes it may cross
  const d2 = new Float32Array(n).fill(Infinity);
  const closest = new Int32Array(n);
  const seen = new Int32Array(n);
  const found: number[] = [];
  const stack: number[] = [];
  for (let t = 0; t * 9 < tris.length; t++) {
    const visit = (i: number) => {
      seen[i] = t + 1;
      goTo(i);
      closestPoint(tris, t * 9, px, py, pz, nearest);
      const [x, y, z] = [px - nearest[0], py - nearest[1], pz - nearest[2]];
      const d = f32(x * x + y * y + z * z);
      const known = d2[i] ?? 0;
      if (d < known) {
        if (known === Infinity) found.push(i);
        d2[i] = d;
        closest[i] = t;
      }
      return d <= NEAR;
    };
    const first = (Math.floor(at(tris, t * 9)) - origin[0]) * step[0] + (Math.floor(at(tris, t * 9 + 1)) - origin[1]) * step[1] + Math.floor(at(tris, t * 9 + 2)) - origin[2];
    visit(first);
    stack.push(first);
    for (let i = stack.pop(); i !== undefined; i = stack.pop()) for (const o of around) if (seen[i + o] !== t + 1 && visit(i + o)) stack.push(i + o);
  }
  const points = Int32Array.from(found).sort();

  // Outside: the grid's border, what can be reached from there past the points near the surface, and those of these
  // that lie on the same side of the surface as a point so reached
  const REACHED = 1;
  const BESIDE = 2;
  const outside = new Uint8Array(n);
  outside.fill(REACHED, 0, step[0]);
  outside.fill(REACHED, n - step[0]);
  for (let i = step[0]; i < n - step[0]; i++) if (i % step[1] === 0 || i % step[1] === step[1] - 1 || i % step[0] < step[1] || i % step[0] >= step[0] - step[1]) outside[i] = REACHED;
  stack.push(step[0] + step[1] + 1);
  const beside = step.flatMap((o) => [-o, o]);
  for (let i = stack.pop(); i !== undefined; i = stack.pop()) for (const o of beside) {
    if (outside[i + o] || (d2[i + o] ?? 0) <= NEAR) continue;
    outside[i + o] = REACHED;
    stack.push(i + o);
  }
  for (const i of points) {
    if (at(d2, i) > NEAR) continue;
    for (const o of around) {
      if (outside[i + o] !== REACHED) continue;
      goTo(i + o);
      closestPoint(tris, at(closest, i + o) * 9, px, py, pz, nearest);
      const out: Vec3 = [px - nearest[0], py - nearest[1], pz - nearest[2]];
      goTo(i);
      if ((px - nearest[0]) * out[0] + (py - nearest[1]) * out[1] + (pz - nearest[2]) * out[2] <= 0) continue;
      outside[i] = BESIDE;
      break;
    }
  }
  // Where parts overlap, the surface inside the shape does not count: its points have nothing outside beside them.
  // From here on lengths are the mesh's, in 32 bits as OpenVDB has them: which side a point on the surface is on
  // comes down to their rounding
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) raw[i] = (outside[i] ? FAR : -FAR) * voxel;
  for (const i of points) raw[i] = (outside[i] ? 1 : -1) * f32(Math.sqrt(at(d2, i) <= NEAR && !outside[i] && !around.some((o) => outside[i + o]) ? NEAR : at(d2, i))) * voxel;

  // One step toward the distances the surface as a whole gives, which evens out where parts meet. It is taken as seen
  // from 0.8 voxels outside, and only ever inward
  const dist = raw.slice();
  const ease = f32(0.8 * voxel);
  for (const i of points) {
    const v = f32(at(raw, i) - ease);
    let slope = 0;
    for (const o of step) {
      const back = (raw[i] ?? 0) - (raw[i - o] ?? 0);
      const on = (raw[i + o] ?? 0) - (raw[i] ?? 0);
      slope += v > 0 ? Math.max(Math.max(back, 0) ** 2, Math.min(on, 0) ** 2) : Math.max(Math.min(back, 0) ** 2, Math.max(on, 0) ** 2);
    }
    const next = f32(v - (v / Math.sqrt(v * v + slope)) * (Math.sqrt(slope) - voxel));
    dist[i] = Math.min(v, next) + f32(ease - 1e-7);
  }
  return { origin, step, dist, points };
}

/**
 * The point closest to p of the triangle whose nine numbers start at i (Ericson, Real-Time Collision Detection, 5.1.5),
 * written to q. This and what else runs for every point uses `?? 0` and not at(), which reads every kind of array and
 * so is slow here
 */
function closestPoint(tris: Float64Array, i: number, px: number, py: number, pz: number, q: Vec3): void {
  const ax = tris[i] ?? 0, ay = tris[i + 1] ?? 0, az = tris[i + 2] ?? 0;
  const bx = tris[i + 3] ?? 0, by = tris[i + 4] ?? 0, bz = tris[i + 5] ?? 0;
  const cx = tris[i + 6] ?? 0, cy = tris[i + 7] ?? 0, cz = tris[i + 8] ?? 0;
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const d1 = abx * (px - ax) + aby * (py - ay) + abz * (pz - az);
  const d2 = acx * (px - ax) + acy * (py - ay) + acz * (pz - az);
  const d3 = abx * (px - bx) + aby * (py - by) + abz * (pz - bz);
  const d4 = acx * (px - bx) + acy * (py - by) + acz * (pz - bz);
  const d5 = abx * (px - cx) + aby * (py - cy) + abz * (pz - cz);
  const d6 = acx * (px - cx) + acy * (py - cy) + acz * (pz - cz);
  const va = d3 * d6 - d5 * d4;
  const vb = d5 * d2 - d1 * d6;
  const vc = d1 * d4 - d3 * d2;
  // How much of the way along each of two sides from a corner: a corner, a side or the inside
  let ox = ax, oy = ay, oz = az, s = 0, t = 0;
  if (d1 <= 0 && d2 <= 0) s = 0;
  else if (d3 >= 0 && d4 <= d3) [ox, oy, oz] = [bx, by, bz];
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) s = d1 / (d1 - d3);
  else if (d6 >= 0 && d5 <= d6) [ox, oy, oz] = [cx, cy, cz];
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) t = d2 / (d2 - d6);
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const u = (d4 - d3) / (d4 - d3 + (d5 - d6));
    q[0] = bx + (cx - bx) * u;
    q[1] = by + (cy - by) * u;
    q[2] = bz + (cz - bz) * u;
    return;
  } else {
    const k = 1 / (va + vb + vc);
    q[0] = ax + abx * vb * k + acx * vc * k;
    q[1] = ay + aby * vb * k + acy * vc * k;
    q[2] = az + abz * vb * k + acz * vc * k;
    return;
  }
  q[0] = ox + abx * s + acx * t;
  q[1] = oy + aby * s + acy * t;
  q[2] = oz + abz * s + acz * t;
}

// The cells ---------------------------------------------------------------------------------------------------

/** A cell's corners and edges, numbered as OpenVDB numbers them */
const CORNERS: Vec3[] = [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]];
const EDGES: [number, number][] = [[0, 1], [1, 2], [3, 2], [0, 3], [4, 5], [5, 6], [7, 6], [4, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
const FACES = [[0, 3, 7, 4], [1, 2, 6, 5], [0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [3, 2, 6, 7]];

interface Cell {
  /** The piece of surface each crossed edge is on, from 0; -1 for an edge not crossed */
  piece: number[];
  pieces: number;
  /** The only face with inside corners at one diagonal and outside corners at the other, if there is one */
  mixed: number;
}
/** How the surface runs through a cell, by which corners are inside (a bit each), its mixed faces joining the inside or cutting it */
const cells: (Cell | undefined)[] = [];
function cellOf(signs: number, cut: boolean): Cell {
  const known = cells[signs * 2 + Number(cut)];
  if (known) return known;
  const inside = (c: number) => (signs >> c) & 1;
  const piece = EDGES.map(([a, b], e) => (inside(a) === inside(b) ? -1 : e));
  const join = (es: number[]) => {
    const [a = 0, b = 0] = es.map((e) => at(piece, e));
    piece.forEach((x, e) => {
      if (x === Math.max(a, b)) piece[e] = Math.min(a, b);
    });
  };
  const mixed: number[] = [];
  FACES.forEach((face, f) => {
    const crossed = EDGES.flatMap(([a, b], e) => (face.includes(a) && face.includes(b) && inside(a) !== inside(b) ? [e] : []));
    if (crossed.length === 2) join(crossed);
    if (crossed.length !== 4) return;
    mixed.push(f);
    // The surface goes around the two inside corners when it cuts them apart, else around the two outside ones
    for (const c of face) if (inside(c) === Number(cut)) join(crossed.filter((e) => EDGES[e]?.includes(c)));
  });
  const names = [...new Set(piece.filter((x) => x >= 0))].sort((a, b) => a - b);
  const cell = { piece: piece.map((x) => names.indexOf(x)), pieces: names.length, mixed: mixed.length === 1 ? (mixed[0] ?? -1) : -1 };
  cells[signs * 2 + Number(cut)] = cell;
  return cell;
}
/** Whether the surface may cut a cell's mixed face: it has one, and at most three corners inside */
const mayCut = (signs: number, cell: Cell): boolean => cell.mixed >= 0 && CORNERS.filter((_, c) => (signs >> c) & 1).length < 4;

/** The surface where the field is 0: its vertices and quads added to a mesh */
function surface({ origin, step, dist, points }: Field, voxel: number, out: MeshData): void {
  const [x, y, z] = step;
  const offset = CORNERS.map((c) => dot(c, step));
  const signsAt = (i: number) => {
    let bits = 0;
    for (let c = 0; c < 8; c++) if ((dist[i + (offset[c] ?? 0)] ?? 0) < 0) bits |= 1 << c;
    return bits;
  };
  /** Across each of a cell's faces */
  const across = [-x, x, -y, y, -z, z];
  const place = (i: number): Vec3 => [Math.floor(i / x) + origin[0], Math.floor((i % x) / y) + origin[1], (i % y) + origin[2]];
  // The cells in OpenVDB's order: by blocks of 8 points a side, those by blocks of blocks
  const blocks = new Map<number, { at: Vec3; cells: number[] }>();
  for (const i of points) {
    const signs = signsAt(i);
    if (signs === 0 || signs === 255) continue;
    const p = place(i);
    const block: Vec3 = [p[0] >> 3, p[1] >> 3, p[2] >> 3];
    const key = (block[0] * 0x20000 + block[1]) * 0x20000 + block[2];
    const list = blocks.get(key);
    if (list) list.cells.push(i);
    else blocks.set(key, { at: block, cells: [i] });
  }
  const order = [...blocks.values()].sort((p, q) => {
    for (const by of [9, 4, 0]) for (let k = 0; k < 3; k++) {
      const d = (at(p.at, k) >> by) - (at(q.at, k) >> by);
      if (d) return d;
    }
    return 0;
  }).flatMap((b) => b.cells);

  /** The first vertex of each cell, and which of its own each edge has */
  const vertices = new Map<number, { first: number; piece: number[] }>();
  for (const i of order) {
    const signs = signsAt(i);
    let cell = cellOf(signs, false);
    // Two cells with a mixed face between them cut it, unless either has more on the inside
    if (mayCut(signs, cell)) {
      const beside = signsAt(i + at(across, cell.mixed));
      if (mayCut(beside, cellOf(beside, false))) cell = cellOf(signs, true);
    }
    vertices.set(i, { first: out.vertCount, piece: cell.piece });
    const p = place(i);
    // A vertex is the mean of the points where its piece crosses the cell's edges
    for (let g = 0; g < cell.pieces; g++) {
      const sum: Vec3 = [0, 0, 0];
      let n = 0;
      for (let e = 0; e < 12; e++) {
        if (cell.piece[e] !== g) continue;
        n++;
        const [a, b] = EDGES[e] ?? [0, 0];
        const da = at(dist, i + at(offset, a));
        const t = da / (da - at(dist, i + at(offset, b)));
        for (let k = 0; k < 3; k++) {
          const from = CORNERS[a]?.[k] ?? 0;
          sum[k] = at(sum, k) + from + ((CORNERS[b]?.[k] ?? 0) - from) * t;
        }
      }
      const place = (k: number): number => (at(p, k) + at(sum, k) / n) * voxel;
      out.addVert(place(0), place(1), place(2));
    }
  }
  // Around the edge from a point along each axis: the four cells beside it, and which of their edges it is
  const RINGS: { along: number; ring: [number, number][] }[] = [
    { along: x, ring: [[0, 0], [-z, 2], [-y - z, 6], [-y, 4]] },
    { along: y, ring: [[0, 8], [-x, 9], [-x - z, 10], [-z, 11]] },
    { along: z, ring: [[-x, 1], [0, 3], [-y, 7], [-x - y, 5]] }
  ];
  const faces: number[][] = [];
  for (const i of order) for (const { along, ring } of RINGS) {
    const inside = at(dist, i) < 0;
    if (inside === at(dist, i + along) < 0) continue;
    const quad = ring.flatMap(([o, e]) => {
      const v = vertices.get(i + o);
      return v ? [v.first + at(v.piece, e)] : [];
    });
    const [a = 0, b = 0, c = 0, d = 0] = quad;
    faces.push(inside ? [b, a, d, c] : [a, b, c, d]);
  }
  out.addFaces(faces);
}
