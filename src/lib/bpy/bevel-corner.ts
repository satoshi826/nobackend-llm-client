// The rounded corner of a bevel where three beveled edges meet, as Blender shapes it: one shape for corners like a
// box's, stretched to fit, and one for all others. Both are read from Blender (scripts/bpy-diff/bevel-corners.py, which
// says what the numbers are)
import corners from './bevel-corners.json';
import { add, at, dot, length, scale, sub, type Vec3 } from './math';
import { unsupported } from './scene';

const { box, skew, pull }: Record<'box' | 'skew', Partial<Record<string, number[]>>> & { pull: Partial<Record<string, number>> } = corners;

type Three<T> = [T, T, T];

export interface RoundCorner {
  /** The points of the border from bound vertex k to the next, both ends included */
  border(k: number): Vec3[];
  /** The point p steps from bound vertex k towards the next and q towards the one before, both at least 1 */
  inside(k: number, p: number, q: number): Vec3;
}

/**
 * The corner at v with n segments; edges[k] is the direction of the edge between bound vertices k and k + 1, and angles
 * holds the angles between the faces at the edges, in degrees; even: the bound vertices are as far from every edge
 */
export function roundCorner(v: Vec3, edges: Three<Vec3>, angles: number[], bounds: Three<Vec3>, n: number, even: boolean): RoundCorner {
  const half = Math.floor(n / 2);
  const sum = angles.reduce((a, b) => a + b, 0);
  // Where edges in and edges out meet, one face turns by more than a half around v
  const reflex = bounds.some((b, k) => dot(sub(b, v), add(turn(edges, k), turn(edges, k + 2))) < 0);
  if (even && !reflex && sum > 225 && sum < 315 && angles.every((a) => a > 45 && a < 135)) {
    const table = box[n];
    if (!table) throw tooMany(box);
    const center = scale(sub(bounds.reduce((a, b) => add(a, b)), v), 0.5);
    const axes = bounds.map((b) => sub(b, center));
    return {
      border: (k) => arc(turn(bounds, k), sub(add(turn(bounds, k), turn(bounds, k + 1)), center), turn(bounds, k + 1), n, chordAngle),
      inside: (k, p, q) => [0, 1, 2].reduce<Vec3>((a, i) => add(a, scale(turn(axes, k + i), at(table, ((p - 1) * half + q - 1) * 3 + i))), center)
    };
  }
  // The other shape is known for 4 and 8 segments; other numbers are read off the next of those
  const fine = n <= 4 ? 4 : 8;
  const table = skew[fine];
  if (!table || n > fine) throw tooMany(skew);
  const mids = bounds.map((b, k) => closestOnLine(v, turn(edges, k), b, turn(bounds, k + 1)));
  const border = (k: number, count: number) => arc(turn(bounds, k), turn(mids, k), turn(bounds, k + 1), count);
  const weights = (p: number, q: number) => table.slice(((p - 1) * (fine / 2) + q - 1) * 6, ((p - 1) * (fine / 2) + q) * 6);
  const point = (k: number, p: number, q: number): Vec3 => {
    if (p > fine / 2) return point(k + 1, q, fine - p);
    if (q > fine / 2) return point(k + 2, fine - q, p);
    if (!q) return turn(border(k, fine), p);
    if (!p) return turn(border(k + 2, fine), fine - q);
    return weights(p, q).reduce<Vec3>((a, w, i) => add(a, scale(sub(turn(i < 3 ? bounds : mids, k + i), v), w)), v);
  };
  if (n === fine) return { border: (k) => border(k, n), inside: point };
  const places = [0, 1, 2].map((k) => placesOn(border(k, n), border(k, fine)));
  const lift = scale(sub(v, scale(bounds.reduce((a, b) => add(a, b)), 1 / 3)), pull[n] ?? 0);
  return {
    border: (k) => {
      const points = border(k, fine);
      return turn(places, k).map((x) => add(scale(turn(points, Math.floor(x)), 1 - (x % 1)), scale(turn(points, Math.ceil(x)), x % 1)));
    },
    inside(k, p, q) {
      // A point on the line between two thirds is taken in the one it leaves along its own border
      if (n % 2 === 0 && q === half && p < half) return this.inside(k + 2, q, p);
      const middle = 2 * p === n && 2 * q === n;
      const x = middle ? fine / 2 : at(turn(places, k), p);
      const y = middle ? fine / 2 : fine - at(turn(places, k + 2), n - q);
      const i = Math.floor(x);
      const j = Math.floor(y);
      let sum: Vec3 = [0, 0, 0];
      for (const [a, b] of [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]] as const) {
        const share = (1 - Math.abs(x - a)) * (1 - Math.abs(y - b));
        const own = a && b ? 1 - weights(a, b).reduce((s, w) => s + w, 0) : 0;
        sum = add(sum, scale(add(point(k, a, b), scale(lift, own)), share));
      }
      return sum;
    }
  };
}

const turn = <T>(list: T[], k: number): T => {
  const x = list[k % list.length];
  if (x === undefined) throw new RangeError(`bevel corner: no element ${k}`);
  return x;
};

const tooMany = (table: Partial<Record<string, number[]>>) => unsupported(`Bevel with that many segments at a corner where three beveled edges meet${table === skew ? ' at angles far from a box\'s' : ''}`, `Use at most ${Object.keys(table).at(-1)} segments.`);

/** The n + 1 points of a quarter circle from s to e, in the parallelogram with corner m */
export function arc(s: Vec3, m: Vec3, e: Vec3, n: number, angleAt = (j: number, n: number) => (j / n) * (Math.PI / 2)): Vec3[] {
  return Array.from({ length: n + 1 }, (_, j) => {
    const t = angleAt(j, n);
    return j === 0 ? s : j === n ? e : add(add(m, scale(sub(s, m), 1 - Math.sin(t))), scale(sub(e, m), 1 - Math.cos(t)));
  });
}

/**
 * The angle of step j of n on a box-like corner's border: read along the chords of a quarter circle in the next power of
 * two steps, up to 0.04 degrees off an even step
 */
function chordAngle(j: number, n: number): number {
  const fine = 2 ** Math.ceil(Math.log2(n));
  const step = Math.PI / 2 / fine;
  const x = (j / n) * fine;
  const middle = Math.floor(x) + 0.5;
  return middle * step + Math.atan(2 * (x - middle) * Math.tan(step / 2));
}

/** The point of the line through p along d nearest the line through a and b */
export function closestOnLine(p: Vec3, d: Vec3, a: Vec3, b: Vec3): Vec3 {
  const u = sub(b, a);
  const w0 = sub(p, a);
  const A = dot(d, d), B = dot(d, u), C = dot(u, u), D = dot(d, w0), E = dot(u, w0);
  const den = A * C - B * B;
  const t = Math.abs(den) < 1e-12 ? 0 : (B * E - C * D) / den;
  return add(p, scale(d, t));
}

/** Where a line's points fall among those of a finer one, by the length along each: 1.5 is halfway from 1 to 2 */
function placesOn(line: Vec3[], fine: Vec3[]): number[] {
  const along = (l: Vec3[]) => {
    let sum = 0;
    const out = l.map((p, i) => (sum += i ? length(sub(p, l[i - 1] ?? p)) : 0));
    return out.map((x) => x / sum);
  };
  const marks = along(fine);
  return along(line).map((x, i, all) => {
    if (i === 0) return 0;
    if (i === all.length - 1) return fine.length - 1;
    const k = marks.findIndex((m) => m > x) - 1;
    return k + (x - at(marks, k)) / (at(marks, k + 1) - at(marks, k));
  });
}
