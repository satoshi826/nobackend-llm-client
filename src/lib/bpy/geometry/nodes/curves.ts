// The nodes that make curves and turn them into meshes and points
import { add, at, cross, dot, f32, identity, length, matToQuat, normalize, scale, sub, type Quat, type Vec3 } from '../../math';
import { fill, type Vec2 } from '../../fill';
import { MeshData } from '../../mesh';
import { unsupported } from '../../scene';
import { ALIGN, aligned, AUTO, autoHandles, BEZIER, carriedOver, Drawn, FREE, isCyclic, Mix, NURBS, numberOf, part, POLY, sharesAt, Spline, typeOf, VECTOR, type Place, type Share } from '../curve-eval';
import { attributeField, constant, ctxOf, each, Field, full, pick, reading, selected, type Ctx } from '../field';
import { fits } from '../known';
import type { NodeCall, NodeFn, Out } from '../node';
import { blank } from '../ops';
import { Cloud, CURVE_TYPES, Curves, Geo, GeoMesh, rowOf, WIDTH, type Attr, type Attrs, type Comp, type Domain, type Kind, type Row } from '../set';
import { atVertices } from './edge-paths-to-curves';
import { dataKind, INPUT_NODES } from './input';
import { changed, everywhere, store, taken } from './util';

const TURN = 2 * Math.PI;
const vectors = (points: Vec3[]): Attr => ({ t: 'VECTOR', domain: 'POINT', a: Float32Array.from(points.flat()) });
const vec = (a: ArrayLike<number>, i: number): Vec3 => [at(a, i * 3), at(a, i * 3 + 1), at(a, i * 3 + 2)];
const perCurve = (values: number[], t: Kind = 'INT'): Attr => {
  const a = rowOf(t, values.length);
  a.set(values);
  return { t, domain: 'CURVE', a };
};
/** The kinds of curves or of handles */
const kindsOf = (values: number[], domain: Domain = 'POINT'): Attr => ({ t: 'INT', domain, a: Int32Array.from(values), as: 'INT8' });
const range = (n: number): number[] => Array.from({ length: Math.max(0, n) }, (_, i) => i);

// Curves from nothing ------------------------------------------------------------------------------------------

/** One curve through some points */
function curve(points: Vec3[], cyclic = false, more: [string, Attr][] = []): Geo {
  const attrs: Attrs = new Map([['position', vectors(points)], ['curve_type', kindsOf([POLY], 'CURVE')], ...more]);
  if (cyclic) attrs.set('cyclic', perCurve([1], 'BOOLEAN'));
  return new Geo({ curves: new Curves(Int32Array.of(0, points.length), attrs) });
}
/** A curve of two Bézier points, each handle opposite the other of its point */
const segment = (start: Vec3, right: Vec3, left: Vec3, end: Vec3, resolution: number): Geo =>
  curve([start, end], false, [
    ['curve_type', kindsOf([BEZIER], 'CURVE')],
    ['resolution', perCurve([Math.max(1, resolution)])],
    ['handle_left', vectors([sub(scale(start, 2), right), left])],
    ['handle_right', vectors([right, sub(scale(end, 2), left)])],
    ['handle_type_left', kindsOf([ALIGN, ALIGN])],
    ['handle_type_right', kindsOf([ALIGN, ALIGN])]
  ]);

/** The circle through three points: none when they are on one line */
function circleThrough(a: Vec3, b: Vec3, c: Vec3): { center: Vec3; radius: number; axis: Vec3 } | undefined {
  const [u, v] = [sub(b, a), sub(c, a)];
  const n = cross(u, v);
  const twice = dot(n, n);
  if (twice <= 1e-12 * dot(u, u) * dot(v, v) || twice === 0) return undefined;
  const out = scale(add(scale(cross(v, n), -dot(u, u)), scale(cross(u, n), dot(v, v))), -1 / (2 * twice));
  return { center: add(a, out), radius: length(out), axis: normalize(n) };
}

function arcThrough(c: NodeCall): { points: Vec3[]; center: Vec3; normal: Vec3; radius: number } {
  const [start, middle, end] = [c.vec('Start'), c.vec('Middle'), c.vec('End')];
  const n = Math.max(2, c.int('Resolution'));
  const circle = circleThrough(start, middle, end);
  if (!circle) {
    // On one line: from end to end, or as far as the middle point is
    const way = sub(end, start);
    const share = dot(way, way) ? dot(sub(middle, start), way) / dot(way, way) : 0.5;
    const [a, b] = share < 0 ? [middle, end] : share > 1 ? [start, middle] : [start, end];
    return { points: range(n).map((i) => add(a, scale(sub(b, a), i / (n - 1)))), center: scale(add(start, end), 0.5), normal: [0, 0, 0], radius: 0 };
  }
  const { center, radius, axis } = circle;
  const x = normalize(sub(start, center));
  const y = cross(axis, x);
  const to = sub(end, center);
  const sweep = (Math.atan2(dot(to, y), dot(to, x)) + TURN) % TURN;
  const points = arc(n, c.num('Offset Angle'), c.bool('Invert Arc') ? sweep - TURN : sweep).map(([u, v]) => add(center, add(scale(x, u * radius), scale(y, v * radius))));
  return { points, center, normal: axis[2] > 0 ? axis : scale(axis, -1), radius };
}
/** Points on a circle of radius 1, from an angle on */
const arc = (n: number, start: number, sweep: number): Vec3[] => range(n).map((i) => {
  const a = start + (sweep * i) / (n - 1);
  return [Math.cos(a), Math.sin(a), 0];
});

function quadrilateral(c: NodeCall): Vec3[] {
  const mode = c.prop('mode');
  if (mode === 'POINTS') return [c.vec('Point 1'), c.vec('Point 2'), c.vec('Point 3'), c.vec('Point 4')];
  if (mode === 'KITE') return [[0, -c.num('Bottom Height'), 0], [c.num('Width') / 2, 0, 0], [0, c.num('Top Height'), 0], [-c.num('Width') / 2, 0, 0]];
  const y = c.num('Height') / 2;
  if (mode === 'TRAPEZOID') {
    const [bottom, top, by] = [c.num('Bottom Width') / 2, c.num('Top Width') / 2, c.num('Offset')];
    return [[top + by, y, 0], [by - top, y, 0], [-bottom, -y, 0], [bottom, -y, 0]];
  }
  const x = c.num('Width') / 2;
  const by = mode === 'PARALLELOGRAM' ? c.num('Offset') / 2 : 0;
  return [[x + by, y, 0], [by - x, y, 0], [-x - by, -y, 0], [x - by, -y, 0]];
}

