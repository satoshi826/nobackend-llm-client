// What several bones make together of what they carry: the mean of their moves, or one that keeps volumes. Shared by the
// Armature modifier and the Armature constraint
import { boneLength, restMatrix, type Bone } from './bones';
import { add, at, dot, invert, length, matToQuat, mul, mulQuat, normalize, quatToMat, scale, sub, transformPoint, type Mat4, type Quat, type Vec3 } from './math';

/** A bone that carries something: how much it counts, how it has moved from its rest, and its axes there, all in one space */
export interface Carrier {
  weight: number;
  move: Mat4;
  rest: Mat4;
}

/** The moves of the carriers, each as much as it counts; none when nothing counts. keepsVolume: at the place that is told, by their turns and sizes */
export function carried(all: readonly Carrier[], keepsVolume?: Vec3): Mat4 | undefined {
  const some = all.filter((c) => c.weight > 0);
  const total = some.reduce((n, c) => n + c.weight, 0);
  if (!total) return undefined;
  return keepsVolume ? rolled(some.map((c) => ({ part: c.weight / total, by: rigid(c, keepsVolume) }))) : mixed(some.map((c) => ({ part: c.weight / total, m: c.move })));
}
const mixed = (all: { part: number; m: Mat4 }[]): Mat4 => {
  const x = (k: number): number => all.reduce((n, { part, m }) => n + part * at(m, k), 0);
  return [x(0), x(1), x(2), x(3), x(4), x(5), x(6), x(7), x(8), x(9), x(10), x(11), x(12), x(13), x(14), x(15)];
};

// Dual quaternions (Kavan and others, 2007): a turn and a place as one ------------------------------------------------

/** A move as a turn with its place, and the sizes that go before it */
interface Rigid {
  turn: Quat;
  dual: Quat;
  size: Mat4;
}
const column = (m: Mat4, k: number): Vec3 => normalize([at(m, k), at(m, 4 + k), at(m, 8 + k)]);
/** The turn of a bone's matrix, by its length and what is left of X across it */
function turnOf(m: Mat4): Mat4 {
  const y = column(m, 1);
  const x = normalize(sub(column(m, 0), scale(y, dot(column(m, 0), y))));
  const z: Vec3 = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, 0, 0, 0, 1];
}
function rigid({ move, rest }: Carrier, here: Vec3): Rigid {
  const turn = mul(turnOf(mul(move, rest)), invert(turnOf(rest)));
  // The place goes where the move takes it, and what the turn does not do is left to the sizes about it
  const p = sub(transformPoint(move, here), transformPoint(turn, here));
  const whole: Mat4 = [...turn];
  [whole[3], whole[7], whole[11]] = p;
  const q = matToQuat(turn);
  const dual = mulQuat([0, ...p], q);
  return { turn: q, dual: [dual[0] / 2, dual[1] / 2, dual[2] / 2, dual[3] / 2], size: mul(invert(whole), move) };
}
function rolled(all: { part: number; by: Rigid }[]): Mat4 {
  const [turn, dual]: [Quat, Quat] = [[0, 0, 0, 0], [0, 0, 0, 0]];
  const first = all[0]?.by.turn ?? turn;
  for (const { part, by } of all) {
    // The shorter way round
    const k = by.turn.reduce((n, x, i) => n + x * at(first, i), 0) < 0 ? -part : part;
    for (let i = 0; i < 4; i++) {
      turn[i] = at(turn, i) + k * at(by.turn, i);
      dual[i] = at(dual, i) + k * at(by.dual, i);
    }
  }
  const l = Math.hypot(...turn);
  const q: Quat = [turn[0] / l, turn[1] / l, turn[2] / l, turn[3] / l];
  const place = mulQuat([dual[0] / l, dual[1] / l, dual[2] / l, dual[3] / l], [q[0], -q[1], -q[2], -q[3]]);
  const m = quatToMat(q);
  [m[3], m[7], m[11]] = [place[1] * 2, place[2] * 2, place[3] * 2];
  return mul(m, mixed(all.map(({ part, by }) => ({ part, m: by.size }))));
}

// Envelopes -----------------------------------------------------------------------------------------------------------

/** How much a bone at rest carries of what is near it, by its envelope and before its weight: a point is in the armature's space */
export function inEnvelope(b: Bone, p: Vec3): number {
  const rest = restMatrix(b);
  const long = boneLength(b);
  const way = sub(p, b.head);
  const axis: Vec3 = [at(rest, 1), at(rest, 5), at(rest, 9)];
  const along = Math.max(0, Math.min(long, dot(way, axis)));
  const far = length(sub(p, add(b.head, scale(axis, along)))) - (b.headRadius + ((b.tailRadius - b.headRadius) * along) / long);
  if (far <= 0) return 1;
  return far >= b.envelopeDistance ? 0 : 1 - (far / b.envelopeDistance) ** 2;
}
