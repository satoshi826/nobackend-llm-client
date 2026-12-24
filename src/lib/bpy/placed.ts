// Where an object, or a posed bone beside its rest, stands: a location, a rotation in one of Blender's kinds, a scale
import { at, decompose, eulerToMat, f32v, matToEuler, mul, quatToMat, scaling, translation, type Mat4, type Quat, type Vec3 } from './math';

export interface Placed {
  location: Vec3;
  rotationMode: string;
  rotationEuler: Vec3;
  rotationQuaternion: Quat;
  rotationAxisAngle: [number, number, number, number];
  scale: Vec3;
}

export function rotationOf(p: Placed): Mat4 {
  if (p.rotationMode === 'QUATERNION') return quatToMat(p.rotationQuaternion);
  if (p.rotationMode === 'AXIS_ANGLE') {
    const [a, x, y, z] = p.rotationAxisAngle;
    const l = Math.hypot(x, y, z) || 1;
    const s = Math.sin(a / 2);
    return quatToMat([Math.cos(a / 2), (x / l) * s, (y / l) * s, (z / l) * s]);
  }
  return eulerToMat(p.rotationEuler, p.rotationMode);
}
/** Its location, rotation and scale as a matrix */
export const placeOf = (p: Placed): Mat4 => mul(mul(translation(p.location), rotationOf(p)), scaling(p.scale));
/** Gives it the location, rotation and scale of a matrix, the rotation in the kind it uses */
export function placeAt(p: Placed, m: Mat4): void {
  const { t, r, s } = decompose(m);
  p.location = f32v(t);
  p.scale = f32v(s);
  if (p.rotationMode === 'QUATERNION') p.rotationQuaternion = f32v(r);
  else if (p.rotationMode === 'AXIS_ANGLE') {
    const a = 2 * Math.acos(Math.max(-1, Math.min(1, r[0])));
    const sn = Math.sqrt(1 - r[0] * r[0]);
    p.rotationAxisAngle = f32v(sn < 1e-6 ? [a, 0, 1, 0] : [a, r[1] / sn, r[2] / sn, r[3] / sn]);
  } else p.rotationEuler = f32v(compatibleEuler(matToEuler(s[0] < 0 ? m.map((x) => -x) : m, p.rotationMode), p.rotationEuler));
}

/** An Euler of a matrix, turned by whole turns to lie next to the old one, as Blender keeps rotations continuous */
function compatibleEuler(e: Vec3, old: Vec3): Vec3 {
  // Blender's mat3_normalized_to_compatible_eul picks, of the two solutions, the one closer to the old angles
  const out: Vec3 = [...e];
  for (let i = 0; i < 3; i++) {
    const d = at(out, i) - at(old, i);
    if (Math.abs(d) > Math.PI) out[i] = at(out, i) - Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
  }
  return out;
}
