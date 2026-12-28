// The rounded corner of a bevel where three or more beveled edges meet, as Blender shapes it: one shape for corners like a
// box's, stretched to fit, and for all others a surface subdivided from the corner's borders (Catmull-Clark, corrected at
// the borders). The numbers of both are read from Blender (scripts/bpy-diff/bevel-corners.py says what they are)
import corners from './bevel-corners.json';
import { add, angle, at, dot, length, normalize, scale, sub, type Vec3 } from './math';
import { unsupported } from './scene';

const { box, middle, round, square }: { box: Partial<Record<string, number[]>>; middle: number[]; round: Partial<Record<string, number>>; square: Partial<Record<string, number>> } = corners;

export interface RoundCorner {
  /** The points of the border from rim point k to the next, both ends included */
  border(k: number): Vec3[];
  /** The point p steps from rim point k towards the next and q towards the one before, both at least 1 and at most half */
  inside(k: number, p: number, q: number): Vec3;
}

/**
 * A corner of three or more beveled edges at v: edges[k] is the direction of the edge between rim points k and k + 1,
 * and angles holds the angles between the faces at the edges, in degrees; even: the rim points are as far from every edge
 */
export interface CornerShape {
  v: Vec3;
  edges: Vec3[];
  angles: number[];
  rim: Vec3[];
  even: boolean;
  /** Whether there are edges that stay between the two at each rim point */
  across?: boolean[];
  /** The corners the borders are round in, where these are not on the edges: a bevel of the vertex itself has them at v */
  middles?: Vec3[];
}

/** The turn, in radians, up to which two edges run on straight: Blender changes at 2e-4 where they meet in the middle */
const STRAIGHT_ON = 2e-4;
/**
 * Between what the angles of the faces at the edges, in degrees, have to be at a corner like a box's: each of them, and
 * their sum. Blender's shape changes at an eighth of a turn from the box's 90 and 270 degrees; a corner on the upper
 * limits themselves, as an eight-sided prism's, mostly has the other shape, so these are a hair inside
 */
const EACH = [45, 135 - 1e-3] as const;
const SUM = [225, 315 - 1e-3] as const;
/** Whether a corner has the one shape of a box's corners, stretched to fit */
export function boxLike({ v, edges, angles, rim, even }: CornerShape): boolean {
  if (edges.length !== 3) return false;
  const sum = angles.reduce((a, b) => a + b, 0);
  // Where edges in and edges out meet, one face turns by more than a half around v
  const reflex = rim.some((b, k) => dot(sub(b, v), add(turn(edges, k), turn(edges, k + 2))) < 0);
  return even && !reflex && sum > SUM[0] && sum < SUM[1] && angles.every((a) => a > EACH[0] && a < EACH[1]);
}

/**
 * The exponent of the superellipse x^r + y^r = 1 a profile is: its middle point is at the root of the profile in x and y,
 * so 0.5 is a circle, 0.25 a straight line, and 1 (nearly) two sides of a square
 */
const exponent = (profile: number): number => Math.min(1e6, (-2 * Math.LN2) / Math.log(profile));

/** The n + 1 points of a profile from (1, 0) to (0, 1), each as far from the next as from the one before */
function superellipse(r: number, n: number): [number, number][] {
  // The point at an angle from the first axis, worked out from the larger of its two parts so a large r stays finite
  const point = (t: number): [number, number] => {
    const [c, s] = [Math.cos(t), Math.sin(t)];
    const larger = Math.max(c, s) * (1 + (Math.min(c, s) / Math.max(c, s)) ** r) ** (1 / r);
    return [c / larger, s / larger];
  };
  // Walks n steps of a length from (1, 0): how far round it gets, past the end as far as it would go on
  const walk = (step: number) => {
    const points = [point(0)];
    let t = 0;
    for (let j = 0; j < n; j++) {
      const [x, y] = points[j] ?? [1, 0];
      let [low, high] = [t, Math.PI / 2];
      for (let k = 0; k < 50; k++) {
        const [a, b] = point((low + high) / 2);
        if (Math.hypot(a - x, b - y) < step) low = (low + high) / 2;
        else high = (low + high) / 2;
      }
      t = high;
      points.push(point(t));
    }
    const [x, y] = points[n - 1] ?? [1, 0];
    return { points, short: Math.hypot(x, 1 - y) > step };
  };
  let [low, high] = [0, 2];
  for (let k = 0; k < 50; k++) {
    if (walk((low + high) / 2).short) low = (low + high) / 2;
    else high = (low + high) / 2;
  }
  return walk(high).points.map((p, j) => (j === n ? [0, 1] : p));
}