const PRIMITIVES: Record<string, NodeFn> = {
  GeometryNodeCurvePrimitiveLine: (c) => ({
    Curve: () => {
      const start = c.vec('Start');
      return curve([start, c.prop('mode') === 'DIRECTION' ? add(start, scale(normalize(c.vec('Direction')), c.num('Length'))) : c.vec('End')]);
    }
  }),
  GeometryNodeCurvePrimitiveCircle: (c): Record<string, Out> => {
    const n = Math.max(3, c.int('Resolution'));
    if (c.prop('mode') !== 'POINTS') return { Curve: () => curve(range(n).map((i) => [Math.cos((TURN * i) / n) * c.num('Radius'), Math.sin((TURN * i) / n) * c.num('Radius'), 0]), true) };
    const [a, b] = [c.vec('Point 1'), c.vec('Point 2')];
    const circle = circleThrough(a, b, c.vec('Point 3'));
    return {
      Curve: () => {
        if (!circle) return new Geo();
        const y = normalize(sub(b, a));
        const x = cross(circle.axis, y);
        return curve(range(n).map((i) => add(circle.center, add(scale(x, Math.cos((TURN * i) / n) * circle.radius), scale(y, Math.sin((TURN * i) / n) * circle.radius)))), true);
      },
      Center: constant('VECTOR', circle?.center ?? [0, 0, 0])
    };
  },
  GeometryNodeCurvePrimitiveQuadrilateral: (c) => ({ Curve: () => curve(quadrilateral(c), true) }),
  GeometryNodeCurveSpiral: (c) => ({
    Curve: () => {
      const rotations = c.num('Rotations');
      if (rotations <= 0) return new Geo();
      const steps = Math.max(1, Math.floor(f32(Math.max(1, c.int('Resolution')) * rotations)));
      const turn = (c.bool('Reverse') ? TURN : -TURN) * rotations;
      const [r0, r1, h] = [c.num('Start Radius'), c.num('End Radius'), c.num('Height')];
      return curve(range(steps + 1).map((i) => {
        const t = i / steps;
        const r = r0 + (r1 - r0) * t;
        return [Math.cos(turn * t) * r, Math.sin(turn * t) * r, h * t];
      }));
    }
  }),
  GeometryNodeCurveStar: (c) => {
    const name = c.anonymous();
    return {
      Curve: () => {
        const n = 2 * Math.max(3, c.int('Points'));
        const points = range(n).map((i): Vec3 => {
          const a = (TURN * i) / n + (i % 2 ? c.num('Twist') : 0);
          const r = c.num(i % 2 ? 'Inner Radius' : 'Outer Radius');
          return [Math.cos(a) * r, Math.sin(a) * r, 0];
        });
        return curve(points, true, [[name, { t: 'BOOLEAN', domain: 'POINT', a: Uint8Array.from(points, (_, i) => 1 - (i % 2)) }]]);
      },
      'Outer Points': attributeField(name, 'BOOLEAN')
    };
  },
  GeometryNodeCurveArc: (c): Record<string, Out> => {
    const closed = (points: Vec3[], center: Vec3): Geo => (c.bool('Connect Center') ? curve([...points, center], true) : curve(points));
    if (c.prop('mode') === 'POINTS') {
      const { points, center, normal, radius } = arcThrough(c);
      return { Curve: () => closed(points, center), Center: constant('VECTOR', center), Normal: constant('VECTOR', normal), Radius: constant('VALUE', [radius]) };
    }
    return {
      Curve: () => {
        const sweep = c.num('Sweep Angle') - (c.bool('Invert Arc') ? TURN : 0);
        return closed(arc(Math.max(2, c.int('Resolution')), c.num('Start Angle'), sweep).map((p) => scale(p, c.num('Radius'))), [0, 0, 0]);
      }
    };
  },
  GeometryNodeCurvePrimitiveBezierSegment: (c) => ({
    Curve: () => {
      const [start, end, a, b] = [c.vec('Start'), c.vec('End'), c.vec('Start Handle'), c.vec('End Handle')];
      const offset = c.prop('mode') === 'OFFSET';
      return segment(start, offset ? add(start, a) : a, offset ? add(end, b) : b, end, c.int('Resolution'));
    }
  }),
  GeometryNodeCurveQuadraticBezier: (c) => ({
    Curve: () => {
      const n = Math.max(3, c.int('Resolution'));
      const [a, b, d] = [c.vec('Start'), c.vec('Middle'), c.vec('End')];
      return curve(range(n + 1).map((i) => {
        const t = i / n;
        return add(add(scale(a, (1 - t) ** 2), scale(b, 2 * t * (1 - t))), scale(d, t * t));
      }));
    }
  })
};

// Curves from curves -------------------------------------------------------------------------------------------

const compOf = (curves: Curves): Comp => ({ k: 'CURVE', curves });
/** A geometry with its curves made anew */
function remade(g: Geo, make: (c: Curves) => Curves): Geo {
  return g.curves ? g.with({ curves: make(g.curves) }) : g;
}
type Put = (co: Vec3, ...from: Share[]) => number;
/** Curves with other points: make puts those of curve i, each with what it is made of; type: the kind of each curve from
 * now on; rows: the values the points are made of, when they are not the points' own */
function rebuilt(c: Curves, make: (i: number, s: Spline, put: Put) => void, type: (i: number) => number = (i) => typeOf(c, i), rows = (a: Attr): Attr => a): Curves {
  const mix = new Mix();
  const co: Vec3[] = [];
  const offsets = [0];
  for (let i = 0; i < c.curveCount; i++) {
    make(i, new Spline(c, i), (p, ...from) => {
      mix.add(...from);
      return co.push(p) - 1;
    });
    offsets.push(co.length);
  }
  const attrs: Attrs = new Map([...c.attrs].map(([name, a]) => [name, a.domain === 'POINT' ? mix.of(rows(a)) : { ...a, a: a.a.slice() }]));
  attrs.set('position', vectors(co));
  return retyped(new Curves(Int32Array.from(offsets), attrs), type);
}
/** Puts a curve's own points as they are */
const kept = (s: Spline, put: Put): void => {
  for (let p = s.from; p < s.from + s.n; p++) put(s.co(p), [p, 1]);
};
/** Curves with some of them as lines through places they are drawn at */
function lines(d: Drawn, places: (Place[] | undefined)[]): Curves {
  // The points are made of the curves' own points, and after them the drawn ones
  const own = d.curves.pointCount;
  return rebuilt(
    d.curves,
    (i, s, put) => {
      const ps = places[i];
      if (ps) for (const p of ps) put(between(d.co, p), ...sharesAt({ ...p, a: p.a + own, b: p.b + own }));
      else kept(s, put);
    },
    (i) => (places[i] ? POLY : typeOf(d.curves, i)),
    (a) => {
      const both = rowOf(a.t, own + d.mix.n);
      both.set(a.a);
      both.set(d.mix.of(a).a, a.a.length);
      return { ...a, a: both };
    }
  );
}
/** A vector at a place of a drawn curve */
const between = (a: ArrayLike<number>, p: Place): Vec3 => add(scale(vec(a, p.a), 1 - p.u), scale(vec(a, p.b), p.u));

const HANDLES = ['handle_left', 'handle_right', 'handle_type_left', 'handle_type_right'];
/** The kinds of the curves put on the caller's own copy, without the handles once no curve of it has any */
function retyped(c: Curves, type: (i: number) => number): Curves {
  const types = range(c.curveCount).map(type);
  c.attrs.set('curve_type', kindsOf(types, 'CURVE'));
  if (!types.includes(BEZIER)) for (const name of HANDLES) c.attrs.delete(name);
  return c;
}
/** The caller's own copy without the settings no curve of it goes by any more */
function tidied(c: Curves): Curves {
  const types = range(c.curveCount).map((i) => typeOf(c, i));
  if (!types.includes(NURBS)) for (const name of ['nurbs_order', 'nurbs_weight', 'knots_mode']) c.attrs.delete(name);
  if (types.every((t) => t === POLY)) c.attrs.delete('resolution');
  return c;
}
/** An attribute of the caller's own copy, made when it is not there */
function own(c: Curves, name: string, t: Kind, domain: Domain, other = 0): Row {
  const have = c.attrs.get(name);
  if (have) return have.a;
  const a = rowOf(t, domain === 'CURVE' ? c.curveCount : c.pointCount).fill(other);
  c.attrs.set(name, { t, domain, a, ...(/type|order|mode/.test(name) ? { as: 'INT8' as const } : {}) });
  return a;
}

