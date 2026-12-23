// A curve's splines: Blender's automatic handles, and the points a spline is drawn through (a Bézier segment at
// resolution_u steps, a poly spline at its points)
import { add, at, length, normalize, scale, sub, type Vec3 } from './math';
import { unsupported, type BezierPoint, type Spline } from './scene';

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
    if (b.handleLeftType === 'ALIGNED' && b.handleRightType !== 'ALIGNED') b.handleLeft = sub(p, scale(normalize(sub(b.handleRight, p)), length(sub(b.handleLeft, p))));
    if (b.handleRightType === 'ALIGNED' && b.handleLeftType !== 'ALIGNED') b.handleRight = sub(p, scale(normalize(sub(b.handleLeft, p)), length(sub(b.handleRight, p))));
  });
}

/** A point of a spline as it is drawn */
export interface Sample {
  co: Vec3;
  radius: number;
  tilt: number;
}

/** A spline's samples along its length, with the tangents at its two ends; a straight part of a flat curve is one step */
export function samples(s: Spline, flat = false): { pts: Sample[]; first?: Vec3; last?: Vec3 } {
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
    const steps = flat && a.handleRightType === 'VECTOR' && d.handleLeftType === 'VECTOR' ? 1 : res;
    for (let k = 0; k < steps; k++) pts.push(bezier(a, d, k / steps));
  }
  const end = ps[ps.length - 1];
  if (!s.useCyclicU && end) pts.push({ co: [...end.co], radius: end.radius, tilt: end.tilt });
  const start = ps[0];
  return { pts, first: start && sub(start.handleRight, start.co), last: end && sub(end.co, end.handleLeft) };
}

/** Of samples in one place, one after the other, the last; a closed line's end does not repeat its start */
export function distinct(pts: Sample[], cyclic: boolean): Sample[] {
  const together = (a: Sample | undefined, b: Sample | undefined) => !!a && !!b && a.co.every((x, i) => Math.abs(x - at(b.co, i)) < 7 * 2 ** -23);
  const kept = pts.filter((p, i) => !together(p, pts[i + 1]));
  if (cyclic) while (kept.length > 1 && together(kept.at(-1), kept[0])) kept.pop();
  return kept;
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
