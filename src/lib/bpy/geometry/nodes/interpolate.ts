// Interpolate Curves: a curve on each point, made of the guide curves nearest to it
import { add, at, f32, scale, slerp, sub, type Quat, type Vec3 } from '../../math';
import { Mix, type Share } from '../curve-eval';
import { attributeField, ctxOf, pick, type Vals } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { asVectors, blank } from '../ops';
import { nearestGuides, spread, turn, vec, type Guide } from './guides';
import { mixedMatrices } from './matrices';
import { anyOf } from './remade';
import { Curves, Geo, type Attr, type Attrs, type Comp, type Domain } from '../set';

const place = (v: Vals, i: number): Vec3 => [pick(v, i), pick(v, i, 1), pick(v, i, 2)];

/** The mean of the values that go into each element: turns as vectors */
function mixed(mix: Mix, a: Attr): Attr {
  if (a.t === 'MATRIX') return { ...a, a: mixedMatrices(a.a, (t, part) => mixed(mix, { ...a, t, a: part }).a) };
  if (a.t !== 'ROTATION') return mix.of(a);
  const out = asVectors(a, (v) => mix.of(v).a);
  // Blender writes a turn by its short way
  for (let i = 0; i < out.length; i += 4) if (at(out, i) < 0) for (let k = 0; k < 4; k++) out[i + k] = -at(out, i + k);
  return { ...a, a: out };
}

/** An attribute along the guides. A turn is written with the sign of the one before it, also right at the one after:
 * its vector, and so what the guides mix to, depends on that */
function sampled(mix: Mix, samples: Share[][], a: Attr): Attr {
  if (a.t === 'MATRIX') return { ...a, a: mixedMatrices(a.a, (t, part) => sampled(mix, samples, { ...a, t, a: part }).a) };
  if (a.t !== 'ROTATION') return mix.of(a);
  const turn = (i: number): Quat => [at(a.a, i * 4), at(a.a, i * 4 + 1), at(a.a, i * 4 + 2), at(a.a, i * 4 + 3)];
  return { ...a, a: Float32Array.from(samples.flatMap(([from, to]) => (to ? slerp(turn(from?.[0] ?? 0), turn(to[0]), to[1]) : turn(from?.[0] ?? 0)))) };
}

/** What a point without a guide has: a turn that is none at all, a color of nothing but its opacity,
 * a matrix that does nothing */
function unguided(a: Attr, points: number[]): Attr {
  if (a.t === 'ROTATION') for (const p of points) a.a.fill(0, p * 4, p * 4 + 4);
  if (a.t === 'RGBA') for (const p of points) a.a[p * 4 + 3] = 1;
  if (a.t === 'MATRIX') for (const p of points) for (let k = 0; k < 16; k++) a.a[p * 16 + k] = Number(k % 5 === 0);
  return a;
}

const MADE = new Set(['position', 'curve_type', 'handle_left', 'handle_right', 'handle_type_left', 'handle_type_right', 'nurbs_order', 'nurbs_weight', 'knots_mode']);

