// Catmull-Clark on flat arrays, as OpenSubdiv has it: one level, and the limit surface
import { int, Net, num } from './catmull-net';
import { at } from './math';

/** Points with values of one dimension (positions, or UVs), and the faces over them */
export interface Grid {
  net: Net;
  /** How many numbers a point has */
  size: number;
  values: Float64Array;
}

/** The rules where the surface ends: linear (UV island borders, Simple) or smooth, keeping corners or not */
export interface Rules {
  linear: boolean;
  linearBorder: boolean;
  keepCorners: boolean;
}

/** How sharp each edge and each point is, 0 for not at all */
export interface Creases {
  edges: Float64Array;
  points: Float64Array;
}

/** A point's value */
export const valueAt = ({ values, size }: Grid, v: number): number[] => {
  const own: number[] = [];
  for (let k = v * size; k < (v + 1) * size; k++) own.push(num(values, k));
  return own;
};
export const avg = (vs: number[][]): number[] => {
  const out = vs[0] ? vs[0].map(() => 0) : [];
  for (const v of vs) for (let k = 0; k < v.length; k++) out[k] = at(out, k) + at(v, k) / vs.length;
  return out;
};
export const comb = (terms: [number, number[]][]): number[] => {
  const out = terms[0] ? terms[0][1].map(() => 0) : [];
  for (const [w, v] of terms) for (let k = 0; k < v.length; k++) out[k] = at(out, k) + w * at(v, k);
  return out;
};

/** From here on nothing is rounded, however often it is subdivided */
const SHARPEST = 10;
export const sharpness = (crease: number): number => (crease >= 1 ? Infinity : SHARPEST * Math.max(0, crease) ** 2);
/** What a level leaves of a sharpness */
export const blunted = (s: number): number => (s >= SHARPEST ? s : Math.max(0, s - 1));

/** What decides how a point moves: the other ends of its sharp edges, those of the border among them, and whether it stays where it is */
interface Hold {
  ends: { to: number; sharp: number }[];
  own: number;
}
type Rule = 'smooth' | 'crease' | 'corner';
function ruleOf({ ends, own }: Hold): Rule {
  const n = ends.filter((e) => e.sharp > 0).length;
  return own > 0 || n > 2 ? 'corner' : n === 2 ? 'crease' : 'smooth';
}

/** What holds a point in a mesh, its border edges and creases; undefined for nothing */
function holdOf(net: Net, v: number, r: Rules, c: Creases | undefined): Hold | undefined {
  const { starts, all } = net.pointEdges;
  const [from, end] = [int(starts, v), int(starts, v + 1)];
  const own = c ? num(c.points, v) : 0;
  let [border, held] = [0, own > 0];
  for (let i = from; i < end; i++) {
    const e = int(all, i);
    if (int(net.uses, e) !== 2) border++;
    else if (c && num(c.edges, e) > 0) held = true;
  }
  if (!border && !held) return undefined;
  const corners = net.pointCorners.starts;
  const fixed = border && (r.linearBorder || border !== 2 || (r.keepCorners && int(corners, v + 1) - int(corners, v) === 1));
  const ends: Hold['ends'] = [];
  for (let i = from; i < end; i++) {
    const e = int(all, i);
    const sharp = int(net.uses, e) !== 2 ? Infinity : c ? num(c.edges, e) : 0;
    if (sharp > 0) ends.push({ to: net.across(e, v), sharp });
  }
  return { ends, own: fixed ? Infinity : own };
}

