// Matrices mixed as Blender mixes them: their places, turns and sizes apart
import { at, decompose, det3, quatToMat, type Mat4 } from '../../math';
import { matRotation } from '../ops';
import { rowOf, type Kind, type Row } from '../set';

/** Mixes matrices with the function that mixes any other values */
export function mixedMatrices(from: Row, mix: (t: Kind, a: Row) => Row): Row {
  const n = from.length / 16;
  const [places, turns, sizes] = [rowOf('VECTOR', n), rowOf('ROTATION', n), rowOf('VECTOR', n)];
  for (let i = 0; i < n; i++) {
    const m: Mat4 = Array.from(from.subarray(i * 16, i * 16 + 16));
    const { t, s } = decompose(m);
    places.set(t, i * 3);
    sizes.set(s, i * 3);
    turns.set(matRotation(det3(m) < 0 ? m.map((x) => -x) : m), i * 4);
  }
  const [place, turn, size] = [mix('VECTOR', places), mix('ROTATION', turns), mix('VECTOR', sizes)];
  const out = rowOf('MATRIX', place.length / 3);
  for (let i = 0; i < out.length / 16; i++) {
    const m = quatToMat([at(turn, i * 4), at(turn, i * 4 + 1), at(turn, i * 4 + 2), at(turn, i * 4 + 3)]);
    for (let r = 0; r < 3; r++) {
      for (let k = 0; k < 3; k++) m[r * 4 + k] = at(m, r * 4 + k) * at(size, i * 3 + k);
      m[r * 4 + 3] = at(place, i * 3 + r);
    }
    out.set(m, i * 16);
  }
  return out;
}
