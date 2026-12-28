// The Lattice modifier, as Blender 5.3 computes it: a vertex moves as the lattice's points around it were moved from
// where they rest
import { influence } from './influence';
import { add, at, invert, mul, scale, sub, transformPoint, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Lattice, Obj } from './scene';

/** The tension of the cardinal spline; 0.5 is that of Catmull and Rom */
const CARDINAL = 0.71;
/** The weights of the points before the place and after it (two each), `f` of the way between the middle two */
function weights(kind: Lattice['interpolationU'], f: number): number[] {
  if (kind === 'KEY_LINEAR') return [0, 1 - f, f, 0];
  const [f2, f3] = [f * f, f * f * f];
  if (kind === 'KEY_BSPLINE') return [(1 - f) ** 3 / 6, (3 * f3 - 6 * f2 + 4) / 6, (-3 * f3 + 3 * f2 + 3 * f + 1) / 6, f3 / 6];
  const c = kind === 'KEY_CARDINAL' ? CARDINAL : 0.5;
  return [-c * f3 + 2 * c * f2 - c * f, (2 - c) * f3 + (c - 3) * f2 + 1, (c - 2) * f3 + (3 - 2 * c) * f2 + c * f, c * f3 - c * f2];
}

/** The points that count along one axis at a coordinate, with their weights; past the ends the end point counts */
function along(x: number, count: number, start: number, step: number, kind: Lattice['interpolationU']): [number, number][] {
  if (count === 1) return [[0, 1]];
  const u = (x - start) / step;
  const i = Math.floor(u);
  return weights(kind, u - i).map((w, k): [number, number] => [Math.min(count - 1, Math.max(0, i + k - 1)), w]);
}

export function latticeModifier(me: MeshData, s: Settings, ctx: EvalContext, o: Obj): MeshData {
  const target = s.get('object');
  if (!(target instanceof Obj) || !(target.data instanceof Lattice)) return me;
  const lt = target.data;
  const space = mul(invert(target.matrixWorld), o.matrixWorld);
  const back = invert(space);
  const points = ctx.latticeOf(target, lt);
  const moved = lt.points.map((p, i) => sub(points.vert(i), p.co));
  const pull = points.groups.find((g) => g.name === lt.vertexGroup);
  const share = influence(me.groups, s);
  const out = me.copy();
  for (let v = 0; v < me.vertCount; v++) {
    const w = s.num('strength') * share(v);
    if (!w) continue;
    const p = transformPoint(space, me.vert(v));
    const us = along(p[0], lt.pointsU, lt.start[0], lt.step[0], lt.interpolationU);
    const vs = along(p[1], lt.pointsV, lt.start[1], lt.step[1], lt.interpolationV);
    let delta: Vec3 = [0, 0, 0];
    let pulled = pull ? 0 : 1;
    for (const [k, c] of along(p[2], lt.pointsW, lt.start[2], lt.step[2], lt.interpolationW)) {
      for (const [j, b] of vs) {
        for (const [i, a] of us) {
          const n = i + lt.pointsU * (j + lt.pointsV * k);
          delta = add(delta, scale(moved[n] ?? [0, 0, 0], a * b * c));
          if (pull) pulled += Math.max(0, at(pull.w, n)) * a * b * c;
        }
      }
    }
    out.setVert(v, transformPoint(back, add(p, scale(delta, w * pulled))));
  }
  return out;
}