/** One level: the old points moved, the faces' points, then the edges'; each corner of a face becomes a quad */
export function refine(g: Grid, r: Rules, c: Creases | undefined): Grid & { halves: Int32Array } {
  const { net, size, values } = g;
  const { starts, points, ends, uses, beside, count, faceCount, edgeCount } = net;
  const out = new Float64Array((count + faceCount + edgeCount) * size);
  for (let f = 0; f < faceCount; f++) {
    const [s, end] = [int(starts, f), int(starts, f + 1)];
    for (let k = 0; k < size; k++) {
      let sum = 0;
      for (let l = s; l < end; l++) sum += num(values, int(points, l) * size + k) / (end - s);
      out[(count + f) * size + k] = sum;
    }
  }
  if (r.linear) out.set(values);
  else {
    const { starts: edgeStarts, all: edgesAt } = net.pointEdges;
    const { starts: cornerStarts, all: cornersAt } = net.pointCorners;
    const faces = facesOf(net);
    const smooth = (v: number, k: number): number => {
      const [e0, e1, c0, c1] = [int(edgeStarts, v), int(edgeStarts, v + 1), int(cornerStarts, v), int(cornerStarts, v + 1)];
      const n = e1 - e0;
      let [onFaces, onEdges] = [0, 0];
      for (let i = c0; i < c1; i++) onFaces += num(out, (count + int(faces, int(cornersAt, i))) * size + k) / (c1 - c0);
      for (let i = e0; i < e1; i++) {
        const e = int(edgesAt, i);
        onEdges += (0 + num(values, int(ends, e * 2) * size + k) / 2 + num(values, int(ends, e * 2 + 1) * size + k) / 2) / n;
      }
      return 0 + (1 / n) * onFaces + (2 / n) * onEdges + ((n - 3) / n) * num(values, v * size + k);
    };
    const by = (v: number, hold: Hold): number[] => {
      const rule = ruleOf(hold);
      const p = valueAt(g, v);
      if (rule === 'corner') return p;
      if (rule === 'crease') return comb([[1 / 8, valueAt(g, hold.ends[0]?.to ?? v)], [6 / 8, p], [1 / 8, valueAt(g, hold.ends[1]?.to ?? v)]]);
      return p.map((_, k) => smooth(v, k));
    };
    for (let v = 0; v < count; v++) {
      if (int(edgeStarts, v) === int(edgeStarts, v + 1)) {
        for (let k = v * size; k < (v + 1) * size; k++) out[k] = num(values, k);
        continue;
      }
      const now = holdOf(net, v, r, c);
      if (!now) {
        for (let k = 0; k < size; k++) out[v * size + k] = smooth(v, k);
        continue;
      }
      const next: Hold = { ends: now.ends.map((e) => ({ ...e, sharp: blunted(e.sharp) })).filter((e) => e.sharp > 0), own: blunted(now.own) };
      if (ruleOf(now) === ruleOf(next)) {
        out.set(by(v, now), v * size);
        continue;
      }
      // Between the two rules by the mean of what ends here
      const ending = [...now.ends.map((e) => e.sharp), now.own].filter((s) => s > 0 && !blunted(s));
      const w = ending.reduce((sum, s) => sum + s, 0) / ending.length;
      out.set(comb([[w, by(v, now)], [1 - w, by(v, next)]]), v * size);
    }
  }
  for (let e = 0; e < edgeCount; e++) {
    const s = int(uses, e) !== 2 || r.linear ? 1 : c ? Math.min(1, num(c.edges, e)) : 0;
    const [a, b] = [int(ends, e * 2) * size, int(ends, e * 2 + 1) * size];
    const [f, h] = [(count + int(beside, e * 2)) * size, (count + int(beside, e * 2 + 1)) * size];
    for (let k = 0; k < size; k++) {
      const [p, q] = [num(values, a + k), num(values, b + k)];
      const mid = 0 + p / 2 + q / 2;
      const round = s < 1 ? 0 + p / 4 + q / 4 + num(out, f + k) / 4 + num(out, h + k) / 4 : mid;
      out[(count + faceCount + e) * size + k] = s > 0 && s < 1 ? 0 + s * mid + (1 - s) * round : round;
    }
  }
  const { net: finer, halves } = net.split();
  return { net: finer, size, values: out, halves };
}

/** The face of each corner */
function facesOf({ starts, points, faceCount }: Net): Int32Array {
  const faces = new Int32Array(points.length);
  for (let f = 0; f < faceCount; f++) faces.fill(f, int(starts, f), int(starts, f + 1));
  return faces;
}

/** The creases of a refined grid */
export function refined(c: Creases, { net, halves }: { net: Net; halves: Int32Array }): Creases {
  const [edges, points] = [new Float64Array(net.edgeCount), new Float64Array(net.count)];
  for (let i = 0; i < halves.length; i++) edges[int(halves, i)] = blunted(num(c.edges, i >> 1));
  for (let v = 0; v < c.points.length; v++) points[v] = blunted(num(c.points, v));
  return { edges, points };
}

/** What counts of the creases past the quality: those that are wholly sharp, and the rest where it meets them (limit) */
export function settled({ edges, points }: Creases, { ends }: Net): Creases {
  const whole = new Int32Array(points.length);
  const part = points.map((s) => (s > 0 ? 1 : 0));
  edges.forEach((s, e) => {
    if (s > 0) for (const v of [int(ends, e * 2), int(ends, e * 2 + 1)]) {
      if (s >= SHARPEST) whole[v] = int(whole, v) + 1;
      else part[v] = 1;
    }
  });
  const kept = (s: number): number => (s >= SHARPEST ? s : 0);
  return { edges: edges.map(kept), points: points.map((s, v) => (part[v] && whole[v] === 1 ? Infinity : kept(s))) };
}

/** The points moved onto the limit surface of a mesh of quads. levels: how many more the creases that are not wholly sharp count for */
export function limit(g: Grid, r: Rules, c: Creases | undefined, levels: number): Float64Array {
  const out = new Float64Array(g.values.length);
  for (let v = 0; v < g.net.count; v++) limitAt(g, v, r, c, levels, out, v * g.size);
  return out;
}

