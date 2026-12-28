// Blender's bevel of edges (the Bevel modifier and bmesh.ops.bevel), with up to 16 segments (12 at corners like a box's).
// Each vertex of a beveled edge is replaced by points where the edges' offset lines meet on its faces; each beveled edge by
// a strip of quads across the profile, a quarter circle of `segments` steps; a corner of three beveled edges or more by a
// patch, and the end of a single one by a flat face. Edges without a face on both sides stay as they are. The offset is the
// distance from the edge to the strip's border on each face (offset_type OFFSET). The shape, normals and UVs are Blender's
// for faces with up-to-date normals, but for the UVs of a corner or an end whose faces lie apart in the UV map in part, and
// of an odd corner's inner points where several of its faces lie in one plane, which are a little off
import { boxLike, closestOnLine, legAt, profileLine, roundCorner, type CornerShape, type RoundCorner } from './bevel-corner';
import { hardenNormals } from './bevel-harden';
import { areaOn, bevelUvs, facesInOrder, mapJoined, type UvSource } from './bevel-uv';
import { bevelVertices } from './bevel-vertex';
import { influence } from './influence';
import { add, angle, at, cross, dot, f32, length, normalize, scale, sub, UP, type Vec3 } from './math';
import { MeshData, UNMARKED, type EdgeMark } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { EdgeMap, Edges } from './rows';
import { unsupported, type Obj } from './scene';
import { Sides } from './sides';

export interface BevelResult {
  mesh: MeshData;
  /** The faces made: the corner patches and the strips */
  newFaces: number[];
  strips: number[];
}

