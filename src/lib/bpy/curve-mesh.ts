// A curve object's mesh, as Blender makes it. Text and 2D curves are outlines (outline.ts). A 3D curve has a round
// bevel: a ring of the bevel's points around each sample of a spline, turned with the least twist along the curve,
// rings joined by quads, the ends closed when use_fill_caps is on
import { type Vec3 } from './math';
import { MeshData } from './mesh';
import { outlineMesh } from './outline';
import { TextCurve, unsupported, type Curve } from './scene';
import { distinct, samples } from './spline';
import { letters } from './text';

type Quat = [number, number, number, number];

export function curveToMesh(c: Curve): MeshData {
  if (c instanceof TextCurve) return outlineMesh(c, letters(c));
  if (c.dimensions === '2D') return outlineMesh(c, [c.splines]);
  const me = new MeshData();
  const uv: number[] = [];
  if (c.fillFront || c.fillBack) throw unsupported(`fill_mode = '${c.fillMode}' on a 3D curve`, "Use fill_mode = 'FULL', or dimensions = '2D' for a filled shape.");
  if (c.offset !== 0) throw unsupported('offset on a 3D curve', "Use dimensions = '2D', or move the points.");
  if (c.extrude !== 0) throw unsupported('curve.extrude', 'Use bevel_depth for a round tube, or build the shape as a mesh.');
  for (const s of c.splines) {
    const cyclic = s.useCyclicU;
    const { pts: all, first, last } = samples(s);
    const pts = c.bevelDepth > 0 ? distinct(all, cyclic) : all;
    if (pts.length < 2) continue;
    const base = me.vertCount;
    if (c.bevelDepth <= 0) {
      for (const p of pts) me.co.push(...p.co);
      for (let i = 0; i + 1 < pts.length; i++) {
        me.edges.push(base + i, base + i + 1);
        me.sharpEdge.push(false);
      }
      if (cyclic) {
        me.edges.push(base + pts.length - 1, base);
        me.sharpEdge.push(false);
      }
      continue;
    }
    const n = pts.length;
    // The tangent at each sample: the ends along their handles, the rest halfway between the two segments
    const dirs = pts.map((p, i) => {
      const prev = pts[i - 1] ?? (cyclic ? pts[n - 1] : undefined);
      const next = pts[i + 1] ?? (cyclic ? pts[0] : undefined);
      if (!prev) return norm(first && len(first) > 0 ? first : sub(at2(pts, 1).co, p.co));
      if (!next) return norm(last && len(last) > 0 ? last : sub(p.co, prev.co));
      return norm(add(norm(sub(p.co, prev.co)), norm(sub(next.co, p.co))));
    });
    // A closed tube's frame starts at its last sample
    const from = at2(dirs, cyclic ? n - 1 : 0);
    const qs: Quat[] = [qmul(between(from, at2(dirs, 0)), vecToQuat(from))];
    for (let i = 1; i < n; i++) qs.push(qmul(between(at2(dirs, i - 1), at2(dirs, i)), at2(qs, i - 1)));
    if (cyclic) {
      // Carried on to the start, the frame comes back turned: every ring takes its share of that,
      // counted, as in Blender, from two samples before the first
      const back = rotate(qmul(between(at2(dirs, n - 1), at2(dirs, 0)), at2(qs, n - 1)), [0, 0, 1]);
      const start = rotate(at2(qs, 0), [0, 0, 1]);
      const turn = Math.atan2(dot(cross(back, start), at2(dirs, 0)), dot(back, start));
      qs.forEach((q, i) => {
        qs[i] = qmul(axisAngle(at2(dirs, i), (turn * (i + 2)) / n), q);
      });
    }
    const nr = 4 + 2 * c.bevelResolution;
    const ring = (i: number): Vec3[] => {
      const p = at2(pts, i);
      const q = at2(qs, i);
      const side = rotate(q, [0, 0, 1]);
      const up = rotate(q, [1, 0, 0]);
      const r = c.bevelDepth * p.radius;
      return Array.from({ length: nr }, (_, k) => {
        const th = ((k + 1) * 2 * Math.PI) / nr + p.tilt;
        return add(p.co, add(scale(side, r * Math.cos(th)), scale(up, r * Math.sin(th))));
      });
    };
    const rings = Array.from({ length: n }, (_, i) => ring(i));
    const mat = s.materialIndex;
    const smooth = s.useSmooth;
    const face = (vs: number[], uvs: number[]) => {
      me.addFaces([vs]);
      me.sharpFace[me.faceCount - 1] = !smooth;
      me.materialIndex[me.faceCount - 1] = mat;
      uv.push(...uvs);
    };
    let v = base;
    if (c.useFillCaps && !cyclic) {
      const cap = (first: number, tri: number[]) => face(tri.map((k) => first + k), tri.flatMap((k) => [k / (nr - 1), 0]));
      const end = v;
      for (const p of at2(rings, n - 1)) me.co.push(...p);
      const start = end + nr;
      for (const p of at2(rings, 0)) me.co.push(...p);
      const tris = capTriangles(nr);
      for (const t of tris) cap(end, t);
      for (const [a, b, c] of tris) cap(start, [b, a, c]);
      v = start + nr;
    }
    for (const r of rings) for (const p of r) me.co.push(...p);
    const steps = cyclic ? n : n - 1;
    for (let i = 0; i < steps; i++) {
      const a = v + i * nr;
      const b = v + ((i + 1) % n) * nr;
      const u0 = i / steps;
      const u1 = (i + 1) / steps;
      for (let k = 0; k < nr; k++) {
        const j = (k + nr - 1) % nr;
        const vk = (k === 0 ? nr : k) / nr;
        const vj = j / nr;
        face([a + k, b + k, b + j, a + j], [u0, vk, u1, vk, u1, vj, u0, vj]);
      }
    }
  }
  me.calcEdges();
  if (me.faceCount) me.uvLayers = [{ name: 'UVMap', uv }];
  return me;
}

