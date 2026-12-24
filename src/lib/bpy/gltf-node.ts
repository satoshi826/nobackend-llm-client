// Where a node of a glTF is
import { arr, numOr, type Json } from './gltfread';
import { mul, quatToMat, scaling, translation, type Mat4, type Quat } from './math';

/** A node's local matrix in glTF's axes */
export function nodeMatrix(n: Json): Mat4 {
  const m = n.matrix;
  if (Array.isArray(m) && m.length === 16) return Array.from({ length: 16 }, (_, i) => numOr(m[(i % 4) * 4 + Math.floor(i / 4)], 0));
  const t = arr(n.translation).map((x) => numOr(x, 0));
  const r = arr(n.rotation).map((x) => numOr(x, 0));
  const s = arr(n.scale).map((x) => numOr(x, 1));
  const q: Quat = r.length === 4 ? [r[3] ?? 1, r[0] ?? 0, r[1] ?? 0, r[2] ?? 0] : [1, 0, 0, 0];
  return mul(mul(translation(t.length === 3 ? [t[0] ?? 0, t[1] ?? 0, t[2] ?? 0] : [0, 0, 0]), quatToMat(q)), scaling(s.length === 3 ? [s[0] ?? 1, s[1] ?? 1, s[2] ?? 1] : [1, 1, 1]));
}
