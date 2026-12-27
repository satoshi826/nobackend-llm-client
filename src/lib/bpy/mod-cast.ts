// The Cast modifier, as Blender 5.3 computes it: vertices move toward a sphere, a cylinder along Z or a box around the
// object's origin, or around another object
import { influence } from './influence';
import { add, at, invert, length, mul, sub, transformPoint, type Vec3 } from './math';
import type { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Obj } from './scene';

export function cast(me: MeshData, s: Settings, _: EvalContext, o: Obj): MeshData {
  const type = s.str('cast_type');
  const axes = [s.bool('use_x'), s.bool('use_y'), s.bool('use_z')];
  const factor = s.num('factor');
  const radius = s.num('radius');
  const target = s.get('object');
  // Another object's place is the center; with use_transform the shape is cast along its axes too
  const space = target instanceof Obj ? mul(invert(o.matrixWorld), target.matrixWorld) : undefined;
  const center: Vec3 = space ? [at(space, 3), at(space, 7), at(space, 11)] : [0, 0, 0];
  const own = space && s.bool('use_transform') ? space : undefined;
  const into = own && invert(own);
  // Without a size of its own the shape takes that of the mesh: its mean distance from the center, or its bounds about it
  const given = s.bool('use_radius_as_size') ? radius : s.num('size');
  const from = Array.from({ length: me.vertCount }, (_, v) => sub(me.vert(v), center));
  const mean = from.reduce((sum, p) => sum + length(p), 0) / from.length;
  const half: Vec3 = [0, 0, 0];
  for (const p of from) for (let i = 0; i < 3; i++) half[i] = Math.max(at(half, i), Math.abs(at(p, i)));
  if (given) half.fill(given);

  // How far out a place is by the shape's own measure, and the place on the shape in the same direction
  const reach = ([x, y, z]: Vec3): number => (type === 'SPHERE' ? Math.hypot(x, y, z) : type === 'CYLINDER' ? Math.hypot(x, y) : Math.max(Math.abs(x), Math.abs(y), Math.abs(z)));
  const onShape = (p: Vec3): Vec3 => {
    if (type === 'CUBOID') {
      const by = Math.min(...p.map((x, i) => (x ? at(half, i) / Math.abs(x) : Infinity)));
      return by === Infinity ? p : [p[0] * by, p[1] * by, p[2] * by];
    }
    const l = reach(p);
    const by = l ? (given || mean) / l : 1;
    return [p[0] * by, p[1] * by, type === 'CYLINDER' ? p[2] : p[2] * by];
  };

  const share = influence(me.groups, s);
  const out = me.copy();
  for (let v = 0; v < me.vertCount; v++) {
    const p = into ? transformPoint(into, me.vert(v)) : sub(me.vert(v), center);
    const f = factor * share(v);
    if (!f || (radius > 0 && reach(p) > radius)) continue;
    const to = onShape(p);
    for (let i = 0; i < 3; i++) if (axes[i]) p[i] = at(p, i) + (at(to, i) - at(p, i)) * f;
    out.setVert(v, own ? transformPoint(own, p) : add(p, center));
  }
  return out;
}