/** The n + 1 points of a profile from s to e in the parallelogram with corner m: round at 0.5, straight in at 0, else its superellipse */
export function profileLine(s: Vec3, m: Vec3, e: Vec3, n: number, profile: number): Vec3[] {
  if (profile === 0) return legs(s, m, e, n);
  if (profile === 0.5 || n === 1 || isFlat(s, m, e)) return arc(s, m, e, n);
  return superellipse(exponent(profile), n).map(([x, y], j) => (j === 0 ? s : j === n ? e : add(add(m, scale(sub(s, m), 1 - y)), scale(sub(e, m), 1 - x))));
}

/** The points of a corner with n segments; straightIn: its borders run straight in to a corner, at one unlike a box's */
export function roundCorner(shape: CornerShape, n: number, profile: number): RoundCorner {
  const { v, edges, angles, rim, middles, across } = shape;
  const half = Math.floor(n / 2);
  const straightIn = profile === 0;
  if (!straightIn && profile !== 0.5) {
    // Of the other profiles only the middle point of a box's corner is known: it lies on their superellipsoid
    if (n !== 2 || !boxLike(shape)) throw unsupported(`Bevel with profile ${profile} where three or more beveled edges meet`, 'Use at most 2 segments on corners like a box\'s, 1 elsewhere, or profile 0.5.');
    const center = scale(sub(rim.reduce((a, b) => add(a, b)), v), 0.5);
    const out = 3 ** (-1 / exponent(profile));
    return {
      border: (k) => profileLine(turn(rim, k), sub(add(turn(rim, k), turn(rim, k + 1)), center), turn(rim, k + 1), n, profile),
      inside: () => rim.reduce((sum, b) => add(sum, scale(sub(b, center), out)), center)
    };
  }
  if (!straightIn && boxLike(shape)) {
    const table = box[n];
    if (!table) throw unsupported('Bevel with that many segments at a corner where three beveled edges meet', `Use at most ${Object.keys(box).at(-1)} segments.`);
    const center = scale(sub(rim.reduce((a, b) => add(a, b)), v), 0.5);
    const axes = rim.map((b) => sub(b, center));
    return {
      border: (k) => arc(turn(rim, k), sub(add(turn(rim, k), turn(rim, k + 1)), center), turn(rim, k + 1), n, chordAngle),
      inside: (k, p, q) => [0, 1, 2].reduce<Vec3>((a, i) => add(a, scale(turn(axes, k + i), at(table, ((p - 1) * half + q - 1) * 3 + i))), center)
    };
  }
  const full = (straightIn ? square : round)[n];
  if (full === undefined) throw unsupported('Bevel with that many segments at a corner where beveled edges meet', `Use at most ${Object.keys(round).at(-1)} segments.`);
  const borders = rim.map((s, k): Border => {
    const e = turn(rim, k + 1);
    const m = middles ? turn(middles, k) : cornerOf(v, s, e, turn(edges, k), across && (turn(across, k) || turn(across, k + 1)) ? undefined : [turn(edges, k + edges.length - 1), turn(edges, k + 1)]);
    return { points: (count) => (straightIn ? legs : arc)(s, m, e, count), center: straightIn || isFlat(s, m, e) ? undefined : sub(add(s, e), m) };
  });
  // The surface has a power of two segments, at least four; the points of other numbers are read off the next of those
  const fine = Math.max(4, 2 ** Math.ceil(Math.log2(n)));
  const surface = subdivided(borders, add(scale(v, 1 - full), scale(rim.reduce((a, b) => add(a, b)), full / rim.length)), fine);
  // Two edges that run on straight, neither between faces in one plane, are one edge: the points inside lie on it, and of a
  // round border those of its last half. Any others end at it, one or one on each side
  const count = edges.length;
  const ahead = count === 3 ? 1 : 2;
  const bent = (k: number) => turn(angles, k) < 179;
  const straight = count < 5 ? edges.findIndex((d, k) => dot(d, turn(edges, k + ahead)) < -Math.cos(STRAIGHT_ON) && bent(k) && bent(k + ahead)) : -1;
  const onto = straight < 0 ? undefined : (straightIn ? notch : roundEdge)(v, turn(edges, straight), turn(rim, straight), turn(rim, straight + 1));
  const along = (k: number) => [straight, (straight + ahead) % count].includes(k % count);
  // With an even count, the points on the line that runs along such an edge halfway across it
  const midway = (k: number, p: number, q: number) => 2 * half === n && ((p === half && along(k)) || (q === half && along(k + count - 1)));
  if (n === fine) return { border: (k) => turn(borders, k).points(n), inside: (k, p, q) => (onto ? onto(surface(k, p, q), midway(k, p, q)) : surface(k, p, q)) };
  const places = borders.map((b) => placesOn(b.points(n), b.points(fine)));
  return {
    border: (k) => {
      const points = turn(borders, k).points(fine);
      return turn(places, k).map((x, j) => {
        const p = add(scale(turn(points, Math.floor(x)), 1 - (x % 1)), scale(turn(points, Math.ceil(x)), x % 1));
        return onto && !straightIn && j >= n - half && j < n ? onto(p) : p;
      });
    },
    inside(k, p, q) {
      // A point on the line between two sectors is taken in the one it leaves along its own border
      if (n % 2 === 0 && q === half && p < half) return this.inside(k + rim.length - 1, q, p);
      const middle = 2 * p === n && 2 * q === n;
      const x = middle ? fine / 2 : at(turn(places, k), p);
      const y = middle ? fine / 2 : fine - at(turn(places, k + rim.length - 1), n - q);
      const i = Math.floor(x);
      const j = Math.floor(y);
      let sum: Vec3 = [0, 0, 0];
      for (const [a, b] of [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]] as const) {
        const share = (1 - Math.abs(x - a)) * (1 - Math.abs(y - b));
        if (share > 0) sum = add(sum, scale(surface(k, a, b), share));
      }
      return onto ? onto(sum, midway(k, p, q)) : sum;
    }
  };
}

