// bmesh.ops.spin: extrudes (or duplicates) geometry around an axis in steps, as Blender's bmo_spin_exec does
import type { Session } from './api';
import type { OpArgs } from './operators';
import { BMVert, weld, type BMElem, type BMesh } from './bmesh';
import { duplicate, extrudeFaceRegion } from './extrude';
import { at, f32, invert, mul, normalize, translation, type Mat4, type Vec3 } from './math';

export function spin(s: Session, bm: BMesh, a: OpArgs): Record<string, unknown> {
  let last: BMElem[] = a.geom('geom');
  const cent = a.vec('cent', [0, 0, 0]);
  const axis = normalize(a.vec('axis', [0, 0, 0]));
  let dvec = a.vec('dvec', [0, 0, 0]);
  const angle = a.num('angle', 0);
  const space = a.matrix('space');
  const steps = a.int('steps', 0, 0);
  const useMerge = a.bool('use_merge', false);
  const useNormalFlip = a.bool('use_normal_flip', false);
  const useDuplicate = a.bool('use_duplicate', false);
  const r = axisAngle(axis, angle / steps);
  const rotate = mul(mul(invert(space), mul(mul(translation(cent), r), translation([-cent[0], -cent[1], -cent[2]]))), space);
  const usesDvec = dvec.some((x) => x !== 0);
  const vertsOf = (g: BMElem[]) => g.filter((x): x is BMVert => x instanceof BMVert);
  // Each vert of the latest ring, and the vert of the first ring it came from: the last ring merges onto the first
  let origin = new Map<BMVert, BMVert>(vertsOf(last).map((v) => [v, v]));
  for (let i = 0; i < steps; i++) {
    if (useDuplicate) {
      const d = duplicate(bm, last);
      last = [...d.verts.values(), ...d.edges.values(), ...d.faces.values()];
      bm.transformVerts(rotate, vertsOf(last));
    } else {
      const x = extrudeFaceRegion(bm, last, useMerge, useNormalFlip && i === 0, i !== 0);
      const next = new Map<BMVert, BMVert>();
      for (const [prev, copy] of x.dupe.verts) {
        const o = origin.get(prev);
        if (o) next.set(copy, o);
      }
      origin = next;
      if (useMerge && i === steps - 1) {
        weld(bm, origin);
        last = last.filter((e) => e.alive);
      } else {
        bm.transformVerts(rotate, vertsOf(x.geom));
        last = x.geom;
      }
    }
    if (usesDvec) {
      dvec = transformDir(r, dvec);
      bm.transformVerts(mul(mul(invert(space), translation(dvec)), space), vertsOf(last));
    }
  }
  return { geom_last: last.filter((x) => x.alive).map((x) => s.elem(x)) };
}

/** axis_angle_normalized_to_mat3, in float32 as Blender keeps it */
function axisAngle(n: Vec3, angle: number): Mat4 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  const [x, y, z] = n;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0,
    0, 0, 0, 1
  ].map(f32);
}

const transformDir = (m: Mat4, v: Vec3): Vec3 => {
  const row = (r: number) => at(m, r * 4) * v[0] + at(m, r * 4 + 1) * v[1] + at(m, r * 4 + 2) * v[2];
  return [row(0), row(1), row(2)];
};

