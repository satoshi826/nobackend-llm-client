// The Normal Edit modifier: custom normals that look out from a center (from an ellipsoid as large as the mesh, or
// shaped by a target's scale) or all toward a target, mixed with the normals the mesh had
import { influence } from './influence';
import { add, at, dot, invert, length, mul, normalize, scale, sub, transformPoint, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Obj } from './scene';

const MIXES: Record<string, ((own: number, given: number) => number) | undefined> = {
  ADD: (own, given) => given + own,
  SUB: (own, given) => given - own,
  MUL: (own, given) => given * own
};

export function normalEdit(me: MeshData, s: Settings, _: EvalContext, o: Obj): MeshData {
  const target = s.get('target');
  const wanted = wantedNormal(me, s, target instanceof Obj ? target : undefined, o);
  if (!wanted || !me.faceCount) return me;
  const mix = MIXES[s.str('mix_mode')];
  const share = influence(me.groups, s);
  const limit = s.num('mix_limit');
  const own = me.cornerNormals();
  const out = Array.from(me.loopVert, (v, l): Vec3 => {
    const from = own[l] ?? [0, 0, 1];
    let to = wanted(v);
    if (!to) return from;
    if (mix) {
      const mixed: Vec3 = [mix(from[0], to[0]), mix(from[1], to[1]), mix(from[2], to[2])];
      if (length(mixed) > 1e-6) to = normalize(mixed);
    }
    const angle = Math.acos(Math.min(1, Math.max(-1, dot(from, to))));
    let t = s.num('mix_factor') * share(v);
    if (angle * t > limit) t = limit / angle;
    return turned(from, to, angle, t);
  });
  me.setNormals(out);
  if (!s.bool('no_polynors_fix')) {
    // A face whose new normals look to its back is turned over
    const faces = me.faceNormals();
    me.flipFaces((f) => {
      const start = at(me.loopStart, f);
      const sum = out.slice(start, start + at(me.loopTotal, f)).reduce<Vec3>(add, [0, 0, 0]);
      return dot(sum, faces[f] ?? [0, 0, 1]) < 0;
    });
  }
  return me;
}

/** The normal each vertex is to have, before mixing; none where the settings say nothing of it */
function wantedNormal(me: MeshData, s: Settings, target: Obj | undefined, o: Obj): ((v: number) => Vec3 | undefined) | undefined {
  const at0 = target ? transformPoint(mul(invert(o.matrixWorld), target.matrixWorld), [0, 0, 0]) : undefined;
  const [x = 0, y = 0, z = 0] = s.nums('offset');
  const offset: Vec3 = [x, y, z];
  const unit = (d: Vec3): Vec3 | undefined => (length(d) > 1e-6 ? normalize(d) : undefined);
  if (s.str('mode') === 'DIRECTIONAL') {
    if (!at0) return undefined;
    if (s.bool('use_direction_parallel')) {
      const way = unit(sub(at0, offset));
      return () => way;
    }
    return (v) => unit(sub(scale(at0, 2), me.vert(v)));
  }
  // The squares of the ellipsoid's sizes: the target's scale, or without one the mesh's own size
  const size = target ? target.scale : extent(me);
  const center = at0 ?? offset;
  return (v) => {
    const d = sub(me.vert(v), center);
    return unit([d[0] / Math.max(size[0] ** 2, 1e-12), d[1] / Math.max(size[1] ** 2, 1e-12), d[2] / Math.max(size[2] ** 2, 1e-12)]);
  };
}

/** How long the mesh is along each axis */
function extent(me: MeshData): Vec3 {
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < me.vertCount; v++) me.vert(v).forEach((x, k) => {
    low[k] = Math.min(at(low, k), x);
    high[k] = Math.max(at(high, k), x);
  });
  return sub(high, low);
}

/** A unit vector turned a share of the way to another at an angle from it */
export function turned(from: Vec3, to: Vec3, angle: number, t: number): Vec3 {
  if (t <= 0) return from;
  // Opposite vectors leave the way around open: by way of one across them
  if (angle > Math.PI - 1e-4) {
    const across = normalize(Math.abs(from[0]) < 0.9 ? [0, from[2], -from[1]] : [-from[2], 0, from[0]]);
    return add(scale(from, Math.cos(angle * t)), scale(across, Math.sin(angle * t)));
  }
  if (angle < 1e-4) return t >= 1 ? to : normalize(add(scale(from, 1 - t), scale(to, t)));
  return add(scale(from, Math.sin((1 - t) * angle) / Math.sin(angle)), scale(to, Math.sin(t * angle) / Math.sin(angle)));
}