/**
 * The corner of the parallelogram the border over an edge at v is round in: on the edge, or where that lies between two
 * faces in one plane, where the lines through its ends along the edges before and after meet, if they do
 */
function cornerOf(v: Vec3, s: Vec3, e: Vec3, along: Vec3, beside: [Vec3, Vec3] | undefined): Vec3 {
  const m = closestOnLine(v, along, s, e);
  if (!isFlat(s, m, e)) return m;
  if (!beside) return v;
  const [before, after] = beside;
  if (Math.abs(dot(normalize(before), normalize(after))) > 1 - 1e-6) return m;
  return closestOnLine(s, before, e, add(e, after));
}

interface Border {
  /** Its points for a number of segments, both ends included */
  points(n: number): Vec3[];
  /** The center of the arc it is, if it is one */
  center: Vec3 | undefined;
}

/** A point of the surface: p steps from rim point k towards the next and q towards the one before */
type Surface = (k: number, p: number, q: number) => Vec3;

/**
 * The surface inside the borders with n (a power of two from 4) segments. Around its middle it has as many sectors as there are
 * rim points, each with the rim point and half of the two borders beside it. It starts from the rim points, the
 * points halfway along the borders and a middle point, and doubles the segments: each new point is Catmull-Clark's, less
 * the second differences of the borders one and two steps away (their weights are a cubic B-spline's, times 1/12 and 1/48)
 */
