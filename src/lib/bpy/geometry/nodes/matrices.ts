// Matrices mixed as Blender mixes them: their places, turns and stretches apart
import { add, at, cross, decompose, det3, dot, eulerToQuat, identity, matToEuler, matToQuat, normalizeQuat, quatToMat, scale, type Mat4, type Quat, type Vec3 } from '../../math';
import { unsupported } from '../../scene';
import { rowOf, type Kind, type Row } from '../set';

/** A matrix's rotation, by way of Euler angles as Blender takes it: a mirroring matrix gives another than Matrix.decompose */
export const matRotation = (m: Mat4): Quat => eulerToQuat(matToEuler(m));

/** An instance's rotation: as Matrix.decompose gives it, but made a unit quaternion already where shear puts its squared length this far from 1 */
export function instanceRotation(m: Mat4): Quat {
  const { r } = decompose(m);
  return Math.abs(r.reduce((sum, x) => sum + x * x, 0) - 1) > NOT_UNIT ? normalizeQuat(r) : r;
}
const NOT_UNIT = 0.0002;

type Three = [Vec3, Vec3, Vec3];
/** What is mixed of a matrix: its place, its turn, and what is stretched before the turn, by columns */
type Parts = (m: Mat4) => { place: Vec3; turn: Quat; stretch: Three };
const placeOf = (m: Mat4): Vec3 => [at(m, 3), at(m, 7), at(m, 11)];
const rowsOf = (m: Mat4): Three => [[at(m, 0), at(m, 1), at(m, 2)], [at(m, 4), at(m, 5), at(m, 6)], [at(m, 8), at(m, 9), at(m, 10)]];
const alongAxes = ([x, y, z]: Vec3): Three => [[x, 0, 0], [0, y, 0], [0, 0, z]];
const cofactors = ([a, b, c]: Three): Three => [cross(b, c), cross(c, a), cross(a, b)];
/** Whether a matrix makes everything flat, as far as 32 bits tell */
function isFlat(m: Three): boolean {
  const c = cofactors(m);
  return Math.abs(dot(m[0], c[0])) <= 1e-6 * Math.hypot(...c.flat()) * Math.max(...m.flat().map(Math.abs));
}
/** A matrix turned over where it mirrors */
function upright(m: Mat4): Mat4 {
  // One along the axes has no rounding
  if (isFlat(rowsOf(m)) && [1, 2, 4, 6, 8, 9].some((i) => m[i])) throw unsupported('Mixing 4x4 matrices of which one makes everything flat', 'There rounding decides what Blender gives. Give the axis without a size a small one instead, such as 0.001.');
  return det3(m) < 0 ? m.map((x) => -x) : m;
}

/** As most nodes take it: a size for each axis, all negative where the matrix mirrors, and no shear */
export const sized: Parts = (m) => ({ place: placeOf(m), turn: matRotation(upright(m)), stretch: alongAxes(decompose(m).s) });
/** As between the four corners of a quad: the sizes are never negative, and the turn is read off the axes at their lengths,
 * not at one, which gives another where these differ */
export const unsigned: Parts = (m) => {
  const { s } = decompose(m);
  return { place: placeOf(m), turn: matToQuat(upright(m)), stretch: alongAxes([Math.abs(s[0]), Math.abs(s[1]), Math.abs(s[2])]) };
};
/** The rotation nearest to a matrix that does not mirror, by rows: the mean of the matrix and its inverse turned over, until it
 * no longer changes */
function nearest(m: Three): Three {
  if (isFlat(m)) {
    // One along the axes keeps its sides, and is turned over as a whole where that mirrors
    const [x, y, z] = [m[0][0] < 0 ? -1 : 1, m[1][1] < 0 ? -1 : 1, m[2][2] < 0 ? -1 : 1];
    return alongAxes(scale([x, y, z], x * y * z));
  }
  const size = Math.max(...m.flat().map(Math.abs));
  let q: Three = [scale(m[0], 1 / size), scale(m[1], 1 / size), scale(m[2], 1 / size)];
  for (let i = 0; i < 40; i++) {
    const c = cofactors(q);
    const volume = dot(q[0], c[0]);
    const half = (r: Vec3, to: Vec3): Vec3 => scale(add(r, scale(to, 1 / volume)), 0.5);
    q = [half(q[0], c[0]), half(q[1], c[1]), half(q[2], c[2])];
  }
  return q;
}
/** As between two: the nearest rotation, and all that is left, shear too */
export const sheared: Parts = (m) => {
  const [a, b, c] = nearest(rowsOf(upright(m)));
  const left = (k: number): Vec3 => add(add(scale(a, at(m, k)), scale(b, at(m, 4 + k))), scale(c, at(m, 8 + k)));
  return { place: placeOf(m), turn: matToQuat([...a, 0, ...b, 0, ...c, 0, 0, 0, 0, 1]), stretch: [left(0), left(1), left(2)] };
};

/** Mixes matrices with the function that mixes any other values. Where that gives no rotation at all, nothing went in, and the
 * matrix moves nothing */
export function mixedMatrices(from: Row, mix: (t: Kind, a: Row) => Row, parts: Parts = sized): Row {
  const n = from.length / 16;
  const vectors = (): Row => rowOf('VECTOR', n);
  const [places, turns, stretches] = [vectors(), rowOf('ROTATION', n), [vectors(), vectors(), vectors()]];
  for (let i = 0; i < n; i++) {
    const { place, turn, stretch } = parts(Array.from(from.subarray(i * 16, i * 16 + 16)));
    places.set(place, i * 3);
    turns.set(turn, i * 4);
    stretches.forEach((s, k) => s.set(stretch[k] ?? [], i * 3));
  }
  const [place, turn, stretch] = [mix('VECTOR', places), mix('ROTATION', turns), stretches.map((s) => mix('VECTOR', s))];
  const out = rowOf('MATRIX', place.length / 3);
  for (let i = 0; i < out.length / 16; i++) {
    const q: Quat = [at(turn, i * 4), at(turn, i * 4 + 1), at(turn, i * 4 + 2), at(turn, i * 4 + 3)];
    if (!q.some(Boolean)) {
      out.set(identity(), i * 16);
      continue;
    }
    const m = quatToMat(q);
    for (let r = 0; r < 3; r++) {
      const turned: Vec3 = [at(m, r * 4), at(m, r * 4 + 1), at(m, r * 4 + 2)];
      stretch.forEach((s, k) => (out[i * 16 + r * 4 + k] = dot(turned, [at(s, i * 3), at(s, i * 3 + 1), at(s, i * 3 + 2)])));
      out[i * 16 + r * 4 + 3] = at(place, i * 3 + r);
    }
    out[i * 16 + 15] = 1;
  }
  return out;
}
