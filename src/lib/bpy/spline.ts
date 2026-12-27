// A curve's splines: Blender's automatic handles, and the points a spline is drawn through (a Bézier segment at
// resolution_u steps, a poly spline at its points, a NURBS spline at places spaced evenly over its knots)
import { add, at, cross, dot, length, normalize, scale, sub, type Quat, type Vec3 } from './math';
import { evalNotes } from './eval-notes';
import type { BezierPoint, Curve, Spline, SplinePoint } from './scene';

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
    const la = length(da);
    const lb = length(db);
    if (b.handleLeftType === 'AUTO' || b.handleRightType === 'AUTO') {
      const t = add(la > 0 ? scale(da, 1 / la) : [0, 0, 0], lb > 0 ? scale(db, 1 / lb) : [0, 0, 0]);
      const l = length(t) * 2.5614;
      if (l > 0) {
        // A handle is at most five times as long as the other; a neighbor in the same place counts as 1 away
        const [a, d] = [la || 1, lb || 1];
        if (b.handleLeftType === 'AUTO') b.handleLeft = sub(p, scale(t, Math.min(a, 5 * d) / l));
        if (b.handleRightType === 'AUTO') b.handleRight = add(p, scale(t, Math.min(d, 5 * a) / l));
      }
    }
    if (b.handleLeftType === 'VECTOR') b.handleLeft = add(p, scale(da, -1 / 3));
    if (b.handleRightType === 'VECTOR') b.handleRight = add(p, scale(db, 1 / 3));
    // Of two aligned handles the left one follows the right one, unless it is selected
    const leads = b.handleLeftType !== 'FREE' && (b.handleLeftType !== 'ALIGNED' || (b.handleRightType === 'ALIGNED' && b.selected?.[0]));
    if (b.handleLeftType === 'ALIGNED' && b.handleRightType !== 'FREE' && !leads) b.handleLeft = sub(p, scale(normalize(sub(b.handleRight, p)), length(sub(b.handleLeft, p))));
    if (b.handleRightType === 'ALIGNED' && leads) b.handleRight = sub(p, scale(normalize(sub(b.handleLeft, p)), length(sub(b.handleRight, p))));
  });
}

/** A point of a spline as it is drawn */
export interface Sample {
  co: Vec3;
  radius: number;
  tilt: number;
  /** Which step from one of the spline's points to the next it starts or lies in */
  segment: number;
}

/** A spline's samples along its length, with the tangents at its two ends; a straight part between two vector handles is one step */
export function samples(s: Spline): { pts: Sample[]; first?: Vec3; last?: Vec3 } {
  if (s.type === 'POLY') return { pts: s.points.map((p, i) => ({ co: [p.co[0], p.co[1], p.co[2]], radius: p.radius, tilt: p.tilt, segment: i })) };
  if (s.type === 'NURBS') {
    const way = (a?: SplinePoint, b?: SplinePoint): Vec3 | undefined => a && b && [b.co[0] - a.co[0], b.co[1] - a.co[1], b.co[2] - a.co[2]];
    return { pts: nurbs(s), first: way(s.points[0], s.points[1]), last: way(s.points.at(-2), s.points.at(-1)) };
  }
  calcHandles(s);
  const ps = s.bezierPoints;
  const res = Math.max(1, s.resolutionU);
  const pts: Sample[] = [];
  // A closed spline starts with the segment that closes it
  for (let i = s.useCyclicU ? -1 : 0; i + 1 < ps.length; i++) {
    const a = ps.at(i);
    const d = ps[i + 1];
    if (!a || !d) continue;
    const steps = a.handleRightType === 'VECTOR' && d.handleLeftType === 'VECTOR' ? 1 : res;
    for (let k = 0; k < steps; k++) pts.push(bezier(a, d, k / steps, i));
  }
  const end = ps[ps.length - 1];
  if (!s.useCyclicU && end) pts.push({ co: [...end.co], radius: end.radius, tilt: end.tilt, segment: ps.length - 1 });
  const start = ps[0];
  return { pts, first: start && sub(start.handleRight, start.co), last: end && sub(end.co, end.handleLeft) };
}

/**
 * A NURBS spline's samples: resolution_u for each step from point to point, spaced evenly over its knots. A spline that
 * reaches its ends has its first and last knot as often as its order, one with a Bézier curve's knots each knot once
 * less. Where the points do not fit such knots, there is no curve
 */