function subdivided(borders: Border[], center: Vec3, n: number): Surface {
  const count = borders.length;
  const all = <T>(f: (k: number) => T) => borders.map((_, k) => f(k));
  const mean = (points: Vec3[]) => scale(points.reduce((a, b) => add(a, b)), 1 / points.length);
  // The middle point's own share grows with the number of sectors: 1/8 less this (fitted) is a ninth of it
  const lack = 1 / middle.reduce((sum, c, i) => sum + c * count ** (2 - 2 * i), 0);
  const own = 1 / 8 - lack;
  let size = 2;
  let lines = all((k) => turn(borders, k).points(2));
  // The second difference at step i of each border, none at its ends
  let bends = lines.map((line) => bendsOf(line));
  let points = surfaceOf(lines, 2, () => center);
  while (size < n) {
    const coarse = points;
    const [from, to, half] = [size, size * 2, size];
    const correction = (k: number, p: number, q: number): Vec3 => {
      let sum: Vec3 = [0, 0, 0];
      // The borders near it: those of its own sector and, with four segments, of the next ones
      for (const [border, x, row] of [[k, p, q], [k + count - 1, to - q, p], [k + 1, q, to - p]] as const) {
        if (row > 2) continue;
        for (let i = Math.ceil(x / 2) - 1; i <= Math.floor(x / 2) + 1; i++) {
          const bend = turn(bends, border)[i];
          if (bend) sum = add(sum, scale(bend, -at(NEAR, Math.abs(x - 2 * i)) / (row === 1 ? 1 : 4)));
        }
      }
      return sum;
    };
    const made = new Map<number, Vec3>();
    for (let k = 0; k < count; k++) for (let p = 1; p <= half; p++) for (let q = 1; q < half; q++) made.set((k * to + p) * to + q, add(catmullClark(coarse, k, p, q), correction(k, p, q)));
    const steps = from / 2;
    let c = add(add(scale(coarse(0, steps, steps), 9 * own), scale(mean(all((k) => coarse(k, steps, steps - 1))), 3 / 4 - 6 * own)), scale(mean(all((k) => coarse(k, steps - 1, steps - 1))), 1 / 4 - 3 * own));
    if (from === 2) c = sub(c, scale(mean(all((k) => pointOf(bends, k, 1))), lack));
    size = to;
    lines = borders.map((b) => b.points(to));
    const edge = lines;
    if (to < n) {
      // Blender has the points of an arc's last half a little inside it here
      const inner = borders.map(({ center: o }, k) => turn(edge, k).map((p, i) => (o && 2 * i > to && i < to ? add(p, scale(sub(o, p), Math.sin(Math.PI / 4 / to) ** 2 / 2)) : p)));
      bends = inner.map((line, k) => bendsOf(turn(edge, k), line));
      lines = inner;
    }
    points = surfaceOf(lines, to, (k, p, q) => made.get((k * to + p) * to + q) ?? c);
  }
  return points;
}
/** The weights of a second difference at none, one and two new steps along the border */
const NEAR = [6 / 96, 4 / 96, 1 / 96];

const pointOf = (lines: (Vec3 | undefined)[][], k: number, i: number): Vec3 => turn(lines, k)[i] ?? [0, 0, 0];
/**
 * The one name of a place of a patch with n segments that several sectors have: p steps along a border from its rim
 * point (q is 0 then), the middle of an even patch in sector 0, or a place inside the one sector it lies in
 */
export function placeOf(count: number, n: number, k: number, p: number, q: number): [number, number, number] {
  const s = ((k % count) + count) % count;
  if (q === 0) return p === n ? [(s + 1) % count, 0, 0] : [s, p, 0];
  if (p === 0) return [(s + count - 1) % count, n - q, 0];
  if (2 * p > n) return placeOf(count, n, s + 1, q, n - p);
  if (2 * q > n || (2 * q === n && 2 * p < n)) return placeOf(count, n, s + count - 1, n - q, p);
  return [2 * p === n && 2 * q === n ? 0 : s, p, q];
}
/** The surface with n segments whose points inside a sector, those at its end towards the next one included, `inside` gives */
function surfaceOf(lines: Vec3[][], n: number, inside: Surface): Surface {
  return (k, p, q) => {
    const [s, i, j] = placeOf(lines.length, n, k, p, q);
    return j === 0 ? pointOf(lines, s, i) : inside(s, i, j);
  };
}
/** The second difference of a line's points at each but the ends, whose own place may be another */
const bendsOf = (line: Vec3[], own = line): (Vec3 | undefined)[] => line.map((p, i) => {
  const [before, after] = [line[i - 1], line[i + 1]];
  return before && after ? sub(add(before, after), scale(own[i] ?? p, 2)) : undefined;
});

/** Catmull-Clark's point (p, q) of a surface with twice the segments, where four faces meet around each point */
function catmullClark(of: Surface, k: number, p: number, q: number): Vec3 {
  const [i, j] = [p >> 1, q >> 1];
  const sum = (...at: [number, number, number][]) => at.reduce<Vec3>((a, [x, y, w]) => add(a, scale(of(k, x, y), w)), [0, 0, 0]);
  if (p % 2 && q % 2) return sum([i, j, 1 / 4], [i + 1, j, 1 / 4], [i, j + 1, 1 / 4], [i + 1, j + 1, 1 / 4]);
  if (p % 2) return sum([i, j, 3 / 8], [i + 1, j, 3 / 8], [i, j - 1, 1 / 16], [i + 1, j - 1, 1 / 16], [i, j + 1, 1 / 16], [i + 1, j + 1, 1 / 16]);
  if (q % 2) return sum([i, j, 3 / 8], [i, j + 1, 3 / 8], [i - 1, j, 1 / 16], [i - 1, j + 1, 1 / 16], [i + 1, j, 1 / 16], [i + 1, j + 1, 1 / 16]);
  return sum([i, j, 9 / 16], [i - 1, j, 3 / 32], [i + 1, j, 3 / 32], [i, j - 1, 3 / 32], [i, j + 1, 3 / 32], [i - 1, j - 1, 1 / 64], [i + 1, j - 1, 1 / 64], [i - 1, j + 1, 1 / 64], [i + 1, j + 1, 1 / 64]);
}

