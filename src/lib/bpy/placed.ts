// Where an object, or a posed bone beside its rest, stands: a location, a rotation in one of Blender's kinds, a scale
import { at, axisAngleToQuat, decompose, eulerToMat, eulerToQuat, f32v, matToEuler, mul, normalizeQuat, quatToMat, scaling, translation, type Mat4, type Quat, type Vec3 } from './math';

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
    const [a, ...axis] = p.rotationAxisAngle;
    return quatToMat(axisAngleToQuat(axis, a));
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
  else if (p.rotationMode === 'AXIS_ANGLE') p.rotationAxisAngle = axisAngle(r);
  else {
    // The angles of the columns, or where a scaled parent has them out of right angles, those of the nearest rotation
    const facing = s[0] < 0 ? m.map((x) => -x) : m;
    const skewed = [[0, 1], [0, 2], [1, 2]].some(([a = 0, b = 0]) => Math.abs([0, 4, 8].reduce((d, r) => d + at(m, r + a) * at(m, r + b), 0)) > 1e-6 * Math.abs(at(s, a) * at(s, b)));
    p.rotationEuler = f32v(compatibleEuler(matToEuler(skewed ? quatToMat(r) : facing, p.rotationMode), p.rotationEuler));
  }
}

/** Gives it the rotation alone of a matrix: its angles are those of the matrix's axes, also where they are out of right angles */
export function turnTo(p: Placed, m: Mat4): void {
  const { location, scale } = p;
  if (p.rotationMode.length === 3) p.rotationEuler = f32v(compatibleEuler(matToEuler(m, p.rotationMode), p.rotationEuler));
  else placeAt(p, m);
  Object.assign(p, { location, scale });
}

function axisAngle([w, x, y, z]: Quat): Placed['rotationAxisAngle'] {
  const a = 2 * Math.acos(Math.max(-1, Math.min(1, w)));
  const sn = Math.sqrt(1 - w * w);
  return f32v(sn < 1e-6 ? [a, 0, 1, 0] : [a, x / sn, y / sn, z / sn]);
}

/** Has it keep its rotation in another kind: what it was in goes over, but the angles of one order of axes stay as they are in another */
export function turnMode(p: Placed, mode: string): void {
  const from = p.rotationMode;
  p.rotationMode = mode;
  const euler = from.length === 3;
  if (from === mode || (euler && mode.length === 3)) return;
  const [angle, ...axis] = p.rotationAxisAngle;
  if (from === 'QUATERNION') p.rotationQuaternion = f32v(normalizeQuat(p.rotationQuaternion));
  const q = euler ? eulerToQuat(p.rotationEuler, from) : from === 'QUATERNION' ? p.rotationQuaternion : axisAngleToQuat(axis, angle);
  if (mode === 'QUATERNION') p.rotationQuaternion = f32v(q);
  else if (mode === 'AXIS_ANGLE') p.rotationAxisAngle = axisAngle(q);
  else p.rotationEuler = f32v(matToEuler(quatToMat(q), mode));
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