function nurbs(s: Spline): Sample[] {
  const n = s.points.length;
  const order = Math.min(s.orderU, n);
  if (n < 2 || (s.useBezierU && (s.useCyclicU ? n % (order - 1) > 0 : !s.useEndpointU && n <= order))) return [];
  const points = s.useCyclicU ? [...s.points, ...s.points.slice(0, s.useEndpointU ? 1 : order - 1)] : s.points;
  const inner = points.length - order + 1;
  const knots = Array.from({ length: points.length + order }, (_, i) => {
    if (s.useBezierU) return Math.max(0, 1 + Math.floor((i - (s.useEndpointU ? 1 : 2)) / (order - 1)));
    return s.useEndpointU ? Math.max(0, Math.min(inner, i - order + 1)) : i;
  });
  const start = at(knots, order - 1);
  const size = at(knots, points.length) - start;
  const count = s.resolutionU * (s.useCyclicU ? n : n - 1);
  return Array.from({ length: count }, (_, step) => {
    const t = start + (size * step) / (s.useCyclicU ? count : Math.max(1, count - 1));
    // The last knot before the place that has the next one after it
    let i = points.length - 1;
    while (i > order - 1 && (at(knots, i) > t || at(knots, i) === at(knots, i + 1))) i--;
    const sample: Sample = { co: [0, 0, 0], radius: 0, tilt: 0, segment: Math.floor(step / s.resolutionU) };
    let total = 0;
    shares(knots, order, i, t).forEach((share, j) => {
      const p = points[i - order + 1 + j];
      if (!p) return;
      const w = share * p.co[3];
      total += w;
      for (let k = 0; k < 3; k++) sample.co[k] = at(sample.co, k) + w * at(p.co, k);
      sample.radius += w * p.radius;
      sample.tilt += w * p.tilt;
    });
    // Points without weight leave the sample at the origin
    const by = total ? 1 / total : 0;
    return { ...sample, co: scale(sample.co, by), radius: sample.radius * by, tilt: sample.tilt * by };
  });
}
/** How much each of the points that shape a place between knots i and i + 1 counts there (Cox and de Boor) */
function shares(knots: number[], order: number, i: number, t: number): number[] {
  let out = [1];
  for (let d = 1; d < order; d++) {
    const next = Array.from({ length: d + 1 }, () => 0);
    out.forEach((x, r) => {
      const [from, to] = [at(knots, i + 1 - d + r), at(knots, i + 1 + r)];
      const share = to > from ? x / (to - from) : 0;
      next[r] = at(next, r) + (to - t) * share;
      next[r + 1] = at(next, r + 1) + (t - from) * share;
    });
    out = next;
  }
  return out;
}

/** Of samples in one place, one after the other, the last; a closed line's end does not repeat its start */
export function distinct(pts: Sample[], cyclic: boolean): Sample[] {
  const together = (a: Sample | undefined, b: Sample | undefined) => !!a && !!b && a.co.every((x, i) => Math.abs(x - at(b.co, i)) < 7 * 2 ** -23);
  const kept = pts.filter((p, i) => !together(p, pts[i + 1]));
  if (cyclic) while (kept.length > 1 && together(kept.at(-1), kept[0])) kept.pop();
  return kept;
}

function bezier(a: BezierPoint, d: BezierPoint, t: number, segment: number): Sample {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  const b = a.handleRight;
  const c = d.handleLeft;
  const co: Vec3 = [0, 0, 0];
  for (let j = 0; j < 3; j++) co[j] = w0 * at(a.co, j) + w1 * at(b, j) + w2 * at(c, j) + w3 * at(d.co, j);
  return { co, radius: a.radius + (d.radius - a.radius) * t, tilt: a.tilt + (d.tilt - a.tilt) * t, segment };
}

// How the samples are turned -------------------------------------------------------------------------------------

/** The tangent at each sample: the ends along their handles, unless the curve is one step, the rest halfway between the two segments */
export function tangents(pts: Sample[], cyclic: boolean, first?: Vec3, last?: Vec3): Vec3[] {
  const n = pts.length;
  const [start, end] = n > 2 ? [first, last] : [];
  return pts.map((p, i) => {
    const prev = pts[i - 1] ?? (cyclic ? pts[n - 1] : undefined);
    const next = pts[i + 1] ?? (cyclic ? pts[0] : undefined);
    if (!prev) return norm(start && len(start) > 0 ? start : sub(at2(pts, 1).co, p.co));
    if (!next) return norm(end && len(end) > 0 ? end : sub(p.co, prev.co));
    return norm(add(norm(sub(p.co, prev.co)), norm(sub(next.co, p.co))));
  });
}

/**
 * How each sample of a 3D spline is turned: Y along the curve, X up, and then by its tilt. With Z_UP each sample brings
 * X up by itself, else the turn goes on from sample to sample with the least twist
 */
export function frames(dirs: Vec3[], pts: Sample[], cyclic: boolean, { name, twistMode, twistSmooth }: Curve): Quat[] {
  // From a file: a script can set neither
  if (twistMode === 'TANGENT' || twistSmooth) evalNotes.add(`Warning: this bpy does not work out twist_mode TANGENT or twist_smooth of the curve "${name}", and turns it as with MINIMUM: they are kept in the .blend file, and show in Blender.`);
  const tilted = (qs: Quat[]) => qs.map((q, i) => qmul(q, axisAngle([0, 1, 0], at2(pts, i).tilt)));
  if (twistMode === 'Z_UP') return tilted(dirs.map(vecToQuat));
  const n = pts.length;
  // A closed spline's frame starts at its last sample
  const from = at2(dirs, cyclic ? n - 1 : 0);
  const qs: Quat[] = [qmul(between(from, at2(dirs, 0)), vecToQuat(from))];
  for (let i = 1; i < n; i++) qs.push(qmul(between(at2(dirs, i - 1), at2(dirs, i)), at2(qs, i - 1)));
  if (cyclic) {
    // Carried on to the start, the frame comes back turned: every sample takes its share of that,
    // counted, as in Blender, from two samples before the first
    const back = rotate(qmul(between(at2(dirs, n - 1), at2(dirs, 0)), at2(qs, n - 1)), [0, 0, 1]);
    const start = rotate(at2(qs, 0), [0, 0, 1]);
    const turn = Math.atan2(dot(cross(back, start), at2(dirs, 0)), dot(back, start));
    qs.forEach((q, i) => {
      qs[i] = qmul(axisAngle(at2(dirs, i), (turn * (i + 2)) / n), q);
    });
  }
  return tilted(qs);
}

const at2 = <T>(a: readonly T[], i: number): T => {
  const x = a[i];
  if (x === undefined) throw new RangeError(`index ${i} of ${a.length}`);
  return x;
};
export const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 0 ? scale(a, 1 / l) : a;
};
const qmul = (a: Quat, b: Quat): Quat => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]
];
export function rotate(q: Quat, v: Vec3): Vec3 {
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
export function vecToQuat(dir: Vec3): Quat {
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