/** The places of points spread over curve i: so many, one for each length, or where the curve is drawn */
function spread(d: Drawn, i: number, mode: string, count: number, step: number, keepLast: boolean): Place[] {
  const from = at(d.offsets, i);
  const drawn = at(d.offsets, i + 1) - from;
  if (mode === 'EVALUATED') return range(drawn).map((k) => ({ a: from + k, b: from + k, u: 0 }));
  if (!drawn) return [];
  const total = d.total(i);
  const n = mode === 'COUNT' ? Math.max(1, count) : step === 0 ? 1 : Math.max(keepLast ? 2 : 1, Math.floor(f32(total / step)) + 1);
  const steps = d.splines[i]?.cyclic ? n : n - 1;
  return range(n).map((k) => d.place(i, k ? (total * k) / steps : 0));
}
/** The points spread over each curve, as a node's Count and Length ask for them */
function spreads(c: NodeCall, d: Drawn, mode: string, keepLast: boolean): Place[][] {
  const ctx = ctxOf(compOf(d.curves), 'CURVE');
  const [count, step] = [c.field('Count').at(ctx), c.field('Length').at(ctx)];
  return range(d.curves.curveCount).map((i) => spread(d, i, mode, pick(count, i), pick(step, i), keepLast));
}
const taking = (c: NodeCall, curves: Curves): Set<number> => new Set(selected(c.field('Selection'), compOf(curves), 'CURVE'));

const resampled = (c: NodeCall): Geo =>
  remade(c.geo('Curve'), (curves) => {
    const take = taking(c, curves);
    const d = new Drawn(curves);
    return lines(d, spreads(c, d, c.text('Mode').toUpperCase() || 'EVALUATED', c.on('keep_last_segment')).map((ps, i) => (take.has(i) ? ps : undefined)));
  });

/**
 * Curves with points at other places along them. stops: the places on a curve, in steps from point to point, and
 * whether the last joins the first; none: the curve stays as it is
 */
function recut(c: Curves, stops: (i: number, s: Spline) => { at: number[]; closed: boolean } | undefined): Curves {
  const handles: { point: number; left: Vec3; right: Vec3 }[] = [];
  const out = rebuilt(c, (i, s, put) => {
    const cut = stops(i, s);
    if (!cut) return kept(s, put);
    const { at: places, closed } = cut;
    places.forEach((p, k) => {
      const step = Math.floor(p);
      const u = p - step;
      const shares = s.shares(step, u);
      if (s.type !== BEZIER) return void put(shares.reduce<Vec3>((sum, [from, w]) => add(sum, scale(s.co(from), w)), [0, 0, 0]), ...shares);
      const before = k ? at(places, k - 1) : closed ? at(places, places.length - 1) - s.n : -Infinity;
      const after = k + 1 < places.length ? at(places, k + 1) : closed ? at(places, 0) + s.n : Infinity;
      // The part of the step before the place that is still drawn, and the part after it
      const back = u > 0 ? step : step - 1;
      const [a, b] = [part(s.bezier(back).points, Math.max(0, before - back), p - back), part(s.bezier(step).points, u, Math.min(1, after - step))];
      const left = s.cyclic || back >= 0 ? a[2] : vec(c.attrs.get('handle_left')?.a ?? [], s.point(step));
      const right = s.cyclic || step < s.n - 1 ? b[1] : vec(c.attrs.get('handle_right')?.a ?? [], s.point(step));
      handles.push({ point: put(b[0], ...shares), left, right });
    });
  });
  for (const { point, left, right } of handles) {
    own(out, 'handle_left', 'VECTOR', 'POINT').set(left, point * 3);
    own(out, 'handle_right', 'VECTOR', 'POINT').set(right, point * 3);
  }
  return out;
}

/** The corners of curves rounded: each point becomes an arc from the line before it to the line after it */
function filleted(c: NodeCall): Geo {
  const mode = c.text('Mode');
  const smooth = mode === 'Bézier';
  const limited = c.bool('Limit Radius');
  return remade(c.geo('Curve'), (curves) => {
    // As in Blender, with nothing chosen no curve is left
    if (!mode) return new Curves(undefined, new Map([...curves.attrs].map(([name, a]) => [name, { ...a, a: rowOf(a.t, 0) }])));
    const ctx = ctxOf(compOf(curves), 'POINT');
    const [radius, count] = [c.field('Radius').at(ctx), c.field('Count').at(ctx)];
    // The points of the arcs: on a Bézier curve they have straight handles, but for those into a smooth arc
    const arcs: { point: number; left: number; right: number; handle?: Vec3 }[] = [];
    const out = rebuilt(curves, (_, s, put) => {
      const corners = range(s.n).map((k) => {
        const p = s.co(s.from + k);
        const [before, after] = [sub(s.co(s.point(k - 1)), p), sub(s.co(s.point(k + 1)), p)];
        const [a, b] = [normalize(before), normalize(after)];
        const angle = Math.atan2(length(cross(a, b)), -dot(a, b));
        const end = !s.cyclic && (k === 0 || k === s.n - 1);
        const asked = end ? 0 : pick(radius, s.from + k);
        const r = limited ? Math.max(0, asked) : asked;
        // On one line there is no arc: the points stay in one place
        const bent = length(a) > 0 && length(b) > 0 && angle > 1e-6 && angle < Math.PI - 1e-6;
        return { p, a, b, angle, r, cut: bent ? r * Math.tan(angle / 2) : 0, to: length(after), steps: asked === 0 ? 0 : smooth ? 1 : Math.max(0, pick(count, s.from + k)) };
      });
      // How much of the arcs of a point and the next fits between them: where it is not all, both can be made smaller
      const fitting = corners.map(({ cut, to }, k) => Math.min(1, to / Math.max(1e-30, cut + (corners[(k + 1) % s.n]?.cut ?? 0))));
      const fits = corners.map((_, k) => (limited ? Math.min(at(fitting, (k + s.n - 1) % s.n), at(fitting, k)) : 1));
      // What is left of the line from each point to the next
      const left = corners.map(({ cut, to }, k) => to - cut * at(fits, k) - (corners[(k + 1) % s.n]?.cut ?? 0) * at(fits, (k + 1) % s.n));
      corners.forEach(({ p, a, b, angle, r, cut, steps }, k) => {
        const [size, by] = [r * at(fits, k), cut * at(fits, k)];
        const axis = normalize(cross(b, a));
        const center = add(p, scale(normalize(add(a, b)), Math.hypot(by, size)));
        const start = sub(add(p, scale(a, by)), center);
        const handle = by - (4 / 3) * Math.tan(angle / 4) * (cut ? size : 0);
        for (let j = 0; j <= steps; j++) {
          const turn = (angle * j) / Math.max(1, steps);
          const point = put(!steps || !cut ? p : j === steps ? add(p, scale(b, by)) : add(center, add(scale(start, Math.cos(turn)), scale(cross(axis, start), Math.sin(turn)))), [s.from + k, 1]);
          if (steps && !smooth) arcs.push({ point, left: VECTOR, right: VECTOR });
          else if (steps) {
            // Where two arcs meet or overlap, no line goes on from one into the other: the handle is not aligned with it
            const into = by < 0 || at(left, j ? k : (k + s.n - 1) % s.n) < 1e-6 ? FREE : ALIGN;
            arcs.push(j ? { point, left: into, right: VECTOR, handle: add(p, scale(b, handle)) } : { point, left: VECTOR, right: into, handle: add(p, scale(a, handle)) });
          }
        }
      });
    });
    const [left, right, leftType, rightType] = HANDLES.map((name) => out.attrs.get(name)?.a);
    if (!left || !right || !leftType || !rightType) return out;
    for (const a of arcs) {
      leftType[a.point] = a.left;
      rightType[a.point] = a.right;
      if (a.handle) (a.left === VECTOR ? right : left).set(a.handle, a.point * 3);
    }
    autoHandles(out);
    return out;
  });
}

