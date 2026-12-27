// The Spline IK constraint: lays a chain of bones along a curve, each from where the one before ends, turned the shortest
// way to where the curve goes
import { boneLength, type Bone } from './bones';
import { pathOf } from './constraint-path';
import { between, moved, placed, shortest, type Constraint } from './constraints';
import { evalNotes } from './eval-notes';
import { add, at, invert, length, mul, normalize, scale, sizes, sub, transformPoint, turnOf, type Mat4, type Vec3 } from './math';
import type { Obj } from './scene';

const origin = (m: Mat4): Vec3 => [at(m, 3), at(m, 7), at(m, 11)];

/** A chain from its first bone to the one with the constraint, each as its pose alone puts it in the armature */
export interface SplineChain {
  c: Constraint;
  bones: Bone[];
  posed: Mat4[];
  /** Where the armature and the curve object stand */
  place: Mat4;
  curve: Obj;
  curveWorld: Mat4;
}

/** Where the bones of the chain stand, in the armature's space; nothing when there is no curve to go along */
export function alongCurve({ c, bones, posed, place, curve, curveWorld }: SplineChain): Mat4[] | undefined {
  const data = curve.data;
  const path = data && 'splines' in data && data.usePath ? pathOf(curve) : undefined;
  if (!path?.length) return undefined;
  const on = (name: string): boolean => c.settings.get(name) === true;
  const num = (name: string): number => Number(c.settings.get(name));
  const [yMode, xzMode] = [String(c.settings.get('y_scale_mode')), String(c.settings.get('xz_scale_mode'))];
  // With the chain offset the curve's points are taken as they are, from where the chain starts
  const start = transformPoint(place, origin(posed[0] ?? place));
  const first = path.at(0).co;
  const inArmature = invert(place);
  const point = (t: number): Vec3 => transformPoint(inArmature, on('use_chain_offset') ? add(start, sub(path.at(t).co, first)) : transformPoint(curveWorld, path.at(t).co));
  const rest = bones.map(boneLength);
  const whole = rest.reduce((a, b) => a + b, 0);
  const got: Mat4[] = [];
  let [t, gone] = [0, 0];
  bones.forEach((_, i) => {
    const [own, long] = [posed[i] ?? place, rest[i] ?? 0];
    const size = sizes(own);
    // Stretched to fit, each has its share of the curve; else its own length, from where the last one ended
    gone += long;
    const to = yMode !== 'FIT_CURVE' ? path.beyond(t, long * (yMode === 'BONE_ORIGINAL' ? size[1] : 1)) : on('use_even_divisions') ? (i + 1) / bones.length : gone / whole;
    if (to > 1 + 1e-6 && !path.cyclic) evalNotes.add(`Warning: a Spline IK chain of "${curve.name}" is longer than the curve: past its end Blender may put the bones elsewhere. Make the curve longer or set y_scale_mode to FIT_CURVE.`);
    const [head, tail] = [point(t), point(to)];
    // As the bones before it have been turned and moved
    const [last, was] = [got[i - 1], posed[i - 1]];
    const turned = last && was ? mul(mul(turnOf(last), invert(turnOf(was))), turnOf(own)) : turnOf(own);
    const from = last && was ? origin(mul(mul(last, invert(was)), own)) : origin(own);
    const way = shortest(normalize([at(turned, 1), at(turned, 5), at(turned, 9)]), normalize(sub(tail, head)));
    const stretch = length(sub(tail, head)) / long;
    const kept = on('use_original_scale') ? size : ([1, 1, 1] satisfies Vec3);
    const thick = (k: number): number => {
      const plain = stretch / kept[1];
      const volume = Math.min(on('use_bulge_max') ? num('bulge_max') : Infinity, Math.max(on('use_bulge_min') ? num('bulge_min') : 0, plain ** -num('bulge')));
      const by = xzMode === 'BONE_ORIGINAL' ? (size[k] ?? 1) : xzMode === 'INVERSE_PRESERVE' ? (kept[k] ?? 1) / plain : xzMode === 'VOLUME_PRESERVE' ? (kept[k] ?? 1) * Math.sqrt(volume) : 1;
      return on('use_curve_radius') ? (by * (path.at(t).radius + path.at(to).radius)) / 2 : by;
    };
    const full = placed(mul(way, turned), [thick(0), stretch, thick(2)], head);
    // Short of full influence only the first bone moves towards the curve: the others follow it
    const part = c.influence < 1 ? moved(between(placed(turned, size, from), full, c.influence), i ? from : add(from, scale(sub(head, from), c.influence))) : full;
    got.push(part);
    t = to;
  });
  return got;
}