/**
 * How Blender cuts a round cap: in a zigzag from its lowest point up. The points are on one circle, where only rounding
 * decides between two cuts; these are the ones it makes in most directions
 */
function capTriangles(n: number): [number, number, number][] {
  const lowest = Math.ceil((n * 3) / 4) - 1;
  let [a, b] = [(lowest + 1) % n, lowest - 1];
  const tris: [number, number, number][] = [[a, b, lowest]];
  for (let next = n === 8 || n === 12; tris.length < n - 2; next = !next) {
    if (next) {
      const on = (a + 1) % n;
      tris.push([on, b, a]);
      a = on;
    } else {
      tris.push([a, b - 1, b]);
      b--;
    }
  }
  return tris;
}

// Vectors and rotations -----------------------------------------------------------------------------------------

const at2 = <T>(a: readonly T[], i: number): T => {
  const x = a[i];
  if (x === undefined) throw new RangeError(`index ${i} of ${a.length}`);
  return x;
};
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 0 ? scale(a, 1 / l) : a;
};
const qmul = (a: Quat, b: Quat): Quat => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]
];
function rotate(q: Quat, v: Vec3): Vec3 {
  const r = qmul(qmul(q, [0, v[0], v[1], v[2]]), [q[0], -q[1], -q[2], -q[3]]);
  return [r[1], r[2], r[3]];
}
const axisAngle = (axis: Vec3, a: number): Quat => {
  const s = Math.sin(a / 2);
  return [Math.cos(a / 2), axis[0] * s, axis[1] * s, axis[2] * s];
};
/** The rotation taking one direction to another the shortest way */
function between(a: Vec3, b: Vec3): Quat {
  const axis = cross(a, b);
  const l = len(axis);
  return l < 1e-12 ? [1, 0, 0, 0] : axisAngle(scale(axis, 1 / l), Math.acos(Math.max(-1, Math.min(1, dot(a, b)))));
}
/** The first sample's frame: Y along the tangent, then turned about it to bring X up, as Blender starts the twist */
function vecToQuat(dir: Vec3): Quat {
  const way = norm(dir);
  // Straight up or down nothing but rounding turns it: down, Blender's comes out as if leaning to -Y
  const t: Vec3 = Math.hypot(way[0], way[1]) < 1e-7 ? [0, way[2] < 0 ? -1e-9 : 0, way[2]] : way;
  const nor0: Vec3 = [t[2], 0, -t[0]];
  const nor: Vec3 = Math.abs(t[0]) + Math.abs(t[2]) < 1e-4 ? [nor0[0], nor0[1], 1] : nor0;
  let q = axisAngle(norm(nor), Math.acos(Math.max(-1, Math.min(1, t[1]))));
  const z = rotate(q, [0, 0, 1]);
  const angle = -0.5 * Math.atan2(z[2], z[0]);
  q = qmul([Math.cos(angle), t[0] * Math.sin(angle), t[1] * Math.sin(angle), t[2] * Math.sin(angle)], q);
  return q;
}