/** The place so far along a curve, in steps between the curve's own points */
function stepsAlong(d: Drawn, i: number, far: number): number {
  const s = d.splines[i];
  if (!s) return 0;
  const { a, u } = d.place(i, far);
  let k = s.n - 1;
  while (k > 0 && at(d.own, s.from + k) > a) k--;
  const from = at(d.own, s.from + k);
  const to = k + 1 < s.n ? at(d.own, s.from + k + 1) : at(d.offsets, i + 1);
  const p = k + (a - from + u) / Math.max(1, to - from);
  return Math.abs(p - Math.round(p)) < 1e-6 ? Math.round(p) : p;
}

function trimmed(c: NodeCall): Geo {
  const factor = c.prop('mode') === 'FACTOR';
  return remade(c.geo('Curve'), (given) => {
    const take = taking(c, given);
    // A NURBS curve is cut as the line it is drawn as
    const whole = new Drawn(given);
    const curves = lines(whole, whole.splines.map((s, i) => (take.has(i) && s.type === NURBS ? spread(whole, i, 'EVALUATED', 0, 0, false) : undefined)));
    const d = new Drawn(curves);
    const ctx = ctxOf(compOf(given), 'CURVE');
    const ends = (factor ? ['Start', 'End'] : ['Start_001', 'End_001']).map((id) => c.field(id).at(ctx));
    const out = recut(curves, (i, s) => {
      if (!take.has(i) || !s.n) return undefined;
      const [from, to] = ends.map((v) => stepsAlong(d, i, Math.min(1, Math.max(0, factor ? pick(v, i) : pick(v, i) / (d.total(i) || 1))) * d.total(i)));
      const a = from ?? 0;
      const b = (to ?? 0) + (s.cyclic && (to ?? 0) < a ? s.n : 0);
      if (b <= a) return { at: [a], closed: false };
      return { at: [a, ...range(Math.ceil(b) - Math.floor(a) - 1).map((k) => Math.floor(a) + 1 + k), b], closed: false };
    });
    const cyclic = out.attrs.get('cyclic');
    for (const i of cyclic ? take : []) cyclic?.a.fill(0, i, i + 1);
    if (take.size === out.curveCount) out.attrs.delete('cyclic');
    return tidied(out);
  });
}
function subdivided(c: NodeCall): Geo {
  return remade(c.geo('Curve'), (curves) => {
    const cuts = full(c.field('Cuts').at(ctxOf(compOf(curves), 'POINT')), curves.pointCount);
    if (cuts.every((n) => n <= 0)) return curves;
    const kinds: { left: number; right: number }[] = [];
    const out = recut(curves, (_, s) => {
      const places: number[] = [];
      const types = range(s.n).map((k) => ({ left: numberOf(curves, 'handle_type_left', s.from + k, FREE), right: numberOf(curves, 'handle_type_right', s.from + k, FREE) }));
      const straight = range(s.n).map((k) => s.type === BEZIER && k < s.segments && s.bezier(k).straight);
      types.forEach((t, k) => {
        const n = k < s.segments ? Math.max(0, at(cuts, s.from + k)) : 0;
        for (let j = 0; j <= n; j++) places.push(k + j / (n + 1));
        kinds.push(t, ...range(n).map(() => (straight[k] ? { left: VECTOR, right: VECTOR } : { left: ALIGN, right: ALIGN })));
        const next = types[(k + 1) % s.n];
        if (k >= s.segments || !next || straight[k]) return;
        // The handles of a step that is not straight are no longer worked out from the points
        const settled = (type: number): number => (type === AUTO ? ALIGN : type === VECTOR ? FREE : type);
        t.right = settled(t.right);
        next.left = settled(next.left);
      });
      return { at: places, closed: s.cyclic };
    });
    if (!out.attrs.has('handle_left')) return out;
    out.attrs.set('handle_type_left', kindsOf(kinds.map((k) => k.left)));
    out.attrs.set('handle_type_right', kindsOf(kinds.map((k) => k.right)));
    autoHandles(out);
    return out;
  });
}

function reversed(c: NodeCall): Geo {
  return remade(c.geo('Curve'), (curves) => {
    const take = taking(c, curves);
    const turned: number[] = [];
    const out = rebuilt(curves, (i, s, put) => {
      if (!take.has(i)) return kept(s, put);
      for (let p = s.from + s.n - 1; p >= s.from; p--) turned.push(put(s.co(p), [p, 1]));
    });
    // What was the left handle is the right one
    for (const [l, r] of [['handle_left', 'handle_right'], ['handle_type_left', 'handle_type_right']] as const) {
      const [left, right] = [out.attrs.get(l), out.attrs.get(r)];
      if (!left || !right) continue;
      const w = WIDTH[left.t];
      for (const p of turned) for (let k = p * w; k < (p + 1) * w; k++) [left.a[k], right.a[k]] = [at(right.a, k), at(left.a, k)];
    }
    return out;
  });
}

/** Curves turned into another kind: a line keeps its points, and what goes smoothly through its points keeps its shape as far as the kind can */
function ofType(c: NodeCall): Geo {
  const to = CURVE_TYPES.findIndex((t) => t === c.prop('spline_type'));
  return remade(c.geo('Curve'), (curves) => {
    const take = new Set([...taking(c, curves)].filter((i) => typeOf(curves, i) !== to));
    const from = (i: number): number => typeOf(curves, i);
    if (to === BEZIER && [...take].some((i) => from(i) === NURBS)) throw unsupported('Set Spline Type from NURBS to Bézier', 'Resample the curve in Evaluated mode first, or make it as a Bézier.');
    const handled = to === BEZIER || to === NURBS ? withHandles(curves, take) : curves;
    // A smooth curve's handles are NURBS points as well, between knots like a Bézier curve's
    const tripled = (i: number): boolean => to === NURBS && take.has(i) && from(i) !== POLY;
    const out = rebuilt(
      handled,
      (i, s, put) => {
        if (!tripled(i)) return kept(s, put);
        for (let p = s.from; p < s.from + s.n; p++) for (const name of ['handle_left', 'position', 'handle_right']) put(vec(handled.attrs.get(name)?.a ?? [], p), [p, 1]);
      },
      (i) => (take.has(i) ? to : from(i))
    );
    if (to === NURBS) {
      const [order, knots] = [own(out, 'nurbs_order', 'INT', 'CURVE', 4), own(out, 'knots_mode', 'INT', 'CURVE')];
      for (const i of take) [order[i], knots[i]] = [4, tripled(i) ? 2 : isCyclic(curves, i) ? 0 : 1];
    }
    return tidied(out);
  });
}
/** Curves with the handles a Bézier curve of the same shape has: straight ones for a line */
function withHandles(c: Curves, take: Set<number>): Curves {
  const out = c.copy();
  const [left, right] = [own(out, 'handle_left', 'VECTOR', 'POINT'), own(out, 'handle_right', 'VECTOR', 'POINT')];
  const types = [own(out, 'handle_type_left', 'INT', 'POINT'), own(out, 'handle_type_right', 'INT', 'POINT')];
  for (const i of take) {
    const s = new Spline(c, i);
    if (s.type === BEZIER || s.type === NURBS) continue;
    for (let k = 0; k < s.n; k++) {
      const p = s.from + k;
      const [co, before, after] = [s.co(p), s.co(s.point(k - 1)), s.co(s.point(k + 1))];
      for (const t of types) t[p] = s.type === POLY ? VECTOR : ALIGN;
      const step = scale(sub(after, before), 1 / 6);
      left.set(sub(co, step), p * 3);
      right.set(add(co, step), p * 3);
    }
  }
  const kinds = own(out, 'curve_type', 'INT', 'CURVE', POLY);
  const before = kinds.slice();
  for (const i of take) if (before[i] !== NURBS) kinds[i] = BEZIER;
  autoHandles(out);
  kinds.set(before);
  return out;
}

