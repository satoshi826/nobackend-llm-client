// A curve object's mesh, as Blender makes it from a curve with a round bevel: each spline sampled (a Bézier segment
// at resolution_u steps, a poly spline at its points), a ring of the bevel's points around each sample, turned with
// the least twist along the curve, rings joined by quads, the ends closed when use_fill_caps is on
import { at, type Vec3 } from './math';
import { MeshData } from './mesh';
import { unsupported, type BezierPoint, type Curve, type Spline } from './scene';

type Quat = [number, number, number, number];

/** Blender's automatic handles for the points of a Bézier spline whose handles are AUTO or VECTOR */
export function calcHandles(s: Spline): void {
  const ps = s.bezierPoints;
  const n = ps.length;
  ps.forEach((b, i) => {
    const prev = ps[i - 1] ?? (s.useCyclicU ? ps[n - 1] : undefined);
    const next = ps[i + 1] ?? (s.useCyclicU ? ps[0] : undefined);
    const p = b.co;
    const p0 = prev ? prev.co : next ? sub(scale(p, 2), next.co) : p;
    const p2 = next ? next.co : prev ? sub(scale(p, 2), prev.co) : p;
    const da = sub(p, p0);
    const db = sub(p2, p);
    const la = len(da);
    const lb = len(db);
    if (b.handleLeftType === 'AUTO' || b.handleRightType === 'AUTO') {
      const t = add(la > 0 ? scale(da, 1 / la) : [0, 0, 0], lb > 0 ? scale(db, 1 / lb) : [0, 0, 0]);
      const l = len(t) * 2.5614;
      if (l > 0) {
        if (b.handleLeftType === 'AUTO') b.handleLeft = sub(p, scale(t, la / l));
        if (b.handleRightType === 'AUTO') b.handleRight = add(p, scale(t, lb / l));
      }
    }
    if (b.handleLeftType === 'VECTOR') b.handleLeft = add(p, scale(da, -1 / 3));
    if (b.handleRightType === 'VECTOR') b.handleRight = add(p, scale(db, 1 / 3));
    if (b.handleLeftType === 'ALIGNED' && b.handleRightType !== 'ALIGNED') b.handleLeft = sub(p, scale(norm(sub(b.handleRight, p)), len(sub(b.handleLeft, p))));
    if (b.handleRightType === 'ALIGNED' && b.handleLeftType !== 'ALIGNED') b.handleRight = sub(p, scale(norm(sub(b.handleLeft, p)), len(sub(b.handleRight, p))));
  });
}

interface Sample {
  co: Vec3;
  radius: number;
  tilt: number;
}

/** A spline's samples along its length, with the tangents at its two ends */
function samples(s: Spline): { pts: Sample[]; first?: Vec3; last?: Vec3 } {
  if (s.type === 'POLY') return { pts: s.points.map((p) => ({ co: [p.co[0], p.co[1], p.co[2]], radius: p.radius, tilt: p.tilt })) };
  if (s.type !== 'BEZIER') throw unsupported(`A ${s.type} spline`, "Use 'BEZIER' or 'POLY' splines.");
  calcHandles(s);
  const ps = s.bezierPoints;
  const res = Math.max(1, s.resolutionU);
  const pts: Sample[] = [];
  // A closed spline starts with the segment that closes it
  for (let i = s.useCyclicU ? -1 : 0; i + 1 < ps.length; i++) {
    const a = ps.at(i);
    const d = ps[i + 1];
    if (!a || !d) continue;
    for (let k = 0; k < res; k++) pts.push(bezier(a, d, k / res));
  }
  const end = ps[ps.length - 1];
  if (!s.useCyclicU && end) pts.push({ co: [...end.co], radius: end.radius, tilt: end.tilt });
  const start = ps[0];
  return { pts, first: start && sub(start.handleRight, start.co), last: end && sub(end.co, end.handleLeft) };
}

function bezier(a: BezierPoint, d: BezierPoint, t: number): Sample {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  const b = a.handleRight;
  const c = d.handleLeft;
  const co: Vec3 = [0, 0, 0];
  for (let j = 0; j < 3; j++) co[j] = w0 * at(a.co, j) + w1 * at(b, j) + w2 * at(c, j) + w3 * at(d.co, j);
  return { co, radius: a.radius + (d.radius - a.radius) * t, tilt: a.tilt + (d.tilt - a.tilt) * t };
}

export function curveToMesh(c: Curve): MeshData {
  const me = new MeshData();
  const uv: number[] = [];
  if (c.dimensions !== '3D' && (c.bevelDepth > 0 || c.extrude > 0)) throw unsupported("A 2D curve with a bevel or extrusion", "Set curve.dimensions = '3D'.");
  if (c.extrude !== 0) throw unsupported('curve.extrude', 'Use bevel_depth for a round tube, or build the shape as a mesh.');
  for (const s of c.splines) {
    const { pts, first, last } = samples(s);
    if (pts.length < 2) continue;
    const cyclic = s.useCyclicU;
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
      const capUv = (k: number) => [k / (nr - 1), 0];
      const end = v;
      for (const p of at2(rings, n - 1)) me.co.push(...p);
      const start = end + nr;
      for (const p of at2(rings, 0)) me.co.push(...p);
      const ks = Array.from({ length: nr }, (_, k) => k);
      face(ks.map((k) => end + k), ks.flatMap(capUv));
      const back = [...ks].reverse();
      face(back.map((k) => start + k), back.flatMap(capUv));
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
  const t = norm(dir);
  const nor0: Vec3 = [t[2], 0, -t[0]];
  const nor: Vec3 = Math.abs(t[0]) + Math.abs(t[2]) < 1e-4 ? [nor0[0], nor0[1], 1] : nor0;
  let q = axisAngle(norm(nor), Math.acos(Math.max(-1, Math.min(1, t[1]))));
  const z = rotate(q, [0, 0, 1]);
  const angle = -0.5 * Math.atan2(z[2], z[0]);
  q = qmul([Math.cos(angle), t[0] * Math.sin(angle), t[1] * Math.sin(angle), t[2] * Math.sin(angle)], q);
  return q;
}
