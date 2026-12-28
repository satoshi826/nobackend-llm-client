// The curves of Float Curve, RGB Curves and Vector Curves nodes, and those of modifiers. A curve is its holder's by its
// number, a point its curve's by its own
import { EXTENDS, falloffName, initialize, isMapping, POINT_HANDLES, readersOf, TONES, update, type CurveMapping, type CurvePoint } from '../curve-mapping';
import { at, f32 } from '../math';
import { BpyError, ShaderNode, type Modifier } from '../scene';
import { ASSIGN, bool, decimal, floats, num, pyType, refOf } from '../values';
import { choice, color, flag, itemOf, ofItem, places, type Place, type Prop, type Struct } from './struct';

type Holder = ShaderNode | Modifier;
function mapping(o: Holder): CurveMapping | undefined {
  if (o instanceof ShaderNode) return o.mapping;
  const v = o.settings.get(falloffName(o.type) ?? '');
  return isMapping(v) ? v : undefined;
}
const point = (o: Holder, p: Place): CurvePoint | undefined => mapping(o)?.curves[p.j]?.[p.i];
/** One side of the clipping bounds, which stops at the side across from it */
const bound = (k: 0 | 1 | 2 | 3): Prop<Holder> =>
  ofItem(mapping, {
    get: (m) => m.clip[k],
    set: (m, v, p) => {
      const across = m.clip[(k + 2) % 4] ?? 0;
      const [low, high] = k < 2 ? [-100, across] : [across, 100];
      m.clip[k] = f32(Math.min(high, Math.max(low, num(v, p.what))));
    }
  });

/** An argument of a function, and which it is: a number */
const number = (v: unknown, fn: string, name: string, n: number): number => {
  if (v === undefined || v === null) throw new BpyError('TypeError', `${fn}: required parameter "${name}" not specified`);
  return f32(num(v, `${fn}: error with argument ${n}, "${name}" -  Function.${name}`));
};
/** The same: a part of a node, given as it came */
const part = (raw: unknown, type: string, fn: string, name: string): void => {
  if (raw === undefined) throw new BpyError('TypeError', `${fn}: required parameter "${name}" not specified`);
  if (refOf(raw)?.t !== type) throw new BpyError('TypeError', `${fn}: error with argument 1, "${name}" -  Function.${name} ${raw === null ? `does not support a 'None' assignment ${type} type` : `expected a ${type} type, not ${pyType(raw)}`}`);
};

export const curveMappingStructs = {
  CurveMapping: {
    props: {
      // The one property that updates the curves by itself
      use_clip: ofItem(mapping, {
        get: (m) => m.useClip,
        set: (m, v, p) => {
          m.useClip = bool(v, p.what, p.float);
          update(m);
        }
      }),
      clip_min_x: bound(0),
      clip_min_y: bound(1),
      clip_max_x: bound(2),
      clip_max_y: bound(3),
      extend: ofItem(mapping, choice('extend', EXTENDS)),
      tone: ofItem(mapping, choice('tone', TONES)),
      black_level: ofItem(mapping, color('black', 3)),
      white_level: ofItem(mapping, color('white', 3))
    },
    methods: {
      update: (o) => {
        const m = mapping(o);
        if (m) update(m);
      },
      initialize: (o) => {
        const m = mapping(o);
        if (m) initialize(m);
      },
      // Turns the part of the curves that the interface shows back to all of them: there is none here
      reset_view: () => undefined,
      // Python puts the curve first when it comes by its name
      evaluate: (o, a, kw, p) => {
        const fn = 'CurveMapping.evaluate()';
        const raw = a[0] === null ? null : a.length ? p.raw : undefined;
        part(raw, 'CurveMap', fn, 'curve');
        const x = number(a[1] ?? kw.position, fn, 'position', 2);
        const m = mapping(o);
        const curve = m && a[0] === o ? (initialize(m), readersOf(m)[itemOf(raw, 'CurveMap')]) : undefined;
        if (!curve) throw new BpyError('RuntimeError', 'Error: CurveMapping does not own CurveMap');
        return decimal(f32(curve.at(x)));
      }
    },
    lists: { curves: (o, p) => {
      const m = mapping(o);
      return m && places(p, m.curves.length, o, 'CurveMap');
    } }
  } satisfies Struct<Holder>,

  CurveMap: {
    lists: {
      points: (o, p) => {
        const points = mapping(o)?.curves[p.i];
        const ref = (i: number): unknown => p.s.ref(o, 'CurveMapPoint', i, p.i);
        return points && {
          size: points.length,
          item: ref,
          ops: {
            new: (a) => {
              const fn = 'CurveMapPoints.new()';
              const [x, y] = [number(a[0], fn, 'position', 1), number(a[1], fn, 'value', 2)];
              const after = points.findIndex((q) => q.x > x);
              const i = after < 0 ? points.length : after;
              for (const q of points) q.select = false;
              points.splice(i, 0, { x, y, handle: 'AUTO', select: true });
              return ref(i);
            },
            remove: (a, raw) => {
              part(raw[0], 'CurveMapPoint', 'CurveMapPoints.remove()', 'point');
              const i = a[0] === o && refOf(raw[0])?.j === p.i ? itemOf(raw[0], 'CurveMapPoint') : -1;
              if (points.length <= 2 || !points[i]) throw new BpyError('RuntimeError', 'Error: Unable to remove curve point');
              points.splice(i, 1);
            }
          }
        };
      }
    }
  } satisfies Struct<Holder>,

  CurveMapPoint: {
    props: {
      location: ofItem(point, {
        get: (q, p) => p.bound('Vector', [q.x, q.y]),
        set: (q, v) => {
          const a = floats(v, 2, ASSIGN);
          [q.x, q.y] = [at(a, 0), at(a, 1)];
        }
      }),
      handle_type: ofItem(point, choice('handle', POINT_HANDLES)),
      select: ofItem(point, flag('select'))
    }
  } satisfies Struct<Holder>
};