/** For each point of some curves, the curve it is of */
function curveOfPoints(offsets: ArrayLike<number>): Int32Array {
  const out = new Int32Array(at(offsets, offsets.length - 1));
  for (let i = 0; i + 1 < offsets.length; i++) out.fill(i, at(offsets, i), at(offsets, i + 1));
  return out;
}
/** The two sides a node's mode names: a set of LEFT and RIGHT, or one of them */
function sides(c: NodeCall): ('left' | 'right')[] {
  const v = c.node.props.get('mode');
  const named = v instanceof Set || Array.isArray(v) ? [...v] : [v];
  return (['left', 'right'] as const).filter((s) => named.includes(s.toUpperCase()));
}
const HANDLE_TYPES = ['FREE', 'AUTO', 'VECTOR', 'ALIGN'];

/** A geometry's curves changed at the selected points that have handles */
function atHandles(c: NodeCall, change: (out: Curves, points: number[], comp: Comp) => void): Geo {
  const g = c.geo('Curve');
  return changed(g, (comp) => {
    if (comp.k !== 'CURVE') return;
    const { curves } = comp;
    const of = curveOfPoints(curves.offsets);
    const points = selected(c.field('Selection'), comp, 'POINT').filter((p) => typeOf(curves, at(of, p)) === BEZIER);
    if (points.length) change(curves, points, comp);
    autoHandles(curves);
  }, ['CURVE']);
}

/** Moves one handle of the selected points: it is no longer automatic, and the other one turns to stay opposite */
function movedHandles(c: NodeCall): Geo {
  const right = c.prop('mode') === 'RIGHT';
  const [name, other] = right ? ['handle_right', 'handle_left'] : ['handle_left', 'handle_right'];
  return atHandles(c, (curves, points, comp) => {
    const ctx = ctxOf(comp, 'POINT');
    const to = c.linked('Position') ? c.field('Position').at(ctx) : undefined;
    const by = c.field('Offset').at(ctx);
    const [moved, facing] = [own(curves, name, 'VECTOR', 'POINT'), own(curves, other, 'VECTOR', 'POINT')];
    const types = [own(curves, 'handle_type_left', 'INT', 'POINT'), own(curves, 'handle_type_right', 'INT', 'POINT')];
    const co = curves.attrs.get('position')?.a ?? [];
    for (const p of points) {
      for (const t of types) if (at(t, p) === AUTO || at(t, p) === VECTOR) t[p] = ALIGN;
      const start: Vec3 = to ? [pick(to, p), pick(to, p, 1), pick(to, p, 2)] : vec(moved, p);
      const place = add(start, [pick(by, p), pick(by, p, 1), pick(by, p, 2)]);
      moved.set(place, p * 3);
      if (at(types[right ? 0 : 1] ?? [], p) === ALIGN) facing.set(aligned(vec(co, p), vec(facing, p), place), p * 3);
    }
  });
}

/** Values put on the points or the curves of a geometry's curves; other: what those not selected have when none had any */
function put(c: NodeCall, input: string, name: string, t: Kind, domain: Domain, value: Field, other?: number): Geo {
  return changed(c.geo(input), (comp) => {
    if (comp.k !== 'CURVE') return;
    if (other !== undefined) own(comp.curves, name, t, domain, other);
    store(comp, name, t, domain, value, c.field('Selection'));
  }, ['CURVE']);
}

const CHANGES: Record<string, NodeFn> = {
  GeometryNodeResampleCurve: (c) => ({ Curve: () => resampled(c) }),
  GeometryNodeTrimCurve: (c) => ({ Curve: () => trimmed(c) }),
  GeometryNodeSubdivideCurve: (c) => ({ Curve: () => subdivided(c) }),
  GeometryNodeFilletCurve: (c) => ({ Curve: () => filleted(c) }),
  GeometryNodeReverseCurve: (c) => ({ Curve: () => reversed(c) }),
  GeometryNodeCurveSplineType: (c) => ({ Curve: () => ofType(c) }),
  GeometryNodeSetCurveRadius: (c) => ({ Curve: () => put(c, 'Curve', 'radius', 'VALUE', 'POINT', c.field('Radius')) }),
  GeometryNodeSetCurveTilt: (c) => ({ Curve: () => put(c, 'Curve', 'tilt', 'VALUE', 'POINT', c.field('Tilt')) }),
  GeometryNodeSetSplineCyclic: (c) => ({ Geometry: () => put(c, 'Geometry', 'cyclic', 'BOOLEAN', 'CURVE', c.field('Cyclic')) }),
  GeometryNodeSetSplineResolution: (c) => ({ Geometry: () => put(c, 'Geometry', 'resolution', 'INT', 'CURVE', each('INT', [c.field('Resolution')], (get, out) => out(0, Math.max(1, get(0)))), 12) }),
  GeometryNodeSetCurveNormal: (c) => ({
    Curve: () => {
      // Blender keeps the menu's number as it is, also one that is none of the node's (2: Free)
      const mode = at(c.values('Mode'), 0);
      const g = put(c, 'Curve', 'normal_mode', 'INT', 'CURVE', constant('INT', [mode]));
      if (mode !== 2) return g;
      return changed(g, (comp) => {
        if (comp.k !== 'CURVE') return;
        const normals = c.field('Normal').at(ctxOf(comp, 'POINT'));
        const take = c.field('Selection').at(ctxOf(comp, 'CURVE'));
        const had = comp.curves.attrs.has('custom_normal');
        const out = own(comp.curves, 'custom_normal', 'VECTOR', 'POINT');
        curveOfPoints(comp.curves.offsets).forEach((i, p) => {
          if (pick(take, i)) out.set([pick(normals, p), pick(normals, p, 1), pick(normals, p, 2)], p * 3);
          else if (!had) out.set([0, 0, 1], p * 3);
        });
      }, ['CURVE']);
    }
  }),
  GeometryNodeCurveSetHandles: (c) => ({
    Curve: () =>
      atHandles(c, (curves, points) => {
        for (const side of sides(c)) {
          const types = own(curves, `handle_type_${side}`, 'INT', 'POINT');
          for (const p of points) types[p] = HANDLE_TYPES.indexOf(c.prop('handle_type'));
        }
      })
  }),
  GeometryNodeSetCurveHandlePositions: (c) => ({ Curve: () => movedHandles(c) })
};

// Fields on curves ---------------------------------------------------------------------------------------------

/** A field that reads the curves it is worked out on; zeros on anything else */
const onCurves = (t: Kind, work: (c: Curves, ctx: Ctx) => ArrayLike<number>): Field =>
  reading(t, (ctx) => {
    if (ctx.comp?.k !== 'CURVE') return undefined;
    const out = rowOf(t, ctx.n);
    out.set(work(ctx.comp.curves, ctx));
    return out;
  });
/** Curves drawn through all their own points, which a NURBS curve is not: a field on its points goes by the line through them */
function through(c: Curves): Drawn {
  return new Drawn(range(c.curveCount).some((i) => typeOf(c, i) === NURBS) ? retyped(c.copy(), (i) => (typeOf(c, i) === NURBS ? POLY : typeOf(c, i))) : c);
}
/** A vector of the drawn curve on its own points, or its mean on a curve */
const drawnVector = (of: (d: Drawn) => Float32Array): Field =>
  onCurves('VECTOR', (c, ctx) => {
    const d = through(c);
    const all = of(d);
    const out = new Float32Array(c.pointCount * 3);
    d.own.forEach((from, p) => out.set(vec(all, from), p * 3));
    if (ctx.domain === 'POINT') return out;
    return range(c.curveCount).flatMap((i) => {
      const { from, n } = new Spline(c, i);
      return scale(range(n).reduce<Vec3>((sum, k) => add(sum, vec(out, from + k)), [0, 0, 0]), 1 / Math.max(1, n));
    });
  });