/** Puts the limit of one point at a place of `out` */
function limitAt(g: Grid, v: number, r: Rules, c: Creases | undefined, levels: number, out: Float64Array, place: number): void {
  const { net, size, values } = g;
  const { ends, points } = net;
  const [edges, corners] = [net.pointEdges, net.pointCorners];
  const [e0, e1, c0, c1] = [int(edges.starts, v), int(edges.starts, v + 1), int(corners.starts, v), int(corners.starts, v + 1)];
  if (e0 === e1) {
    for (let k = 0; k < size; k++) out[place + k] = num(values, v * size + k);
    return;
  }
  const hold = holdOf(net, v, r, c);
  if (hold) {
    const sharps = [hold.own, ...hold.ends.map((e) => e.sharp)].filter((s) => s > 0);
    // Where a crease ends, or is not wholly sharp, the surface is not yet what the rules below take it for
    if (levels > 0 && (sharps.some((s) => s < SHARPEST) || (sharps.length === 1 && !hold.own))) {
      const next = closer(g, v, r, hold, c ? num(c.points, v) : 0);
      limitAt(next.grid, 0, r, next.creases, levels - 1, out, place);
      return;
    }
    // What is left of a crease holds the point where one that is wholly sharp ends, and counts for nothing elsewhere
    const whole = hold.ends.filter((e) => e.sharp >= SHARPEST);
    const rule = whole.length === 1 && sharps.length > 1 ? 'corner' : ruleOf({ ends: whole, own: hold.own >= SHARPEST ? hold.own : 0 });
    if (rule !== 'smooth') {
      const p = valueAt(g, v);
      out.set(rule === 'corner' ? p : comb([[1 / 6, valueAt(g, whole[0]?.to ?? v)], [4 / 6, p], [1 / 6, valueAt(g, whole[1]?.to ?? v)]]), place);
      return;
    }
  }
  const n = e1 - e0;
  const d = n * (n + 5);
  for (let k = 0; k < size; k++) {
    let sum = 0 + ((n * n) / d) * num(values, v * size + k);
    for (let i = e0; i < e1; i++) {
      const e = int(edges.all, i);
      const a = int(ends, e * 2);
      sum += (4 / d) * num(values, (a === v ? int(ends, e * 2 + 1) : a) * size + k);
    }
    for (let i = c0; i < c1; i++) {
      // The corner on the other side of the quad
      const l = int(corners.all, i);
      sum += (1 / d) * num(values, int(points, l ^ 2) * size + k);
    }
    out[place + k] = sum;
  }
}

/** The quads at a point one level on: they alone decide where it goes. The point is the first there */
function closer(g: Grid, v: number, r: Rules, hold: Hold, sharp: number): { grid: Grid; creases: Creases } {
  const { net, size } = g;
  const { starts, all } = net.pointCorners;
  // The points around it, by the order the faces come to them
  const around = [v];
  const own: number[] = [];
  for (let i = int(starts, v); i < int(starts, v + 1); i++) {
    for (const u of net.face(int(all, i) >> 2)) {
      let place = around.indexOf(u);
      if (place < 0) place = around.push(u) - 1;
      own.push(place);
    }
  }
  const near = quadNet(around.length, own);
  const creases: Creases = { edges: new Float64Array(near.edgeCount), points: new Float64Array(near.count) };
  for (let e = 0; e < near.edgeCount; e++) {
    if (int(near.ends, e * 2)) continue;
    const to = around[int(near.ends, e * 2 + 1)];
    creases.edges[e] = hold.ends.find((x) => x.to === to)?.sharp ?? 0;
  }
  creases.points[0] = sharp;
  const next = refine({ net: near, size, values: Float64Array.from(around.flatMap((u) => valueAt(g, u))) }, r, creases);
  const finer = refined(creases, next);
  // Of what that made, the quads at the point
  const corners: number[] = [];
  for (let l = 0; l < next.net.points.length; l++) if (int(next.net.points, l) === 0) for (let k = 0; k < 4; k++) corners.push((l & ~3) + k);
  const left = quadNet(next.net.count, corners.map((l) => int(next.net.points, l)));
  const edges = new Float64Array(left.edgeCount);
  corners.forEach((l, i) => (edges[int(left.edges, i)] = num(finer.edges, int(next.net.edges, l))));
  return { grid: { net: left, size, values: next.values }, creases: { edges, points: finer.points } };
}

const quadNet = (count: number, points: number[]): Net => Net.of(count, Int32Array.from({ length: points.length / 4 + 1 }, (_, f) => f * 4), Int32Array.from(points));
