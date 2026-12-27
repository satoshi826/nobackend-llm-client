// The normals of a mesh's corners: those its shading gives, and custom ones in their place. A custom normal belongs to
// the surface: Blender keeps it by the fan of faces it is of, so when the vertices move it turns with them
import { add, angle, at, cornerWeight, cross, dot, normalize, scale, sub, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { Edges } from './rows';

/** Corners of one vertex whose faces are smooth across the edges between them, each reached over the edge that leaves the one before */
interface Fan {
  loops: number[];
  /** All around the vertex, the first beside the last */
  closed: boolean;
}

const edgeKey = (a: number, b: number): number => (a < b ? a * 0x4000000 + b : b * 0x4000000 + a);

/** Of each corner, the ones after and before it around its face */
export interface Sides {
  next: Int32Array;
  prev: Int32Array;
}
export function around(me: MeshData): Sides {
  const next = new Int32Array(me.loopCount);
  const prev = new Int32Array(me.loopCount);
  me.loopStart.forEach((s, f) => {
    const n = at(me.loopTotal, f);
    for (let i = 0; i < n; i++) {
      next[s + i] = s + ((i + 1) % n);
      prev[s + i] = s + ((i + n - 1) % n);
    }
  });
  return { next, prev };
}

/**
 * The fans of all corners. An edge parts them when it is marked sharp, borders a flat face, has other than two faces, or
 * its faces disagree on its direction
 */
export function cornerFans(me: MeshData, next: Int32Array): Fan[] {
  const { loopVert, loopCount, sharpFace, sharpEdge, edges } = me;
  const faces = me.loopFaces();
  const flat = (l: number): boolean => Boolean(sharpFace[faces[l] ?? 0]);
  // The corners each edge leaves: -1 for none, and for a second one where there is a third
  const numbers = new Edges(loopCount / 2);
  const one = new Int32Array(loopCount).fill(-1);
  const two = new Int32Array(loopCount).fill(-1);
  const more = new Uint8Array(loopCount);
  for (let l = 0; l < loopCount; l++) {
    const k = numbers.of(loopVert[l] ?? 0, loopVert[next[l] ?? 0] ?? 0);
    if ((one[k] ?? 0) < 0) one[k] = l;
    else if ((two[k] ?? 0) < 0) two[k] = l;
    else more[k] = 1;
  }
  for (let e = 0; e < sharpEdge.length; e++) {
    const k = sharpEdge[e] ? numbers.at(edges[e * 2] ?? 0, edges[e * 2 + 1] ?? 0) : -1;
    if (k >= 0) more[k] = 1;
  }
  const after = new Int32Array(loopCount).fill(-1);
  const before = new Int32Array(loopCount).fill(-1);
  for (let k = 0; k < numbers.count; k++) {
    const l = one[k] ?? 0;
    const m = two[k] ?? 0;
    if (m < 0 || more[k] || flat(l) || flat(m) || loopVert[l] === loopVert[m]) continue;
    const [x, y] = [next[m] ?? 0, next[l] ?? 0];
    after[l] = x;
    before[x] = l;
    after[m] = y;
    before[y] = m;
  }
  const fans: Fan[] = [];
  const done = new Uint8Array(loopCount);
  for (let l = 0; l < loopCount; l++) {
    if (done[l]) continue;
    let start = l;
    for (let k = before[l] ?? -1; k >= 0 && k !== l; k = before[k] ?? -1) start = k;
    const closed = (before[start] ?? -1) >= 0;
    // Around a vertex Blender ends at its first corner
    if (closed) start = (after[l] ?? -1) >= 0 ? (after[l] ?? l) : l;
    const loops: number[] = [];
    for (let k = start; k >= 0 && !done[k]; k = after[k] ?? -1) {
      loops.push(k);
      done[k] = 1;
    }
    fans.push({ loops, closed });
  }
  return fans;
}

/** The normal of each fan: its faces' normals, weighted by their angles there */
function fanNormals(me: MeshData, fans: Fan[], { next, prev }: Sides): Vec3[] {
  const normals = me.faceNormals();
  const faces = me.loopFaces();
  const { loopVert } = me;
  const ofFace = (l: number): Vec3 => normals[faces[l] ?? 0] ?? [0, 0, 1];
  const place = (l: number): Vec3 => me.vert(loopVert[l] ?? 0);
  return fans.map(({ loops }) => {
    const first = loops[0] ?? 0;
    if (loops.length < 2) return ofFace(first);
    let sum: Vec3 | undefined;
    for (const l of loops) {
      const p = place(l);
      const n = scale(ofFace(l), cornerWeight(sub(place(prev[l] ?? 0), p), sub(place(next[l] ?? 0), p)));
      sum = sum ? add(sum, n) : n;
    }
    return normalize(sum ?? ofFace(first));
  });
}

/** The corner normals the shading gives, whatever custom ones there are: a flat face's own, and on smooth faces those of the fans */
export function shadedNormals(me: MeshData): Vec3[] {
  const out: Vec3[] = Array.from({ length: me.loopCount }, (): Vec3 => [0, 0, 1]);
  const sides = around(me);
  const fans = cornerFans(me, sides.next);
  fanNormals(me, fans, sides).forEach((n, i) => {
    for (const l of fans[i]?.loops ?? []) out[l] = n;
  });
  return out;
}

/** What a custom normal is told from in a fan: its normal, a direction across it, how far its edges lean from the normal, and how far around it reaches */
interface Space {
  axis: Vec3;
  x: Vec3;
  y: Vec3;
  lean: number;
  reach: number;
}
const TURN = 2 * Math.PI;
const heading = (v: Vec3, { x, y }: Pick<Space, 'x' | 'y'>): number => (Math.atan2(dot(v, y), dot(v, x)) + TURN) % TURN;

function spaceOf(me: MeshData, { loops, closed }: Fan, axis: Vec3, { next, prev }: Sides): Space {
  const along = (l: number, to: number): Vec3 => sub(me.vert(at(me.loopVert, to)), me.vert(at(me.loopVert, l)));
  const edges = loops.map((l) => along(l, at(next, l)));
  const first = at(loops, 0);
  if (!closed) edges.unshift(along(first, at(prev, first)));
  const last = edges[edges.length - 1] ?? axis;
  const x = normalize(sub(last, scale(axis, dot(last, axis))));
  const y = cross(axis, x);
  const lean = edges.reduce((sum, e) => sum + angle(axis, e), 0) / edges.length;
  return { axis, x, y, lean, reach: closed ? TURN : heading(edges[0] ?? axis, { x, y }) };
}
/** An angle that was so much of a part of a turn, or of the rest of the turn, as much of the part now */
const stretched = (a: number, was: number, now: number): number => (a <= was ? (a / was) * now : TURN - ((TURN - a) / (TURN - was)) * (TURN - now));

/** The mesh's custom normals, turned with the surface when its vertices have moved since they were given */
export function customNormals(me: MeshData): Vec3[] {
  const own = Array.from({ length: me.loopCount }, (_, l): Vec3 => [at(me.customNormals, l * 3), at(me.customNormals, l * 3 + 1), at(me.customNormals, l * 3 + 2)]);
  if (me.co.every((x, i) => x === me.customCo[i])) return own;
  const sides = around(me);
  const fans = cornerFans(me, sides.next);
  const was = Object.assign(me.copy(), { co: me.customCo });
  const before = fanNormals(was, fans, sides);
  const now = fanNormals(me, fans, sides);
  fans.forEach((fan, i) => {
    const [from, to] = [[was, before] as const, [me, now] as const].map(([m, normals]) => spaceOf(m, fan, normals[i] ?? [0, 0, 1], sides));
    if (!from || !to) return;
    for (const l of fan.loops) {
      const n = own[l] ?? from.axis;
      const lean = stretched(angle(from.axis, n), from.lean, to.lean);
      const way = stretched(heading(n, from), from.reach, to.reach);
      const across = add(scale(to.x, Math.cos(way)), scale(to.y, Math.sin(way)));
      own[l] = normalize(add(scale(to.axis, Math.cos(lean)), scale(across, Math.sin(lean))));
    }
  });
  return own;
}

/** The fans of a mesh's corners, each with the space its custom normals are told in */
function spaces(me: MeshData): { fan: Fan; space: Space }[] {
  const sides = around(me);
  const fans = cornerFans(me, sides.next);
  const normals = fanNormals(me, fans, sides);
  return fans.map((fan, i) => ({ fan, space: spaceOf(me, fan, normals[i] ?? [0, 0, 1], sides) }));
}
/** As a .blend file keeps custom normals: two numbers per corner, how far each leans from its fan's normal and which way, as shares of the fan's own lean and reach, or, below 0, of the rest of the turn */
const SHARE = 32767;
export function toShares(me: MeshData, normals: Vec3[]): Int16Array {
  const out = new Int16Array(me.loopCount * 2);
  const share = (a: number, of: number) => Math.round((a <= of ? a / of : (a - TURN) / (TURN - of)) * SHARE);
  for (const { fan, space } of spaces(me)) {
    for (const l of fan.loops) {
      const lean = share(angle(space.axis, normals[l] ?? space.axis), space.lean);
      if (lean) out.set([lean, share(heading(normals[l] ?? space.axis, space), space.reach)], l * 2);
    }
  }
  return out;
}
export function fromShares(me: MeshData, shares: ArrayLike<number>): Vec3[] {
  const out = Array.from({ length: me.loopCount }, (): Vec3 => [0, 0, 1]);
  const turned = (i: number, of: number) => (at(shares, i) / SHARE) * (at(shares, i) > 0 ? of : TURN - of);
  for (const { fan, space } of spaces(me)) {
    for (const l of fan.loops) {
      const [lean, way] = [turned(l * 2, space.lean), turned(l * 2 + 1, space.reach)];
      const across = add(scale(space.x, Math.cos(way)), scale(space.y, Math.sin(way)));
      out[l] = normalize(add(scale(space.axis, Math.cos(lean)), scale(across, Math.sin(lean))));
    }
  }
  return out;
}

/** How alike two normals of a fan are to be one: 0.8 degrees */
const SAME = 0.9999;

/**
 * Gives the corners normals of their own, those of the shading where one is zero. A fan has one normal, so an edge
 * between corners that are to differ is marked sharp, and what is left in a fan is evened out
 */
export function giveNormals(me: MeshData, given: Vec3[]): void {
  const shaded = shadedNormals(me);
  const normals = given.map((n, l) => (n.some(Boolean) ? normalize(n) : (shaded[l] ?? n)));
  const of = (l: number): Vec3 => normals[l] ?? [0, 0, 1];
  const { next } = around(me);
  const marked = new Set<number>();
  const mark = (l: number) => marked.add(edgeKey(at(me.loopVert, l), at(me.loopVert, at(next, l))));
  for (const { loops, closed } of cornerFans(me, next)) {
    const [first = 0] = loops;
    let as = first;
    loops.forEach((l, i) => {
      if (dot(of(l), of(as)) > SAME) return;
      mark(at(loops, i - 1));
      as = l;
    });
    // The last is beside the first around a vertex; of an open fan Blender marks the edge after its first then
    if (as !== first && dot(of(as), of(first)) <= SAME) mark(closed ? at(loops, loops.length - 1) : first);
  }
  for (let e = 0; e < me.sharpEdge.length; e++) if (marked.has(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)))) me.sharpEdge[e] = 1;
  for (const { loops } of cornerFans(me, next)) {
    const n = normalize(loops.map(of).reduce(add));
    for (const l of loops) normals[l] = n;
  }
  me.setNormals(normals);
}