export const turn = <T>(list: T[], k: number): T => {
  const x = list[k % list.length];
  if (x === undefined) throw new RangeError(`bevel corner: no element ${k}`);
  return x;
};

/** Moves a point onto the beveled edge that runs along a line through v, from its border at s to that at e */
type Onto = (v: Vec3, along: Vec3, s: Vec3, e: Vec3) => (p: Vec3, midway?: boolean) => Vec3;

/** A round one: a quarter circle whose center is across the parallelogram from v, and whose radii are s and e from v */
const roundEdge: Onto = (v, along, s, e) => {
  const across = acrossEdge(v, along, s, e);
  return (p) => {
    const { r, x, y } = across(p);
    return add(p, scale(r, 1 / Math.hypot(length(x) / length(across.a), length(y) / length(across.b)) - 1));
  };
};

/** One straight in, onto the nearer of its two sides; midway: into the line where they meet */
const notch: Onto = (v, along, s, e) => {
  const across = acrossEdge(v, along, s, e);
  return (p, midway) => {
    const { r, x, y } = across(p);
    return sub(p, midway ? r : length(x) < length(y) ? x : y);
  };
};

/** How far a point is across the edge, from the point across the parallelogram from v: r, and its parts x along a and y along b */
function acrossEdge(v: Vec3, along: Vec3, s: Vec3, e: Vec3) {
  const flat = (p: Vec3): Vec3 => sub(sub(p, v), scale(along, dot(sub(p, v), along)));
  const [a, b] = [flat(s), flat(e)];
  const [aa, ab, bb] = [dot(a, a), dot(a, b), dot(b, b)];
  const det = aa * bb - ab * ab;
  const of = (p: Vec3) => {
    const r = sub(flat(p), add(a, b));
    const [ra, rb] = [dot(r, a), dot(r, b)];
    return { r, x: scale(a, (ra * bb - rb * ab) / det), y: scale(b, (rb * aa - ra * ab) / det) };
  };
  return Object.assign(of, { a, b });
}

/**
 * The n + 1 points of a quarter circle from s to e, in the parallelogram with corner m; even steps from s to e where
 * these are within 2 degrees of a line through m
 */
export function arc(s: Vec3, m: Vec3, e: Vec3, n: number, angleAt = (j: number, n: number) => (j / n) * (Math.PI / 2)): Vec3[] {
  const flat = isFlat(s, m, e);
  return Array.from({ length: n + 1 }, (_, j) => {
    if (flat) return add(scale(s, 1 - j / n), scale(e, j / n));
    const t = angleAt(j, n);
    return j === 0 ? s : j === n ? e : add(add(m, scale(sub(s, m), 1 - Math.sin(t))), scale(sub(e, m), 1 - Math.cos(t)));
  });
}

// A border with an end on its own corner is straight too
const isFlat = (s: Vec3, m: Vec3, e: Vec3) => angle(sub(s, m), sub(e, m)) > Math.PI - Math.PI / 90 + 1e-6 || Math.min(length(sub(s, m)), length(sub(e, m))) < 1e-6;

/** The n + 1 points of the border straight in from s to the corner across from m, and out to e */
function legs(s: Vec3, m: Vec3, e: Vec3, n: number): Vec3[] {
  if (isFlat(s, m, e)) return arc(s, m, e, n);
  return Array.from({ length: n + 1 }, (_, j) => (j > n - j ? add(e, scale(sub(s, m), legAt(n - j, n))) : add(s, scale(sub(e, m), legAt(j, n)))));
}
/** Where step j of n is on its side of such a border, as a part of it. With an odd count the middle step cuts across the corner */
export const legAt = (j: number, n: number): number => (n % 2 ? j / (Math.floor(n / 2) + Math.SQRT1_2) : j / (n / 2));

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
