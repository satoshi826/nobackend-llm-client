import { expect, test } from 'vitest';
import { reach, type Joint } from './ik';
import { add, mulQuat, sub, type Quat, type Vec3 } from './math';

const axes = Array.from({ length: 3 }, () => ({ locked: false, min: -Infinity, max: Infinity, stiffness: 0 }));
const STILL: Quat = [1, 0, 0, 0];
/** Where a leg of two bones, from (0, 0, 1) over the knee to the origin, ends when it reaches for a place */
function footAt(knee: Vec3, goal: Vec3): Vec3 {
  const joints: Joint[] = [{ parent: -1, head: [0, 0, 1], turn: STILL, rest: STILL, axes }, { parent: 0, head: knee, turn: STILL, rest: STILL, axes }];
  const shin = reach(joints, [{ joint: 1, tip: [0, 0, 0], weight: 1, goal, turnWeight: 0, turn: STILL, part: 1 }], 500)[1];
  if (!shin) throw new Error('no shin');
  const [w, x, y, z] = shin.by;
  const [, a, b, c] = mulQuat(mulQuat(shin.by, [0, ...sub([0, 0, 0], knee)]), [w, -x, -y, -z]);
  return add(shin.head, [a, b, c]);
}

test('a leg reaches what is near enough, and is stretched out towards the rest, also from where it folds onto itself', () => {
  for (const bend of [-0.05, -0.01, -0.2, 0.05]) {
    for (const goal of [[0, 0.2, 0.3], [0.3, 0.4, 0.6], [0, 0, 3], [0, 0.01, 2], [0.3, 0, 5], [0, -2, 0]] satisfies Vec3[]) {
      const at = footAt([0, bend, 0.5], goal);
      const far = Math.hypot(goal[0], goal[1], goal[2] - 1);
      const left = Math.max(0, far - 2 * Math.hypot(bend, 0.5));
      expect(Math.hypot(...sub(at, goal)) - left).toBeLessThan(0.01);
    }
  }
});