function interpolate(c: NodeCall, curves: Curves, points: Comp, names: { index: string; share: string }): Curves {
  const guides: Comp = { k: 'CURVE', curves };
  const [onGuides, onPoints] = [ctxOf(guides, 'CURVE'), ctxOf(points, 'POINT')];
  const [guideUp, guideGroup] = [c.field('Guide Up').at(onGuides), c.field('Guide Group ID').at(onGuides)];
  const [pointUp, pointGroup] = [c.field('Point Up').at(onPoints), c.field('Point Group ID').at(onPoints)];
  const co = curves.attrs.get('position')?.a ?? [];
  const sizeOf = (i: number): number => at(curves.offsets, i + 1) - at(curves.offsets, i);
  const groups = new Map<number, Guide[]>();
  for (let i = 0; i < curves.curveCount; i++) {
    if (!sizeOf(i)) continue;
    const g = pick(guideGroup, i);
    const own = groups.get(g) ?? [];
    own.push({ id: i, root: vec(co, at(curves.offsets, i)) });
    groups.set(g, own);
  }
  const most = Math.max(1, c.int('Max Neighbors'));
  const finders = new Map([...groups].map(([g, all]) => [g, nearestGuides(all, most)]));
  // Where all guides of a group have as many points, those are taken as they are, else each guide is spread anew
  const even = new Set([...groups].filter(([, all]) => all.every((x) => sizeOf(x.id) === sizeOf(all[0]?.id ?? 0))).map(([g]) => g));
  const roots = attributeField('position', 'VECTOR').at(onPoints);
  const spreads = new Map<number, ReturnType<typeof spread>>();

  // What a guide has at each of a curve's points, then what each point of a curve has of its guides'
  const [alongGuides, ofGuides, ofCurves] = [new Mix(), new Mix(), new Mix()];
  const samples: Share[][] = [];
  const alone: number[] = [];
  const position: number[] = [];
  const offsets = [0];
  const nearest = { index: new Int32Array(onPoints.n), share: new Float32Array(onPoints.n) };
  for (let p = 0; p < onPoints.n; p++) {
    const root = place(roots, p);
    const near = finders.get(pick(pointGroup, p))?.(root) ?? [];
    const [first] = near;
    if (first) [nearest.index[p], nearest.share[p]] = [first.guide, first.share];
    else alone.push(at(offsets, p));
    const n = first ? Math.max(1, Math.floor(f32(near.reduce((sum, x) => sum + x.share * sizeOf(x.guide), 0)) + 0.5)) : 1;
    const asIs = even.has(pick(pointGroup, p));
    const places = Array.from({ length: n }, () => root);
    const start = alongGuides.n;
    for (const { guide, share } of near) {
      const from = at(curves.offsets, guide);
      let along = spreads.get(guide);
      if (!along) spreads.set(guide, (along = spread(co, from, sizeOf(guide))));
      const turned = turn(place(guideUp, guide), place(pointUp, p));
      const parts: Share[][] = asIs ? places.map((_, k): Share[] => [[from + k, 1]]) : along(n);
      parts.forEach((shares, k) => {
        samples.push(shares);
        alongGuides.add(...shares);
        const off = turned(sub(shares.reduce<Vec3>((sum, [i, part]) => add(sum, scale(vec(co, i), part)), [0, 0, 0]), vec(co, from)));
        const now = places[k];
        if (now) places[k] = [now[0] + off[0] * share, now[1] + off[1] * share, now[2] + off[2] * share];
      });
    }
    places.forEach((v, k) => {
      position.push(...v);
      ofGuides.add(...near.map((x, j): Share => [start + j * n + k, x.share]));
    });
    ofCurves.add(...near.map((x): Share => [x.guide, x.share]));
    offsets.push(at(offsets, p) + n);
  }

  const attrs: Attrs = new Map();
  for (const [name, a] of curves.attrs) {
    if (MADE.has(name)) continue;
    if (a.domain === 'POINT') attrs.set(name, unguided(mixed(ofGuides, sampled(alongGuides, samples, a)), alone));
    else attrs.set(name, a.t === 'BOOLEAN' ? { ...a, a: anyOf(ofCurves, a) } : mixed(ofCurves, a));
  }
  const own: Attrs = points.k === 'MESH' ? points.mesh.attrs : points.k === 'POINTCLOUD' ? points.points.attrs : new Map();
  const curve: Domain = 'CURVE';
  for (const [name, a] of own) if (a.domain === 'POINT' && !attrs.has(name) && name !== 'position' && name !== 'radius') attrs.set(name, { ...a, domain: curve });
  attrs.set('position', { t: 'VECTOR', domain: 'POINT', a: Float32Array.from(position) });
  attrs.set('curve_type', { t: 'INT', domain: curve, a: blank('INT', onPoints.n) });
  attrs.set(names.index, { t: 'INT', domain: curve, a: nearest.index });
  attrs.set(names.share, { t: 'VALUE', domain: curve, a: nearest.share });
  return new Curves(Int32Array.from(offsets), attrs);
}

export const INTERPOLATE_NODES: Record<string, NodeFn> = {
  GeometryNodeInterpolateCurves: (c) => {
    const names = { index: c.anonymous(), share: c.anonymous() };
    return {
      Curves: () => {
        const { curves } = c.geo('Guide Curves');
        const { mesh, points } = c.geo('Points');
        const on: Comp | undefined = points ? { k: 'POINTCLOUD', points } : mesh && { k: 'MESH', mesh };
        return curves?.curveCount && on ? new Geo({ curves: interpolate(c, curves, on, names) }) : new Geo();
      },
      'Closest Index': attributeField(names.index, 'INT'),
      'Closest Weight': attributeField(names.share, 'VALUE')
    };
  }
};
