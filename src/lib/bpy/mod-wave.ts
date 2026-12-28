// The Wave modifier, as Blender 5.3 computes it: a ripple of bell curves running out from a start, at the place the
// scene's frame has taken it
import { clock } from './clock';
import { influence } from './influence';
import { at, invert, mul, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { textureShare } from './mod-texture';
import type { EvalContext, Settings } from './modifiers';
import { Obj } from './scene';

/** The damping_time that counts when it is 0 */
const DAMPING = 10;

export function wave(me: MeshData, s: Settings, _: EvalContext, o: Obj): MeshData {
  const time = clock.frame() - s.num('time_offset');
  const height = s.num('height');
  const width = s.num('width');
  const narrowness = s.num('narrowness');
  const front = time * s.num('speed');
  const lifetime = s.num('lifetime');
  // Past its lifetime a wave dies down over damping_time
  const left = lifetime && time > lifetime ? Math.max(0, 1 - Math.sqrt((time - lifetime) / (s.num('damping_time') || DAMPING))) : 1;
  // What a bell curve has fallen to at the width, taken off so that the ripple ends at 0
  const foot = Math.exp(-((width * narrowness) ** 2));
  const source = s.get('start_position_object');
  const place = source instanceof Obj ? mul(invert(o.matrixWorld), source.matrixWorld) : undefined;
  const startX = place ? at(place, 3) : s.num('start_position_x');
  const startY = place ? at(place, 7) : s.num('start_position_y');
  const alongX = s.bool('use_x');
  const alongY = s.bool('use_y');
  const cyclic = s.bool('use_cyclic');
  const radius = s.num('falloff_radius');
  const byNormal = s.bool('use_normal') ? [s.bool('use_normal_x'), s.bool('use_normal_y'), s.bool('use_normal_z')] : undefined;
  const normals = byNormal ? me.vertexNormals() : [];
  const share = influence(me.groups, s);
  const textured = textureShare(me, s, o);
  const out = me.copy();
  for (let v = 0; v < me.vertCount; v++) {
    const p = me.vert(v);
    const x = p[0] - startX;
    const y = p[1] - startY;
    // Out from the start on a circle with both axes, along one with its sign
    const distance = alongX && alongY ? Math.hypot(x, y) : alongX ? x : alongY ? y : 0;
    let from = distance - front;
    // A cyclic wave repeats every two widths behind its front
    if (cyclic && from < width) from -= 2 * width * Math.round(from / (2 * width));
    if (!(from > -width && from < width)) continue;
    const fade = radius > 0 ? Math.max(0, 1 - Math.abs(distance) / radius) : 1;
    const up = height * (Math.exp(-((from * narrowness) ** 2)) - foot) * left * fade * share(v) * textured(v);
    if (byNormal) {
      const n: Vec3 = normals[v] ?? [0, 0, 0];
      for (let i = 0; i < 3; i++) if (byNormal[i]) p[i] = at(p, i) + at(n, i) * up;
    } else p[2] += up;
    out.setVert(v, p);
  }
  return out;
}