export const TANGENT = drawnVector((d) => d.tangents);
export const CURVE_NORMAL = drawnVector((d) => d.normals);
/** How far along its curve each point is, or how long the curves before each curve are together; share: of the whole */
const along = (share: boolean): Field =>
  onCurves('VALUE', (c, ctx) => {
    const d = through(c);
    const lengths = range(c.curveCount).map((i) => d.total(i));
    const parts = (far: number[], total: number): number[] => (share ? far.map((x, k) => (total > 0 ? x / total : k / Math.max(1, far.length - 1))) : far);
    if (ctx.domain === 'POINT') return d.splines.flatMap((s, i) => parts(range(s.n).map((k) => d.far(i, at(d.own, s.from + k))), at(lengths, i)));
    let sum = 0;
    const before = lengths.map((l) => (sum += l) - l);
    return parts(before, sum);
  });
const POINT_INDEX = onCurves('INT', (c, ctx) => (ctx.domain === 'POINT' ? range(c.curveCount).flatMap((i) => range(new Spline(c, i).n)) : range(c.curveCount).map(() => 0)));
/** A value of each curve, also read on its points */
const ofCurve = (t: Kind, work: (c: Curves) => number[]): Field =>
  onCurves(t, (c, ctx) => {
    const each = work(c);
    return ctx.domain === 'POINT' ? Array.from(curveOfPoints(c.offsets), (i) => at(each, i)) : each;
  });
const lengthsOf = (c: Curves): number[] => {
  const d = new Drawn(c);
  return range(c.curveCount).map((i) => d.total(i));
};
const handleField = (name: string, relative: Field): Field => {
  const [handle, position] = [attributeField(name, 'VECTOR'), attributeField('position', 'VECTOR')];
  return each('VECTOR', [handle, position, relative], (get, out) => {
    for (let k = 0; k < 3; k++) out(k, get(0, k) - (get(2) ? get(1, k) : 0));
  });
};

const FIELDS: Record<string, NodeFn> = {
  GeometryNodeInputTangent: () => ({ Tangent: TANGENT }),
  // On curves the normal is that of the curve; on the rest it is what the node there gives
  GeometryNodeInputNormal: (c) => Object.fromEntries(Object.entries(INPUT_NODES.GeometryNodeInputNormal?.(c) ?? {}).map(([name, f]) => [name, f instanceof Field ? new Field('VECTOR', (ctx) => (ctx.comp?.k === 'CURVE' ? CURVE_NORMAL : f).at(ctx)) : f])),
  GeometryNodeSplineParameter: () => ({ Factor: along(true), Length: along(false), Index: POINT_INDEX }),
  GeometryNodeSplineLength: () => ({ Length: ofCurve('VALUE', lengthsOf), 'Point Count': ofCurve('INT', (c) => range(c.curveCount).map((i) => new Spline(c, i).n)) }),
  GeometryNodeCurveLength: (c) => ({
    Length: () => {
      const { curves } = c.geo('Curve');
      return constant('VALUE', [curves ? lengthsOf(curves).reduce((a, b) => a + b, 0) : 0]);
    }
  }),
  GeometryNodeInputCurveTilt: () => ({ Tilt: attributeField('tilt', 'VALUE') }),
  GeometryNodeInputSplineCyclic: () => ({ Cyclic: attributeField('cyclic', 'BOOLEAN') }),
  GeometryNodeInputSplineResolution: () => ({ Resolution: attributeField('resolution', 'INT') }),
  GeometryNodeInputCurveHandlePositions: (c) => ({ Left: handleField('handle_left', c.field('Relative')), Right: handleField('handle_right', c.field('Relative')) }),
  GeometryNodeCurveHandleTypeSelection: (c) => ({
    Selection: onCurves('BOOLEAN', (curves, ctx) => {
      const type = HANDLE_TYPES.indexOf(c.prop('handle_type'));
      const of = curveOfPoints(curves.offsets);
      const points = Array.from(of, (i, p) => Number(typeOf(curves, i) === BEZIER && sides(c).some((s) => numberOf(curves, `handle_type_${s}`, p, FREE) === type)));
      if (ctx.domain === 'POINT') return points;
      throw unsupported('Handle Type Selection on whole curves', 'Use it where a node selects points.');
    })
  }),
  GeometryNodeCurveEndpointSelection: (c) => {
    const [start, end] = [c.field('Start Size'), c.field('End Size')];
    return {
      Selection: onCurves('BOOLEAN', (curves, ctx) => {
        if (ctx.domain !== 'POINT' || !ctx.comp) throw unsupported('Endpoint Selection on whole curves', 'Use it where a node selects points.');
        const each = ctxOf(ctx.comp, 'CURVE');
        const [a, b] = [start.at(each), end.at(each)];
        return range(curves.curveCount).flatMap((i) => {
          const { n } = new Spline(curves, i);
          return range(n).map((k) => Number(k < pick(a, i) || n - k <= pick(b, i)));
        });
      })
    };
  }
};

/** What is at places of other curves: their point, tangent and normal there, and a value of theirs */
function sampled(c: NodeCall): Record<string, Out> {
  const kind = dataKind(c.prop('data_type'));
  const { curves } = c.geo('Curves');
  const all = c.on('use_all_curves');
  const share = c.prop('mode') === 'FACTOR';
  const [index, far, value] = [c.field('Curve Index'), c.field(share ? 'Factor' : 'Length'), c.field('Value', kind)];
  let drawn: Drawn | undefined;
  const at3 = (t: Kind, of: (d: Drawn, places: (Place | undefined)[]) => ArrayLike<number>): Field => {
    if (!curves?.curveCount) return constant(t, t === 'MATRIX' ? identity() : blank(t, 1));
    return new Field(t, (ctx) => {
      const a = rowOf(t, ctx.n);
      const d = (drawn ??= new Drawn(curves));
      const lengths = d.splines.map((_, i) => d.total(i));
      const whole = lengths.reduce((x, y) => x + y, 0);
      const [which, to] = [index.at(ctx), far.at(ctx)];
      const places = range(ctx.n).map((e) => {
        // A single curve is taken whatever the index says
        let i = all || lengths.length === 1 ? 0 : pick(which, e);
        const total = all ? whole : lengths[i];
        if (total === undefined || !d.splines[i]?.n) return undefined;
        let left = Math.min(total, Math.max(0, pick(to, e) * (share ? total : 1)));
        while (all && i < lengths.length - 1 && left > at(lengths, i)) left -= at(lengths, i++);
        return d.place(i, left);
      });
      a.set(of(d, places));
      return { t, n: ctx.n, a };
    });
  };
  const vector = (of: (d: Drawn) => Float32Array, unit: boolean): Field => at3('VECTOR', (d, places) => places.flatMap((p) => (!p ? [0, 0, 0] : unit ? normalize(between(of(d), p)) : between(of(d), p))));
  return {
    Value: at3(kind, (d, places) => {
      const a = full(value.at(ctxOf(compOf(d.curves), 'POINT')), d.curves.pointCount);
      const mix = new Mix();
      for (const p of places) mix.add(...(p ? sharesAt(p) : []));
      return mix.of(d.mix.of({ t: kind, domain: 'POINT', a })).a;
    }),
    Position: vector((d) => d.co, false),
    Tangent: vector((d) => d.tangents, true),
    Normal: vector((d) => d.normals, true)
  };
}

// Meshes and points --------------------------------------------------------------------------------------------

/** The rotation whose Z is a curve's tangent and whose X is its normal */
function turnTo(normal: Vec3, tangent: Vec3): Quat {
  const y = normalize(cross(tangent, normal));
  const x = cross(y, tangent);
  return matToQuat([x[0], y[0], tangent[0], 0, x[1], y[1], tangent[1], 0, x[2], y[2], tangent[2], 0, 0, 0, 0, 1]);
}

