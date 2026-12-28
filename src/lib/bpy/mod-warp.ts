// The Warp modifier, as Blender 5.3 computes it: vertices near one object move as that object would move to become the
// other, fading with the distance from the first
import { falloffOf } from './falloff';
import { influence } from './influence';
import { add, at, invert, length, mul, quatToMat, scale, scaling, slerp, sub, transformPoint, translation, decompose, type Mat4, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { targetPlace } from './mod-hook';
import { textureShare } from './mod-texture';
import type { EvalContext, Settings } from './modifiers';
import { Obj } from './scene';

/** A share of a move: that much of its shift, its turn and its growth */
function share(m: Mat4, w: number): Mat4 {
  const { t, r, s } = decompose(m);
  const [x, y, z] = s.map((k) => 1 + (k - 1) * w);
  return mul(translation(scale(t, w)), mul(quatToMat(slerp([1, 0, 0, 0], r, w)), scaling([x ?? 1, y ?? 1, z ?? 1])));
}

export function warp(me: MeshData, s: Settings, _: EvalContext, o: Obj): MeshData {
  const from = s.get('object_from');
  const to = s.get('object_to');
  if (!(from instanceof Obj) || !(to instanceof Obj)) return me;
  const own = invert(o.matrixWorld);
  const a = mul(own, targetPlace(from, s.get('bone_from')));
  const b = mul(own, targetPlace(to, s.get('bone_to')));
  const center: Vec3 = [at(a, 3), at(a, 7), at(a, 11)];
  const back = invert(a);
  const move = mul(b, back);
  // With volume preserving the move turns and grows about the first object, in its axes, not in straight lines
  const inFrom = s.bool('use_volume_preserve') ? mul(back, b) : undefined;
  const falloff = falloffOf(s);
  const radius = s.num('falloff_radius');
  const groupShare = influence(me.groups, s);
  const textured = textureShare(me, s, o);
  const out = me.copy();
  for (let v = 0; v < me.vertCount; v++) {
    const p = me.vert(v);
    const far = length(sub(p, center));
    const w = s.num('strength') * groupShare(v) * (falloff ? (far < radius ? falloff(1 - far / radius) : 0) : 1) * textured(v);
    if (!w) continue;
    out.setVert(v, inFrom ? transformPoint(a, transformPoint(share(inFrom, w), transformPoint(back, p))) : add(p, scale(sub(transformPoint(move, p), p), w)));
  }
  return out;
}