/** The Bevel modifier: edges whose faces meet at more than the angle limit, those with both ends in a vertex group by half or more, or all */
export function bevelModifier(me: MeshData, s: Settings, ctx: EvalContext, _o: Obj, given: MeshData): MeshData {
  const limit = s.str('limit_method');
  if (limit === 'WEIGHT') throw unsupported("BevelModifier.limit_method 'WEIGHT'", 'Use VGROUP, ANGLE or NONE.');
  const share = influence(limit === 'VGROUP' ? given.groups : [], s);
  // In 32 bits, as edges at the limit itself are common: Blender leaves those out
  const most = f32(Math.cos(s.num('angle_limit') + 1e-7));
  const edges: number[] = [];
  const sides = new Sides(me);
  const kind = s.str('offset_type');
  const width = s.num(kind === 'PERCENT' ? 'width_pct' : 'width');
  const profile = s.num('profile');
  const segments = Math.max(1, Math.round(s.num('segments')));
  const clamp = s.bool('use_clamp_overlap');
  const material = Math.min(Math.round(s.num('material')), ctx.slotsOf(me).length - 1);
  if (s.str('affect') === 'VERTICES') {
    // The angle limit is for edges only
    const picked = Array.from({ length: me.vertCount }, (_, v) => v).filter((v) => share(v) >= 0.5);
    if (kind !== 'OFFSET' && kind !== 'PERCENT') throw unsupported(`BevelModifier.offset_type '${kind}' with affect 'VERTICES'`, 'Use OFFSET or PERCENT.');
    if (s.bool('harden_normals')) throw unsupported("BevelModifier.harden_normals with affect 'VERTICES'", 'Leave it off.');
    return width <= 0 ? me : bevelVertices(me, picked, width, segments, { percent: kind === 'PERCENT', profile, clamp, material, editing: false }).mesh;
  }
  for (let e = 0; e < me.edges.length / 2; e++) {
    const [v, w] = [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
    if (sides.usesOf(v, w) !== 2 || share(v) < 0.5 || share(w) < 0.5) continue;
    if (limit === 'ANGLE') {
      const [a = UP, b = UP] = sides.facesOn(sides.edges.at(v, w)).map((f) => vec32(me.faceNormal(f)));
      if (f32(dot(a, b)) >= most) continue;
    }
    edges.push(e);
  }
  if (kind === 'ABSOLUTE') throw unsupported("BevelModifier.offset_type 'ABSOLUTE'", 'Use OFFSET, WIDTH, DEPTH or PERCENT.');
  if (!edges.length || width <= 0) return me;
  const made = bevel(me, edges, width, segments, { kind, profile, slide: s.bool('loop_slide'), clamp, across: marksAcross(s.bool('mark_sharp'), s.bool('mark_seam')), material });
  return s.bool('harden_normals') ? hardenNormals(made) : made.mesh;
}

const vec32 = (v: Vec3): Vec3 => [f32(v[0]), f32(v[1]), f32(v[2])];

/** In place of the face, between the two edges of an open border */
const OPEN = -1;

interface BoundVert {
  co: Vec3;
  /** The faces it stands on, and the first of them */
  faces: number[];
  face: number;
  /** The edges that are not beveled and end at it (the other vertex of each) */
  edges: number[];
  index: number;
}

/** A bound vertex between two beveled edges, from w1 on to w2 around v; where a single one ends, w1 or w2 is −1 */
interface Place {
  v: number;
  w1: number;
  w2: number;
  /** The edges' directions */
  d1: Vec3;
  d2: Vec3;
  /** The directions of the edges between them, and the normals of the faces from w1 to w2, none for an open border's OPEN */
  between: Vec3[];
  normals: (Vec3 | undefined)[];
  /** The other vertices of the edges next to w1 and to w2 in the faces between */
  beside: [number, number];
  /** The one edge between them, if the borders meet on it */
  slides: Vec3 | undefined;
  bound: BoundVert;
}

interface BevVert {
  v: number;
  /** Its edges around it (the other vertex of each), each followed by the edge that shares the face the first leaves */
  ring: number[];
  /** The face between ring[k] and ring[k+1], or OPEN */
  faces: number[];
  /** The edges of the ring that are beveled */
  beveled: number[];
  /** The bound vertex after each of them; where one alone is beveled, one on each of the other edges */
  bounds: BoundVert[];
  /** The bound vertices that take the vertex's place in each face, in the face's order */
  onFace: Map<number, BoundVert[]>;
  /** Per beveled edge (by its other vertex): its profile's points at this vertex, from the bound vertex on its first face */
  profiles: Map<number, { pts: number[]; faceA: number }>;
  center?: number;
  /** The points of the patch, where three beveled edges or more meet with more than one segment and the strips do not meet at one point */
  round?: RoundCorner;
  /** Straight in, at a corner: the points on the leg from each bound vertex (by its index) to the corner point */
  legs: Map<number, number[]>;
}

export type Mark = 'sharp' | 'seam';
export const marksAcross = (sharp: boolean, seam: boolean): Mark[] => [...(sharp ? (['sharp'] as const) : []), ...(seam ? (['seam'] as const) : [])];
interface BevelOptions {
  kind?: string;
  profile?: number;
  slide?: boolean;
  clamp?: boolean;
  across?: Mark[];
  material?: number;
  editing?: boolean;
}
/**
 * Bevels the edges. The profile is 0.5 (a quarter circle) or 0 (straight in to the corner's center, with 2 segments
 * at most): there the three strips of a corner like a box's meet at one point and the corner needs no patch. slide: where an edge
 * that is not beveled lies between two that are, the strips' borders meet on it, and their widths give way for that.
 * clamp: a width that does not fit is taken down to the widest that does
 * material: the slot of the new faces; -1 gives each that of a face beside it
 * kind: what `asked` measures: the offset on each face, the width of the strip, how deep the strip lies under the
 * edge, or how far along the edges beside, in percent of their lengths
 * editing: whether the corners read a selected face first, as the operators on a mesh being edited do and the modifier does not
 * across: the marks that go on across the end of a strip where two or more edges with them meet
 */
export function bevel(me: MeshData, edgeList: number[], asked: number, segments: number, { kind = 'OFFSET', profile = 0.5, slide = false, clamp = false, across = [], material = -1, editing = false }: BevelOptions = {}): BevelResult {
  const n = segments;
  const squareIn = profile === 0;
  const half = Math.floor(n / 2);
  const sides = new Sides(me);
  /** The first two faces on an edge, each with the vertices it runs from and to there */
  const facesOn = (v: number, w: number): { f: number; from: number; to: number }[] => {
    const e = sides.edges.at(v, w);
    return (e < 0 ? [] : [at(sides.first, e), at(sides.second, e)]).flatMap((l) => {
      if (l < 0) return [];
      const from = at(me.loopVert, l);
      return [{ f: at(sides.faceOf, l), from, to: from === v ? w : v }];
    });
  };
  // An edge without two faces has nothing to bevel
  const bev = new Edges();
  for (const e of edgeList) {
    const [v, w] = [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
    if (sides.usesOf(v, w) > 1) bev.of(v, w);
  }
  const beveledEnds = bev.ends;
  const out = new MeshData();
  const vertOf: number[] = [];
  const touched = new Set(beveledEnds.flat());
  for (let v = 0; v < me.vertCount; v++) if (!touched.has(v)) {
    vertOf[v] = out.vertCount;
    out.keepVert(me, v);
  }
  // The beveled vertex each new vertex was made at
  const madeAt = new Map<number, BevVert>();
  // The face a new vertex takes what vertices have from, where it could be another than its corners read
  const reads = new Map<number, number>();
  const add3 = (b: BevVert, p: Vec3) => {
    madeAt.set(out.vertCount, b);
    out.addVert(...p);
    return out.vertCount - 1;
  };
  const P = (v: number) => me.vert(v);
  const dir = (v: number, w: number) => normalize(sub(P(w), P(v)));
  // The offset of an edge for each unit of the width or the depth asked, by the angle between its faces
  const perUnit = (v: number, w: number): number => {
    if (kind !== 'WIDTH' && kind !== 'DEPTH') return 1;
    const [n1 = [0, 0, 1], n2 = [0, 0, 1]] = facesOn(v, w).map((x) => me.faceNormal(x.f));
    const half = angle(n1, n2) / 2;
    if (kind === 'DEPTH' && Math.cos(2 * half) > 1 - 1e-6) throw unsupported('Bevel with offset_type DEPTH of an edge between faces in one plane', 'Leave the edge out, or use offset_type OFFSET.');
    return kind === 'WIDTH' ? 1 / (2 * Math.cos(half)) : 1 / Math.sin(half);
  };
  let width = asked;
  if (clamp && kind === 'PERCENT') {
    if (asked > 50) throw unsupported('Bevel with a width_pct over 50 and use_clamp_overlap', 'Use 50 or less.');
  } else if (clamp) {
    const factors = beveledEnds.map((ends) => perUnit(...ends));
    const [least, most] = [Math.min(...factors), Math.max(...factors)];
    const room = widest(me, bev);
    if (asked * most > room) {
      if (most - least > 1e-4 * most) throw unsupported(`Bevel clamped at offset_type ${kind} with edges of different angles`, 'Use a smaller width, or offset_type OFFSET.');
      // Blender stays a step of 32 bits under the room, so that the faces left without a width do not turn over
      width = (room * (1 - 2 ** -23)) / most;
    }
  }
  /** How far the strip of the edge from v to w reaches on the face it shares with the edge from v to `beside` */
  const offsetOf = (v: number, w: number, beside: number): number => (kind === 'PERCENT' ? (width / 100) * length(sub(P(beside), P(v))) * sine(dir(v, w), dir(v, beside)) : width * perUnit(v, w));
  if (kind === 'PERCENT') {
    const seen = new Set<number>();
    const joined = new Set(beveledEnds.flat().filter((v) => seen.size === seen.add(v).size));
    for (const ends of beveledEnds) for (const { f, from, to } of facesOn(...ends)) {
      if (!joined.has(from) && !joined.has(to)) continue;
      const vs = me.faceVerts(f);
      const i = vs.indexOf(from);
      const [a, b] = [offsetOf(from, to, at(vs, (i + vs.length - 1) % vs.length)), offsetOf(to, from, at(vs, (i + 2) % vs.length))];
      if (Math.abs(a - b) > 1e-4 * Math.max(a, b)) throw unsupported('Bevel with offset_type PERCENT where beveled edges meet and the edges beside one are not as long at both its ends', 'Use offset_type OFFSET.');
    }
  }
  // The faces of each vertex, and the vertices at its edges' other ends in edge order
  const facesOf = new Map<number, number[]>();
  for (let f = 0; f < me.faceCount; f++) for (const v of me.faceVerts(f)) {
    const list = facesOf.get(v);
    if (list) list.push(f);
    else facesOf.set(v, [f]);
  }
  const others = new Map<number, number[]>();
  me.edges.forEach((v, i) => {
    if (!touched.has(v)) return;
    const w = at(me.edges, i ^ 1);
    const list = others.get(v);
    if (list) list.push(w);
    else others.set(v, [w]);
  });
  // The faces around the vertices in the order Blender makes them again: the vertices one after the other, and around each
  // the faces by the edges that leave it, from the last face on its first edge round
  const again = new Set<number>();
  // The vertices' rings
  const bvs = new Map<number, BevVert>();
  for (const v of [...touched].sort((a, b) => a - b)) {
    const ring: number[] = [];
    const faces: number[] = [];
    // The corner of each face at v: the edge out of v and the one in
    const outOf = new Map<number, { f: number; prev: number }>();
    for (const f of facesOf.get(v) ?? []) {
      const vs = me.faceVerts(f);
      const i = vs.indexOf(v);
      outOf.set(at(vs, (i + 1) % vs.length), { f, prev: at(vs, (i + vs.length - 1) % vs.length) });
    }
    const near = others.get(v) ?? [];
    const here = near.flatMap((x) => outOf.get(x)?.f ?? []);
    const start = here.indexOf(Math.max(...facesOn(v, at(near, 0)).map((x) => x.f)));
    for (const f of [...here.slice(start), ...here.slice(0, start)]) again.add(f);
    // On an open border, the way round starts past the opening: with the edge that no face there comes in by
    const into = new Set([...outOf.values()].map((c) => c.prev));
    const opening = [...outOf.keys()].filter((x) => !into.has(x));
    const first = opening[0] ?? near.find((x) => bev.has(v, x)) ?? -1;
    let w = first;
    for (let guard = 0; guard < 64; guard++) {
      const c = outOf.get(w) ?? { f: OPEN, prev: first };
      ring.push(w);
      faces.push(c.f);
      w = c.prev;
      if (w === first) break;
    }
    if (opening.length > 1 || faces.length - opening.length < here.length || here.length < (facesOf.get(v) ?? []).length) throw unsupported('Bevel at a vertex where three faces or more share an edge, or where surfaces only touch', 'Remove the faces inside first, or join the parts with a Boolean modifier.');
    // Blender walks from v's first beveled edge to the neighbor that comes first in edge order; walking this way round, it
    // starts with the edge before, if that is beveled too
    const last = at(ring, ring.length - 1);
    if (near.indexOf(at(ring, 1)) < near.indexOf(last) && bev.has(v, last)) {
      ring.unshift(...ring.splice(-1));
      faces.unshift(...faces.splice(-1));
    }
    const beveled = ring.filter((x) => bev.has(v, x));
    bvs.set(v, { v, ring, faces, beveled, bounds: [], onFace: new Map(), profiles: new Map(), legs: new Map() });
  }
  // Bound vertices: after each beveled edge, on a face or the edge between it and the next one
  const places: Place[] = [];
  for (const b of bvs.values()) {
    const { v, ring, faces, beveled, bounds, onFace } = b;
    const size = ring.length;
    const first = ring.indexOf(at(beveled, 0));
    const from = (k: number) => (first + k) % size;
    if (beveled.length === 1) {
      const w = at(beveled, 0);
      const d = dir(v, w);
      for (let k = 1; k < size; k++) {
        const other = at(ring, from(k));
        const on = dir(v, other);
        const before = at(faces, from(k - 1));
        const face = before === OPEN ? at(faces, from(k)) : before;
        // On an edge that is not beside the beveled one, in percent of the last one's length
        const reach = kind === 'PERCENT' ? (width / 100) * length(sub(P(k === 1 ? other : at(ring, from(size - 1))), P(v))) : width * perUnit(v, w);
        const bound = { co: add(P(v), scale(on, squareIn ? reach * Math.SQRT2 : reach)), faces: [face], face, edges: [other], index: -1 };
        bounds.push(bound);
        onFace.set(before, k === 1 ? [bound] : [bound, ...bounds.slice(k - 2, k - 1)]);
        // The strip's border runs along the edge beside the beveled one, on each of its sides
        const side = { v, d1: d, d2: d, between: [on], beside: [other, other], normals: [me.faceNormal(at(faces, k === 1 ? from(0) : from(size - 1)))], slides: on, bound } satisfies Partial<Place>;
        if (k === 1) places.unshift({ ...side, w1: w, w2: -1 });
        if (k === size - 1) places.push({ ...side, w1: -1, w2: w });
      }
      onFace.set(at(faces, from(size - 1)), bounds.slice(-1));
      continue;
    }
    for (const [i, w1] of beveled.entries()) {
      const w2 = at(beveled, (i + 1) % beveled.length);
      const start = ring.indexOf(w1);
      const span = ((ring.indexOf(w2) - start + size - 1) % size) + 1;
      const gap = Array.from({ length: span }, (_, k) => at(faces, (start + k) % size));
      const edges = gap.slice(1).map((_, k) => at(ring, (start + k + 1) % size));
      const bound = { co: P(v), faces: gap, face: at(gap, 0), edges, index: -1 };
      bounds.push(bound);
      for (const f of gap) onFace.set(f, [bound]);
      const [d1, d2, between, normals] = [dir(v, w1), dir(v, w2), edges.map((w) => dir(v, w)), gap.map((f) => (f === OPEN ? undefined : me.faceNormal(f)))];
      const [on, ...more] = between;
      // An edge that leaves within 0.1 radians of a beveled one's line is too steep to slide on
      const slides = slide && on && !more.length && [d1, d2].every((d) => sine(on, d) > Math.sin(0.1)) ? on : undefined;
      places.push({ v, w1, w2, d1, d2, between, beside: [edges[0] ?? w2, edges.at(-1) ?? w1], normals, slides, bound });
    }
  }
  // Each place's offsets along w1 and w2
  const offsets = (p: Place): [number, number] => [p.w1 < 0 ? 0 : offsetOf(p.v, p.w1, p.beside[0]), p.w2 < 0 ? 0 : offsetOf(p.v, p.w2, p.beside[1])];
  const widths = slide ? slideWidths(places, offsets) : undefined;
  const uneven = new Set<number>();
  /** The offset asked for the first edge seen at each vertex */
  const firstAt = new Map<number, number>();
  for (const p of places) {
    const asIs = offsets(p);
    const [w1, w2] = widths?.get(p) ?? asIs;
    // Blender looks at the width before each edge only
    const first = firstAt.get(p.v) ?? asIs[1];
    firstAt.set(p.v, first);
    if (p.w2 >= 0 && (Math.abs(w2 - asIs[1]) > 1e-6 * asIs[1] || Math.abs(asIs[1] - first) > 1e-4 * first)) uneven.add(p.v);
    // Edges between faces in one plane count for nothing, but where the beveled ones run on straight
    const plane = p.between.every((_, k) => inPlane(p, k));
    const flat = plane && (!p.between.length || dot(p.d1, p.d2) > -STRAIGHT_ON);
    // In percent without loop_slide, Blender leaves the point across edges that stay on the vertex itself
    const kept = kind === 'PERCENT' && !p.slides && !plane;
    p.bound.co = kept ? P(p.v) : p.slides ? add(P(p.v), p.w1 < 0 || p.w2 < 0 ? slideOff(p.d1, p.slides, scale(p.normals[0] ?? UP, p.w1 < 0 ? -1 : 1), p.w1 < 0 ? w2 : w1, length(sub(P(p.beside[0]), P(p.v)))) : scale(p.slides, w1 / sine(p.slides, p.d1))) : !flat ? offsetAcross(P(p.v), p, w1, w2) : offsetMeet(P(p.v), p.d1, p.d2, p.normals[0] ?? [0, 0, 0], w1, w2);
  }
  for (const b of n > 1 ? bvs.values() : []) {
    const { v, beveled, bounds } = b;
    if (beveled.length < 3) continue;
    const across = bounds.map((_, k) => at(beveled, (k + 1) % beveled.length));
    const angles = across.map((e) => {
      const [n1 = [0, 0, 0], n2 = [0, 0, 0]] = facesOn(v, e).map((x) => me.faceNormal(x.f));
      return 180 - angle(n1, n2) * (180 / Math.PI);
    });
    const shape: CornerShape = { v: P(v), edges: across.map((e) => dir(v, e)), angles, bounds: bounds.map((x) => x.co), across: bounds.map((x) => x.edges.length > 0), even: !uneven.has(v) };
    if (!squareIn || !boxLike(shape)) b.round = roundCorner(shape, n, profile);
  }
  const turn = new Map([...again].map((f, i) => [f, i]));
  for (const b of bvs.values()) for (const x of b.bounds) {
    x.index = add3(b, x.co);
    reads.set(x.index, x.faces.reduce((f, g) => ((turn.get(g) ?? 0) > (turn.get(f) ?? 0) ? g : f)));
  }
  // Profiles: for each beveled edge at each vertex, from its bound vertex on face A to the one on face B
  for (const b of bvs.values()) {
    for (const [k, w] of b.beveled.entries()) {
      const fs = facesOn(b.v, w);
      const fa = fs.find((x) => x.from === w)?.f ?? -1;
      const fb = fs.find((x) => x.from === b.v)?.f ?? -1;
      const s = b.onFace.get(fa)?.at(-1);
      const e = b.onFace.get(fb)?.[0];
      if (!s || !e) continue;
      // Two beveled edges that meet share one profile, each from its own side
      const shared = b.beveled.length === 2 ? b.profiles.get(at(b.beveled, 1 - k))?.pts : undefined;
      if (shared) {
        b.profiles.set(w, { pts: shared[0] === s.index ? shared : shared.toReversed(), faceA: fa });
        continue;
      }
      const pts = [s.index];
      if (squareIn && n > 1 && !b.round && b.beveled.length === 3) {
        // At a corner of three beveled edges the corner point is shared, and so are the legs (each runs to a bound
        // vertex two profiles share)
        const mco = scale(sub(b.bounds.reduce<Vec3>((acc, x) => add(acc, x.co), [0, 0, 0]), P(b.v)), 0.5);
        const leg = (x: BoundVert): number[] => {
          const have = b.legs.get(x.index);
          if (have) return have;
          const made = Array.from({ length: n % 2 ? half : half - 1 }, (_, i) => add3(b, add(x.co, scale(sub(mco, x.co), legAt(i + 1, n)))));
          b.legs.set(x.index, made);
          return made;
        };
        pts.push(...leg(s));
        if (n % 2 === 0) pts.push((b.center ??= add3(b, mco)));
        pts.push(...[...leg(e)].reverse());
      } else {
        const line = b.round?.border(k + b.bounds.length - 1) ?? profileLine(s.co, P(b.v), e.co, n, profile);
        // The corner's border runs from the bound vertex before the edge to the one after it
        if (b.round && s !== b.bounds[(k + b.bounds.length - 1) % b.bounds.length]) line.reverse();
        pts.push(...line.slice(1, -1).map((p) => add3(b, p)));
      }
      pts.push(e.index);
      b.profiles.set(w, { pts, faceA: fa });
    }
  }
  // The other vertex's profile of the same edge shares its middle points (the profile is one arc per end)
  const newFaces: number[] = [];
  const face = (vs: number[], src: number) => {
    out.addFace(vs, me.sharpFace[src], me.materialIndex[src]);
    return out.faceCount - 1;
  };
  // The points of the profile of the single beveled edge that ends at a vertex, from the last bound vertex to the first
  const lineAcross = (b: BevVert): number[] => {
    const { pts = [] } = b.profiles.get(at(b.beveled, 0)) ?? {};
    return pts[0] === b.bounds[0]?.index ? pts.toReversed() : pts;
  };
  const sources: UvSource[][] = [];
  const faceWithUv = (vs: number[], src: number, from: UvSource[] = vs.map(() => ({ face: src }))) => {
    const f = face(vs, src);
    sources[f] = from;
    return f;
  };
  // The UVs part along one line of each strip: its middle one, or with an odd count the far side of the middle quads,
  // which go with the first face in order. How many steps from the face that line is
  const order = facesInOrder(me, sides, editing);
  const seam = (from: number, to: number) => (n % 2 && order(from, to) < 0 ? half + 1 : half);
  // Where the UV map runs on across the edge, though, the far side of those quads stays with its own face
  const runsOn = (from: number, to: number, edge: number[]) => n % 2 === 1 && mapJoined(me, from, to, edge);
  // The middle one takes its material by that order only where the map parts
  // The faces come in Blender's order: those no beveled vertex is on, then what is at each such vertex, the strips, and the
  // faces that are made again
  for (let f = 0; f < me.faceCount; f++) if (!again.has(f)) faceWithUv(me.faceVerts(f).map((v) => at(vertOf, v)), f);
  // Whether the map has the vertex at one place in all its faces, which go all around it
  const joinedAt = (b: BevVert): boolean => b.faces.every((f) => f !== OPEN && mapJoined(me, at(b.faces, 0), f, [b.v]));
  // The face the middle of a corner or of an end reads: the first in order of those its points cover some area on. Where it
  // is too small on all of them, only two are compared
  const firstOf = (faces: number[], points: number[], two: [number, number]): number => {
    const wide = faces.filter((f) => areaOn(me, f, points.map((v) => out.vert(v))) >= 1e-4);
    return (wide.length ? wide : two).toSorted(order)[0] ?? 0;
  };
  for (const b of bvs.values()) {
    const count = b.beveled.length;
    const around = b.faces.filter((f) => f !== OPEN);
    // The face across the end of a single beveled edge, where four or more edges meet: a fan around the third bound vertex if
    // there are but three. Where only three meet, the face opposite the edge takes the end's points
    if (count === 1 && b.bounds.length > 2) {
      const line = lineAcross(b);
      const [, third = 0] = b.bounds.map((x) => x.index);
      const inner = b.faces.filter((f) => (b.onFace.get(f)?.length ?? 0) > 1);
      // Where the map runs on all around, the profile reads the face beside the edge that the last bound vertex is on, and the
      // others their own; the corners of a fan's profile are not evened out
      const side = facesOn(b.v, at(b.beveled, 0)).find((x) => b.onFace.get(x.f)?.[0] === b.bounds.at(-1))?.f ?? 0;
      const read = (v: number): UvSource => {
        const other = b.bounds.slice(1, -1).find((x) => x.index === v);
        return other ? { face: other.face } : { face: side, alone: b.bounds.length === 3 && n > 1 };
      };
      const cap = (vs: number[], src: number) => newFaces.push(joinedAt(b) ? faceWithUv(vs, read(at(vs, 0)).face, vs.map(read)) : faceWithUv(vs, src, vs.map(() => ({ face: src, within: true }))));
      const points = [...line, ...b.bounds.slice(1, -1).map((x) => x.index)];
      const open = around.length < b.faces.length;
      const first = open ? around.toSorted(order)[0] : !joinedAt(b) && n % 2 ? firstOf(around, points, [at(around, 0), at(around, around.length - 1)]) : undefined;
      if (b.bounds.length > 3 || n === 1) cap(points, first ?? at(inner, inner.length >> 1));
      else for (let j = 0; j < n; j++) cap([at(line, j), at(line, j + 1), third], first ?? at(b.faces, n % 2 ? 0 : b.faces.length - 1));
    }
    if (count < 3) continue;
    const sectors = b.beveled.map((_, k) => k);
    const bi = b.bounds.map((x) => x.index);
    const cf = b.bounds.map((x) => at(x.faces, x.faces.length - 1));
    const first = firstOf(around, bi, [at(cf, 0), b.bounds[1]?.face ?? 0]);
    const best = b.bounds.findIndex((x) => x.faces.includes(first));
    // The edge between two sectors beside each other
    const between = (k: number, o: number): [number, number] => [b.v, at(b.beveled, o === (k + 1) % count ? o : k)];
    // Where sector k's face reads a point: a point on a parting line is moved onto the edge of that line first, whichever
    // face reads it. The middle point of a sector parts from the first face (with an even count, from the next one)
    const from = (k: number, p: number, q: number): UvSource => {
      const next = (k + 1) % count;
      const before = (k + count - 1) % count;
      if (p > half) return across(k, next, q, n - p);
      if (q > half) return across(k, before, n - q, p);
      return across(k, k, p, q);
    };
    // The point (p, q) of the sector `home`, read by the face of sector k
    const across = (k: number, home: number, p: number, q: number): UvSource => {
      const next = (home + 1) % count;
      const before = (home + count - 1) % count;
      const middle = n % 2 ? (home === (best + 1) % count || best === next ? best : home) : next;
      const other = p === half && q === half ? middle : p === half ? next : q === half ? before : home;
      const parted = other !== home && seam(at(cf, home), at(cf, other)) === half;
      const face = at(cf, k !== home && runsOn(at(cf, k), at(cf, home), between(k, home)) ? home : k);
      const free = parted && runsOn(at(cf, home), at(cf, other), between(home, other));
      return { face, onto: parted && !free ? between(home, other) : undefined };
    };
    // The face across the middle reads the first face for all its corners, and past an edge where that one runs on in its
    // plane the next one; where the map runs on all around, each corner its own face
    const together = b.bounds.every(({ faces }) => faces.every((f) => f === OPEN || mapJoined(me, at(faces, 0), f, [b.v])));
    const whole = together && sectors.every((k) => mapJoined(me, at(cf, k), at(cf, (k + 1) % count), between(k, (k + 1) % count)));
    // The face its middle takes its material from
    const look = at(cf, whole ? 0 : best);
    const middle = (k: number): UvSource => {
      if (whole) return { face: at(cf, k) };
      const beyond = [best + 1, best + count - 1].map((o) => o % count).find((o) => (o === k || (count === 4 && k === (best + 2) % count)) && dot(me.faceNormal(at(cf, o)), me.faceNormal(at(cf, best))) > SAME && runsOn(at(cf, o), at(cf, best), between(o, best)));
      if (beyond !== undefined) return { face: at(cf, beyond) };
      return { face: first, onto: n === 1 || (k !== (best + 1) % count && best !== (k + 1) % count) || runsOn(at(cf, k), at(cf, best), between(k, best)) ? undefined : between(k, best) };
    };
    if (squareIn && n > 1 && !b.round) {
      // Straight in with an odd count: the legs' last points make a triangle across the corner, facing out
      if (n % 2 === 0) continue;
      const ks = [0, 1, 2];
      const corner = (k: number) => at(b.legs.get(at(bi, k)) ?? [], half - 1);
      const [p0, p1, p2] = ks.map((k) => out.vert(corner(k)));
      if (p0 && p1 && p2 && dot(cross(sub(p1, p0), sub(p2, p0)), sub(P(b.v), p0)) < 0) ks.reverse();
      newFaces.push(faceWithUv(ks.map(corner), look, ks.map(middle)));
      continue;
    }
    if (n === 1) {
      newFaces.push(faceWithUv(bi, look, sectors.map(middle)));
      continue;
    }
    // The points of each sector: p steps from its bound vertex towards the next one, q towards the one before
    const made = new Map<number, number>();
    const point = (k: number, p: number, q: number): number => {
      if (p > half || (p === half && n % 2 === 0 && q < half)) return point((k + 1) % count, q, n - p);
      if (p === 0 || q === 0) {
        const { pts = [] } = b.profiles.get(at(b.beveled, q === 0 ? (k + 1) % count : k)) ?? {};
        return at(pts, pts[0] === at(bi, k) ? p + q : n - p - q);
      }
      const middle = n % 2 === 0 && p === half && q === half;
      const key = middle ? -1 : (k * n + p) * n + q;
      const have = made.get(key);
      if (have !== undefined) return have;
      const index = add3(b, b.round?.inside(k, p, q) ?? P(b.v));
      made.set(key, index);
      const { faces = [] } = b.bounds[k] ?? {};
      if (faces.length > 1) reads.set(index, at(faces, faces.length - 1));
      return index;
    };
    for (const k of sectors) {
      const next = (k + 1) % count;
      for (let q = 0; q < half; q++) for (let p = 0; p < n - half; p++) {
        const own = p < seam(at(cf, k), at(cf, next));
        const corners: [number, number][] = [[p, q], [p + 1, q], [p + 1, q + 1], [p, q + 1]];
        newFaces.push(faceWithUv(corners.map(([x, y]) => point(k, x, y)), at(cf, own || (p === half && runsOn(at(cf, k), at(cf, next), between(k, next))) ? k : next), corners.map(([x, y]) => (own ? from(k, x, y) : from(next, y, n - x)))));
      }
    }
    if (n % 2) newFaces.push(faceWithUv(sectors.map((k) => point(k, half, half)), look, sectors.map(middle)));
  }
  // What the edges around a beveled vertex are marked as goes on along the ends of its strips
  const patches = newFaces.length;
  const marks = new EdgeMap<EdgeMark>();
  const marksBefore = me.edgeMarks();
  const more = (pts: number[], mark: Partial<EdgeMark>) => pts.slice(1).forEach((v, i) => {
    const before = at(pts, i);
    marks.set(before, v, { ...UNMARKED, ...marks.get(before, v), ...mark });
  });
  for (const b of me.marked ? bvs.values() : []) {
    const markOf = (w: number) => marksBefore.get(b.v, w) ?? UNMARKED;
    const line = b.profiles.get(at(b.beveled, 0))?.pts ?? [];
    const single = b.beveled.length === 1;
    const open = b.faces.includes(OPEN);
    // Beside a lone strip, what joins two edges next to each other
    const beside = single ? b.ring.flatMap((w, k): { edges: [number, number]; pts: number[] }[] => {
      const next = at(b.ring, (k + 1) % b.ring.length);
      if (at(b.faces, k) === OPEN || [w, next].some((x) => b.beveled.includes(x))) return [];
      return [{ edges: [w, next], pts: b.bounds.length === 2 ? line : [w, next].map((x) => b.bounds.find(({ edges }) => edges.includes(x))?.index ?? -1) }];
    }) : [];
    // It has the crease and the attributes of the first
    for (const { edges, pts } of beside) {
      const { crease, like } = markOf(edges[0]);
      more(pts, { crease, like });
    }
    for (const mark of ['sharp', 'seam'] as const) {
      const marked = (w: number) => markOf(w)[mark] === 1;
      // Two marked edges are joined, there or where a strip runs between them across it
      if (single) for (const { edges, pts } of beside) {
        if (edges.every(marked)) more(pts, { [mark]: 1 });
      }
      else if (b.ring.length === 4 && !open && b.beveled.length === 2 && b.bounds.every((x) => x.edges.some(marked))) more(line, { [mark]: 1 });
      if (across.includes(mark) && !single && b.ring.filter(marked).length > 1) for (const w of b.beveled) if (!marked(w)) more(b.profiles.get(w)?.pts ?? [], { [mark]: 1 });
    }
  }
  // Strips, in edge order. A marked edge leaves both borders of its strip marked
  for (let e = 0; e < me.edges.length / 2; e++) {
    const a = at(me.edges, e * 2);
    const c = at(me.edges, e * 2 + 1);
    const mark = marksBefore.get(a, c);
    if (!bev.has(a, c)) {
      const end = (v: number, w: number) => bvs.get(v)?.bounds.find((x) => x.edges.includes(w))?.index ?? at(vertOf, v);
      if (mark) marks.set(end(a, c), end(c, a), mark);
      continue;
    }
    const fs = facesOn(a, c);
    const f1 = fs.find((x) => x.from === c)?.f ?? 0;
    const f2 = fs.find((x) => x.from === a)?.f ?? 0;
    const ba = bvs.get(a);
    const bc = bvs.get(c);
    const pa = ba?.profiles.get(c);
    const pc = bc?.profiles.get(a);
    if (!pa || !pc) continue;
    // From the bound vertex on f1 to the one on f2 at each end
    const A = pa.faceA === f1 ? pa.pts : [...pa.pts].reverse();
    const C = pc.faceA === f1 ? pc.pts : [...pc.pts].reverse();
    if (mark) marks.set(at(A, 0), at(C, 0), mark).set(at(A, n), at(C, n), mark);
    const parts = seam(f1, f2);
    const from = (j: number, face: number): UvSource => {
      if (j !== parts) return { face };
      return runsOn(f1, f2, [a, c]) ? { face: parts > half ? f2 : f1 } : { face, onto: [a, c] };
    };
    for (let j = 0; j < n; j++) {
      const f = j < parts ? f1 : f2;
      newFaces.push(faceWithUv([at(A, j), at(C, j), at(C, j + 1), at(A, j + 1)], n % 2 && j === half && runsOn(f1, f2, [a, c]) ? f1 : f, [from(j, f), from(j, f), from(j + 1, f), from(j + 1, f)]));
    }
  }
  for (const f of again) {
    const vs = me.faceVerts(f).flatMap((v) => {
      const b = bvs.get(v);
      if (!b) return at(vertOf, v);
      const on = b.onFace.get(f) ?? [];
      return b.ring.length === 3 && on.length > 1 ? lineAcross(b) : on.map((x) => x.index);
    });
    faceWithUv(vs, f);
  }
  bevelUvs(me, out, sources, madeAt, vertOf, reads, true);
  for (let e = 0; e < me.edges.length / 2; e++) {
    const ends = [at(me.edges, e * 2), at(me.edges, e * 2 + 1)] as const;
    if (sides.edges.has(...ends)) continue;
    if (ends.some((v) => touched.has(v))) throw unsupported('Bevel where an edge without faces meets a beveled edge', 'Remove the loose edges first.');
    out.addEdge(at(vertOf, ends[0]), at(vertOf, ends[1]));
  }
  out.calcEdges();
  out.markEdges((a, b) => marks.get(a, b));
  if (material >= 0) for (const f of newFaces) out.materialIndex[f] = material;
  return { mesh: out, newFaces, strips: newFaces.slice(patches) };
}

/** The width at which, all else growing alike, the borders on some face first close up an edge of it */
function widest(me: MeshData, bev: Edges): number {
  let most = Infinity;
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    const n = vs.length;
    const beveled = vs.map((v, i) => bev.has(v, at(vs, (i + 1) % n)));
    if (!beveled.includes(true)) continue;
    const co = vs.map((v) => me.vert(v));
    const angles = co.map((p, i) => angle(sub(co[(i + n - 1) % n] ?? p, p), sub(co[(i + 1) % n] ?? p, p)));
    beveled.forEach((own, i) => {
      // How far, for each unit of width, the border of the edge beside this one at a corner moves along it
      const taken = (a: number, beside: boolean) => (own ? 1 / Math.tan(beside ? a / 2 : a) : beside && Math.sin(a) > STRAIGHT ? 1 / Math.sin(a) : 0);
      const j = (i + 1) % n;
      const both = taken(at(angles, i), beveled[(i + n - 1) % n] ?? false) + taken(at(angles, j), beveled[j] ?? false);
      if (both > 0) most = Math.min(most, length(sub(co[j] ?? [0, 0, 0], co[i] ?? [0, 0, 0])) / both);
    });
  }
  return most;
}

const sine = (a: Vec3, b: Vec3) => length(cross(a, b));

/**
 * The widths at each place, along w1 and along w2, when borders meet on the edges between: a point on such an edge has
 * one place for two widths, so the widths around each ring of strips are those that stay nearest the width asked for,
 * with a strip's two ends held 25 times as near each other
 */
function slideWidths(places: Place[], offsets: (p: Place) => [number, number]): Map<Place, [number, number]> {
  // Each strip's side runs from the place after its edge at one end to the place before it at the other. A row of strips
  // that ends has its first place, which has no edge before it, first in the list
  const byEdge = new Map(places.map((p) => [`${p.v} ${p.w2}`, p]));
  const next = (p: Place) => byEdge.get(`${p.w1} ${p.v}`);
  const out = new Map<Place, [number, number]>();
  for (const first of places) {
    const ring: Place[] = [];
    for (let p: Place | undefined = first; p && !out.has(p); p = next(p)) {
      ring.push(p);
      out.set(p, offsets(p));
    }
    const slides = (p: Place): Vec3 | undefined => (p.slides && dot(p.d1, p.slides) > -STRAIGHT_ON ? p.slides : undefined);
    if (!ring.some(slides)) continue;
    // One unknown at a place on an edge (its distance along it), two at others (the widths themselves), in the order
    // around the ring; the terms join each to the next
    const unknowns = ring.flatMap((p) => {
      const on = slides(p);
      return on ? [{ p, before: p.w2 < 0 ? 0 : sine(on, p.d2), after: p.w1 < 0 ? 0 : sine(on, p.d1) }] : [{ p, before: 1, after: 0 }, { p, before: 0, after: 1 }];
    });
    const diagonal = unknowns.map((u) => 26 * (u.before ** 2 + u.after ** 2));
    const joined = unknowns.map((u, i) => -25 * u.after * (unknowns[(i + 1) % unknowns.length]?.before ?? 0));
    const x = solveRing(diagonal, joined, unknowns.map((u) => {
      const [w1, w2] = offsets(u.p);
      return w1 * u.after + w2 * u.before;
    }));
    unknowns.forEach((u, i) => {
      const had = out.get(u.p) ?? offsets(u.p);
      out.set(u.p, [u.after ? at(x, i) * u.after : had[0], u.before ? at(x, i) * u.before : had[1]]);
    });
  }
  return out;
}

/** Solves the equations diagonal[i]·x[i] + joined[i−1]·x[i−1] + joined[i]·x[i+1] = right[i] around a ring */
function solveRing(diagonal: number[], joined: number[], right: number[]): number[] {
  // The last unknown is set aside: each other one is a + b·x[last]
  const last = diagonal.length - 1;
  const closing = at(joined, last);
  const a: number[] = [], b: number[] = [], c: number[] = [];
  for (let i = 0; i < last; i++) {
    const back = i ? at(joined, i - 1) : 0;
    const d = at(diagonal, i) - back * (i ? at(c, i - 1) : 0);
    a.push((at(right, i) - back * (i ? at(a, i - 1) : 0)) / d);
    b.push(((i ? 0 : -closing) - (i === last - 1 ? at(joined, i) : 0) - back * (i ? at(b, i - 1) : 0)) / d);
    c.push(i === last - 1 ? 0 : at(joined, i) / d);
  }
  for (let i = last - 2; i >= 0; i--) {
    a[i] = at(a, i) - at(c, i) * at(a, i + 1);
    b[i] = at(b, i) - at(c, i) * at(b, i + 1);
  }
  const back = at(joined, last - 1);
  const end = (at(right, last) - closing * at(a, 0) - back * at(a, last - 1)) / (at(diagonal, last) + closing * at(b, 0) + back * at(b, last - 1));
  return [...a.map((x, i) => x + at(b, i) * end), end];
}

/** Where the offset lines of two edges from v meet in their face, which lies to the left of d1 seen against normal */
function offsetMeet(v: Vec3, d1: Vec3, d2: Vec3, normal: Vec3, w1: number, w2: number): Vec3 {
  // The edges' own plane, as a face may be bent; the face's where they run nearly straight on
  if (dot(d1, d2) < -NEARLY_ON) {
    const [p1, p2] = [add(v, scale(normalize(cross(normal, d1)), w1)), add(v, scale(normalize(cross(d2, normal)), w2))];
    return midway(p1, d1, p2, d2);
  }
  const c = cross(d1, d2);
  const n = normalize(dot(c, normal) < 0 ? scale(c, -1) : c);
  const s = dot(c, n);
  return add(v, add(scale(d1, w2 / s), scale(d2, w1 / s)));
}

/**
 * How far from its end the border of a single beveled edge along d stops, on the next edge of a face to its left seen
 * from the normal: nowhere, where the face turns by more than a half there, no further than the next edge's end (room), and beside the end where the edges run on
 * straight
 */
function slideOff(d: Vec3, on: Vec3, normal: Vec3, width: number, room: number): Vec3 {
  if (dot(d, on) < -STRAIGHT_ON) return scale(normalize(cross(normal, sub(d, on))), width);
  const side = normalize(cross(normal, d));
  const away = sub(on, scale(d, dot(d, on)));
  const inward = dot(side, away);
  const far = inward > 0 && -dot(d, on) < NEARLY_ON ? width / length(away) : (width * inward) / dot(away, away);
  return scale(on, Math.min(room, Math.max(0, far)));
}

/** Halfway between two lines, along d1 and d2, where they are nearest */
const midway = (p1: Vec3, d1: Vec3, p2: Vec3, d2: Vec3): Vec3 => scale(add(closestOnLine(p1, d1, p2, add(p2, d2)), closestOnLine(p2, d2, p1, add(p1, d1))), 0.5);

/**
 * Where the offset lines of two edges from v meet across the edges between them, which stay: halfway between the lines
 * where they are nearest, brought onto the face between them it falls in, up to 2 degrees past the end of one, if there
 * is one and no two of the faces lie in one plane. Edges that run on straight have one line, on the mean of their faces
 */
function offsetAcross(v: Vec3, place: Place, w1: number, w2: number): Vec3 {
  const { d1, d2, between, normals } = place;
  const [n1, n2, e1, e2] = [normals[0], normals.at(-1), between[0], between.at(-1)];
  if (!n1 || !n2 || !e1 || !e2) return v;
  if (dot(d1, d2) < -STRAIGHT_ON) return add(v, scale(normalize(cross(dot(n1, n2) > SAME ? n1 : add(n1, n2), sub(d1, d2))), (w1 + w2) / length(sub(d1, d2))));
  const p1 = add(v, scale(normalize(cross(sine(d1, e1) > STRAIGHT ? cross(d1, e1) : n1, d1)), w1));
  const p2 = add(v, scale(normalize(cross(d2, sine(d2, e2) > STRAIGHT ? cross(e2, d2) : n2)), w2));
  const m = sub(midway(p1, d1, p2, d2), v);
  if (!between.some((_, k) => inPlane(place, k))) for (const [k, n] of normals.entries()) {
    if (!n) continue;
    const on = sub(m, scale(n, dot(m, n)));
    const [before = d1, after = d2] = [between[k - 1], between[k]];
    if ((!k || dot(on, cross(n, before)) >= 0) && angle(on, before) <= angle(before, after) + Math.PI / 90) return add(v, on);
  }
  return add(v, m);
}
/** Whether the faces on both sides of the edge between[k] lie in one plane */
function inPlane({ normals }: Place, k: number): boolean {
  const [a, b] = [normals[k], normals[k + 1]];
  return a !== undefined && b !== undefined && dot(a, b) > SAME;
}
/** The cosine from which Blender takes two directions for one */
const SAME = 0.9999;
/** The sine up to which an edge runs straight on from another */
const STRAIGHT = 5e-7;
/** The cosine from which a border stops beside the end of an edge that runs on straight */
const STRAIGHT_ON = Math.cos(Math.PI / 90);
/** The cosine from which it stops where the face's own plane has it, not the plane of the two edges */
const NEARLY_ON = Math.cos(Math.PI / 18);