function toPoints(c: NodeCall, names: { tangent: string; normal: string; rotation: string }): Geo {
  const { curves, instances } = c.geo('Curve');
  if (!curves) return new Geo({ instances });
  const d = new Drawn(curves);
  const places = spreads(c, d, c.prop('mode'), true);
  const all = places.flat();
  const mix = new Mix();
  for (const p of all) mix.add(...sharesAt(p));
  const attrs: Attrs = new Map([...onDrawn(d)].map(([name, a]) => [name, mix.of(a)]));
  const [tangents, normals] = [all.map((p) => normalize(between(d.tangents, p))), all.map((p) => normalize(between(d.normals, p)))];
  attrs.set('position', vectors(all.map((p) => between(d.co, p))));
  attrs.set(names.tangent, vectors(tangents));
  attrs.set(names.normal, vectors(normals));
  attrs.set(names.rotation, { t: 'ROTATION', domain: 'POINT', a: Float32Array.from(tangents.flatMap((t, i) => turnTo(normals[i] ?? [1, 0, 0], t))) });
  return new Geo({ points: new Cloud(all.length, attrs), instances });
}

/** Meshes along curves: at each drawn point of a curve a ring of each profile's drawn points, joined to the next ring */
function toMesh(c: NodeCall): Geo {
  const { curves, instances } = c.geo('Curve');
  if (!curves) return new Geo({ instances });
  const d = new Drawn(curves);
  const profiles = c.geo('Profile Curve').curves;
  const profile = profiles?.curveCount ? new Drawn(profiles) : undefined;
  const scaleOf = c.field('Scale').at(ctxOf(compOf(curves), 'POINT'));
  const scales = profile && d.mix.of({ t: 'VALUE', domain: 'POINT', a: Float32Array.from(range(curves.pointCount), (p) => pick(scaleOf, p)) }).a;
  const [caps, miter, limit] = [c.bool('Fill Caps'), c.bool('Miter Scale'), c.num('Miter Scale Limit')];
  const co: number[] = [];
  const edges: number[] = [];
  const sharp = new Set<number>();
  const corners: number[] = [];
  const totals: number[] = [];
  const flat: number[] = [];
  // Which drawn point of the curve and of the profile each vertex is from
  const [fromCurve, fromProfile]: [number[], number[]] = [[], []];
  const creased = profile && creases(profile);
  d.splines.forEach((s, i) => {
    const start = at(d.offsets, i);
    const rings = at(d.offsets, i + 1) - start;
    const long = s.cyclic && rings > 2 ? rings : rings - 1;
    if (!profile) {
      const v = co.length / 3;
      for (let k = 0; k < rings; k++) {
        co.push(...d.at(start + k));
        fromCurve.push(start + k);
      }
      for (let k = 0; k < long; k++) edges.push(v + k, v + ((k + 1) % rings));
      return;
    }
    const bends = range(rings).map((k) => (miter ? bend(d, start, rings, k, s.cyclic, limit) : undefined));
    profile.splines.forEach((ps, j) => {
      const first = at(profile.offsets, j);
      const n = at(profile.offsets, j + 1) - first;
      const round = ps.cyclic && n > 1 ? n : n - 1;
      const v = co.length / 3;
      for (let k = 0; k < rings; k++) {
        const p = start + k;
        const [center, t, x] = [d.at(p), vec(d.tangents, p), vec(d.normals, p)];
        const y = cross(t, x);
        const wide = bends[k];
        for (let q = first; q < first + n; q++) {
          const [a, b, e] = profile.at(q);
          let out = scale(add(add(scale(x, a), scale(y, b)), scale(t, e)), at(scales ?? [], p));
          if (wide) out = add(out, scale(wide.way, dot(out, wide.way) * (wide.by - 1)));
          co.push(...add(center, out));
          fromCurve.push(p);
          fromProfile.push(q);
        }
      }
      for (let q = 0; q < n; q++) {
        for (let k = 0; k < long; k++) {
          if (creased?.has(first + q)) sharp.add(edges.length / 2);
          edges.push(v + k * n + q, v + ((k + 1) % rings) * n + q);
        }
      }
      const around = edges.length / 2;
      for (let k = 0; k < rings; k++) for (let q = 0; q < round; q++) edges.push(v + k * n + q, v + k * n + ((q + 1) % n));
      for (let k = 0; k < long; k++) {
        const [a, b] = [v + k * n, v + ((k + 1) % rings) * n];
        for (let q = 0; q < round; q++) {
          corners.push(a + q, a + ((q + 1) % n), b + ((q + 1) % n), b + q);
          totals.push(4);
          flat.push(0);
        }
      }
      if (!caps || s.cyclic || !ps.cyclic) return;
      for (let q = 0; q < round; q++) sharp.add(around + q).add(around + (rings - 1) * n + q);
      if (n < 3) return;
      const last = v + (rings - 1) * n;
      corners.push(...range(n).map((q) => v + n - 1 - q), ...range(n).map((q) => last + q));
      totals.push(n, n);
      flat.push(1, 1);
    });
  });
  const me = new MeshData();
  let l = 0;
  Object.assign(me, {
    co: Float32Array.from(co),
    edges: Int32Array.from(edges),
    loopVert: Int32Array.from(corners),
    loopTotal: Int32Array.from(totals),
    loopStart: Int32Array.from(totals, (n) => (l += n) - n),
    materialIndex: new Int32Array(totals.length),
    sharpFace: Uint8Array.from(flat),
    sharpEdge: Uint8Array.from({ length: edges.length / 2 }, (_, e) => Number(sharp.has(e)))
  });
  // What both have under a name is the curve's
  const attrs: Attrs = new Map([...(profile ? taken(onDrawn(profile), 'POINT', fromProfile) : []), ...taken(onDrawn(d), 'POINT', fromCurve)]);
  attrs.delete('radius');
  return new Geo({ mesh: new GeoMesh(me, attrs), instances });
}
const onDrawn = (d: Drawn): Attrs => carriedOver(d.curves, d.mix, curveOfPoints(d.offsets));
/** The drawn points of a profile where its handles make a corner: the mesh is creased along them */
function creases(d: Drawn): Set<number> {
  const out = new Set<number>();
  const c = d.curves;
  const types = (p: number): number[] => [numberOf(c, 'handle_type_left', p, AUTO), numberOf(c, 'handle_type_right', p, AUTO)];
  if (!range(c.pointCount).some((p) => types(p).includes(VECTOR))) return out;
  for (const s of d.splines) {
    if (s.type !== BEZIER) continue;
    for (let p = s.from; p < s.from + s.n; p++) if (types(p).some((t) => t === VECTOR || t === FREE)) out.add(at(d.own, p));
  }
  return out;
}
/** How much wider a ring is where the curve bends, so that the tube stays as thick, and which way */
function bend(d: Drawn, start: number, rings: number, k: number, cyclic: boolean, limit: number): { way: Vec3; by: number } | undefined {
  if (!cyclic && (k === 0 || k === rings - 1)) return undefined;
  const [a, b, e] = [k - 1, k, k + 1].map((j) => d.at(start + ((j + rings) % rings)));
  if (!a || !b || !e) return undefined;
  const [before, after] = [normalize(sub(b, a)), normalize(sub(e, b))];
  const angle = Math.atan2(length(cross(before, after)), dot(before, after));
  return { way: normalize(sub(after, before)), by: 1 / Math.cos(Math.min(angle, limit) / 2) };
}

/** Curves along the selected edges of a mesh, or around its selected faces */
function fromMesh(c: NodeCall): Geo {
  const { mesh, instances } = c.geo('Mesh');
  if (!mesh) return new Geo({ instances });
  const { me } = mesh;
  const comp: Comp = { k: 'MESH', mesh };
  const faces = c.prop('mode') === 'FACES';
  const which = selected(c.field('Selection'), comp, faces ? 'FACE' : 'EDGE');
  const out: Attrs = new Map();
  let offsets = [0];
  let verts: number[] = [];
  let open = 0;
  if (faces) {
    const loops = which.flatMap((f) => range(at(me.loopTotal, f)).map((k) => at(me.loopStart, f) + k));
    let n = 0;
    offsets = [0, ...which.map((f) => (n += at(me.loopTotal, f)))];
    verts = loops.map((l) => at(me.loopVert, l));
    const attrs = new Map(mesh.attrs);
    if (me.materialIndex.some(Boolean)) attrs.set('material_index', { t: 'INT', domain: 'FACE', a: me.materialIndex });
    for (const [name, a] of [...taken(attrs, 'FACE', which, 'CURVE'), ...taken(attrs, 'CORNER', loops, 'POINT')]) if (fits('CURVE', name, a, a.domain)) out.set(name, a);
  } else ({ offsets, verts, open } = chains(me, which));
  // What the faces and corners of single faces have stays with them, or is lost
  const onVerts = [...mesh.attrs].filter(([, a]) => !faces || (a.domain !== 'FACE' && a.domain !== 'CORNER'));
  for (const [name, a] of taken(atVertices(new GeoMesh(me, new Map(onVerts))), 'POINT', verts)) out.set(name, a);
  const n = offsets.length - 1;
  // What the faces say of their curves goes first
  if (!out.has('curve_type')) out.set('curve_type', kindsOf(range(n).map(() => POLY), 'CURVE'));
  if (open < n && !out.has('cyclic')) out.set('cyclic', perCurve(range(n).map((i) => Number(i >= open)), 'BOOLEAN'));
  return new Geo({ curves: n ? new Curves(Int32Array.from(offsets), out) : undefined, instances });
}
/** The lines some edges of a mesh make: those between ends and forks first, then the closed ones, open: how many of the first */
function chains(me: MeshData, which: number[]): { offsets: number[]; verts: number[]; open: number } {
  const meets = new Map<number, number[]>();
  for (const e of which) for (const v of [at(me.edges, e * 2), at(me.edges, e * 2 + 1)]) meets.set(v, [...(meets.get(v) ?? []), e]);
  const used = new Set<number>();
  const offsets = [0];
  const verts: number[] = [];
  const walk = (from: number, first: number, closed: boolean): void => {
    verts.push(from);
    let [v, e]: [number, number | undefined] = [from, first];
    while (e !== undefined) {
      used.add(e);
      v = at(me.edges, e * 2) + at(me.edges, e * 2 + 1) - v;
      if (closed && v === from) break;
      verts.push(v);
      const on: number[] = meets.get(v) ?? [];
      e = on.length === 2 ? on.find((x) => !used.has(x)) : undefined;
    }
    offsets.push(verts.length);
  };
  const inOrder = [...meets.keys()].toSorted((a, b) => a - b);
  for (const v of inOrder) {
    const on = meets.get(v) ?? [];
    if (on.length !== 2) for (const e of on) if (!used.has(e)) walk(v, e, false);
  }
  const open = offsets.length - 1;
  for (const v of inOrder) {
    const first = meets.get(v)?.find((e) => !used.has(e));
    if (first !== undefined) walk(v, first, true);
  }
  return { offsets, verts, open };
}

/** Whether a point is inside an outline */
const inside = ([x, y]: Vec2, loop: Vec2[]): boolean =>
  loop.reduce((is, [ax, ay], i) => {
    const [bx, by] = loop[(i + 1) % loop.length] ?? [ax, ay];
    return ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax) ? !is : is;
  }, false);

/** Faces inside curves seen from above, laid flat on z = 0: each curve is an outline, closed or not */
function filled(c: NodeCall): Geo {
  const { curves, instances } = c.geo('Curve');
  if (!curves) return new Geo({ instances });
  const d = new Drawn(curves);
  const group = c.field('Group ID').at(ctxOf(compOf(curves), 'CURVE'));
  const outlines = d.splines.map((_, i) => range(at(d.offsets, i + 1) - at(d.offsets, i)).map((k): Vec2 => {
    const [x, y] = d.at(at(d.offsets, i) + k);
    return [x, y];
  }));
  const me = new MeshData();
  const faces: number[][] = [];
  const co: number[] = [];
  for (const id of new Set(outlines.map((_, i) => pick(group, i)))) {
    const loops = outlines.filter((_, i) => pick(group, i) === id);
    const first = co.length / 3;
    const { points, tris } = fill(loops);
    co.push(...points.flatMap(([x, y]) => [x, y, 0]));
    if (c.text('Mode') !== 'N-gons') {
      // Where outlines overlap an even number of times is a hole, but for the rule that says otherwise
      const mean = (t: number[], k: number): number => t.reduce((sum, p) => sum + at(points[p] ?? [], k), 0) / 3;
      const kept = c.text('Fill Rule') === 'Non-Zero' ? tris : tris.filter((t) => loops.filter((l) => inside([mean(t, 0), mean(t, 1)], l)).length % 2);
      faces.push(...kept.map((t) => t.map((v) => v + first)));
      continue;
    }
    if (points.length > loops.flat().length || loops.some((l) => loops.some((o) => o !== l && o[0] && inside(o[0], l)))) throw unsupported('Fill Curve in N-gons mode with outlines that cross or are inside each other', 'Use the mode Triangles.');
    let v = first;
    for (const l of loops) {
      const verts = range(l.length).map((k) => v + k);
      const area = l.reduce((sum, [x, y], k) => sum + x * (l[(k + 1) % l.length]?.[1] ?? 0) - y * (l[(k + 1) % l.length]?.[0] ?? 0), 0);
      if (l.length > 2) faces.push(area < 0 ? verts.toReversed() : verts);
      v += l.length;
    }
  }
  me.co = Float32Array.from(co);
  for (const f of faces) me.addFace(f, true);
  me.calcEdges();
  return new Geo({ mesh: new GeoMesh(me), instances });
}

const OTHERS: Record<string, NodeFn> = {
  GeometryNodeSampleCurve: sampled,
  GeometryNodeCurveToPoints: (c) => {
    const names = { tangent: c.anonymous(), normal: c.anonymous(), rotation: c.anonymous() };
    return { Points: () => toPoints(c, names), Tangent: attributeField(names.tangent, 'VECTOR'), Normal: attributeField(names.normal, 'VECTOR'), Rotation: attributeField(names.rotation, 'ROTATION') };
  }
};

/** A node that makes one geometry of another does so in what the instances show too, as Blender's curve nodes do */
const within = (input: string, output: string, fn: NodeFn): NodeFn => (c) => ({
  [output]: () =>
    everywhere(c, c.geo(input), (own) => {
      const made = fn(c.given(input, own))[output];
      const g = typeof made === 'function' ? made() : made;
      return g instanceof Geo ? g : own;
    })
});
const CHANGED = Object.fromEntries(Object.entries(CHANGES).map(([type, fn]) => [type, within(type.startsWith('GeometryNodeSetSpline') ? 'Geometry' : 'Curve', type.startsWith('GeometryNodeSetSpline') ? 'Geometry' : 'Curve', fn)]));
const MADE = { GeometryNodeFillCurve: within('Curve', 'Mesh', (c) => ({ Mesh: () => filled(c) })), GeometryNodeCurveToMesh: within('Curve', 'Mesh', (c) => ({ Mesh: () => toMesh(c) })), GeometryNodeMeshToCurve: within('Mesh', 'Curve', (c) => ({ Curve: () => fromMesh(c) })) };

export const CURVE_NODES: Record<string, NodeFn> = { ...PRIMITIVES, ...CHANGED, ...FIELDS, ...OTHERS, ...MADE };
