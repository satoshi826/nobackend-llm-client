// Blender's bevel of edges (the Bevel modifier and bmesh.ops.bevel), for the vertices it is reproduced at: where
// three edges are beveled (up to 12 segments at corners like a box's, 8 at others), and where two are (any segments),
// with at most one other edge between one and the next. Each beveled vertex is replaced by points where the edges'
// offset lines meet on its faces; each beveled edge by a strip of quads across the profile, a quarter circle of
// `segments` steps; a corner of three by a patch. The offset is the distance from the edge to the strip's border on
// each face (offset_type OFFSET). The shape, normals and UVs are Blender's for faces with up-to-date normals, but for
// the UVs of the triangle in the middle of a corner, with an odd count and a width under 0.0141, which Blender reads
// from another face by a rule not found
import { arc, closestOnLine, roundCorner, type RoundCorner } from './bevel-corner';
import { bevelUvs, facesInOrder, uvJoined, type UvSource } from './bevel-uv';
import { add, angle, at, cross, dot, f32, length, normalize, scale, sub, type Vec3 } from './math';
import { edgeEnds, edgeKey, MeshData } from './mesh';
import type { Settings } from './modifiers';
import { unsupported } from './scene';

export interface BevelResult {
  mesh: MeshData;
  /** The faces made: the strips and the corner patches */
  newFaces: number[];
}

interface Corner {
  f: number;
  /** The corner's index in the face */
  i: number;
}

/** The Bevel modifier: edges whose faces meet at more than the angle limit (or all of them) */
export function bevelModifier(me: MeshData, s: Settings): MeshData {
  const limit = s.str('limit_method');
  if (limit === 'WEIGHT' || limit === 'VGROUP') throw unsupported(`BevelModifier.limit_method '${limit}'`, 'Use NONE or ANGLE.');
  // In 32 bits, as edges at the limit itself are common: Blender leaves those out
  const most = f32(Math.cos(s.num('angle_limit') + 1e-7));
  const edges: number[] = [];
  const faces = edgeFaces(me);
  for (let e = 0; e < me.edges.length / 2; e++) {
    const fs = faces.get(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)));
    if (!fs || fs.length !== 2) continue;
    if (limit === 'ANGLE') {
      const [a, b] = fs;
      if (f32(dot(vec32(me.faceNormal(a?.f ?? 0)), vec32(me.faceNormal(b?.f ?? 0)))) >= most) continue;
    }
    edges.push(e);
  }
  if (!edges.length || s.num('width') <= 0) return me;
  return bevel(me, edges, s.num('width'), Math.max(1, Math.round(s.num('segments'))), { slide: s.bool('loop_slide'), clamp: s.bool('use_clamp_overlap') }).mesh;
}

const vec32 = (v: Vec3): Vec3 => [f32(v[0]), f32(v[1]), f32(v[2])];

/** Each edge's faces, with the corner that starts the edge in each (the face runs from → to there) */
function edgeFaces(me: MeshData): Map<number, (Corner & { from: number; to: number })[]> {
  const out = new Map<number, (Corner & { from: number; to: number })[]>();
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    vs.forEach((a, i) => {
      const b = at(vs, (i + 1) % vs.length);
      const list = out.get(edgeKey(a, b)) ?? [];
      list.push({ f, i, from: a, to: b });
      out.set(edgeKey(a, b), list);
    });
  }
  return out;
}

interface BoundVert {
  co: Vec3;
  /** The face it lies on; the first of the two when it lies at an edge that is not beveled */
  face: number;
  /** The unbeveled edge it slides along (the other vertex), or −1 */
  along: number;
  index: number;
}

/** A bound vertex between two beveled edges, from w1 on to w2 around v */
interface Place {
  v: number;
  w1: number;
  w2: number;
  /** The edges' directions and the normals of the faces on their sides */
  d1: Vec3;
  d2: Vec3;
  n1: Vec3;
  n2: Vec3;
  /** The direction of the edge between them, if there is one */
  between: Vec3 | undefined;
  /** Whether the borders meet on that edge */
  slides: boolean;
  bound: BoundVert;
}

interface BevVert {
  v: number;
  /** Its edges around it (the other vertex of each), each followed by the edge that shares the face the first leaves */
  ring: number[];
  /** The face between ring[k] and ring[k+1] */
  faces: number[];
  /** The edges of the ring that are beveled */
  beveled: number[];
  /** The bound vertex after each of them */
  bounds: BoundVert[];
  /** Per beveled edge (by its other vertex): its profile's points at this vertex, from the bound vertex on its first face */
  profiles: Map<number, { pts: number[]; faceA: number }>;
  center?: number;
  /** The rounded shape, where three beveled edges meet and there is more than one segment */
  round?: RoundCorner;
  /** Straight in, at a corner: the points on the leg from each bound vertex (by its index) to the corner point */
  legs: Map<number, number[]>;
}

/**
 * Bevels the edges. The profile is 0.5 (a quarter circle) or 0 (straight in to the corner's center, with 2 segments
 * at most): there the three strips of a corner meet at one point and the corner needs no patch. slide: where an edge
 * that is not beveled lies between two that are, the strips' borders meet on it, and their widths give way for that.
 * clamp: a width that does not fit is taken down to the widest that does
 */
export function bevel(me: MeshData, edgeList: number[], asked: number, segments: number, { profile = 0.5, slide = false, clamp = false } = {}): BevelResult {
  const n = segments;
  if (profile !== 0.5 && profile !== 0) throw unsupported(`Bevel with profile ${profile}`, 'Use profile 0.5 (round) or 0 (straight in to the corner).');
  const squareIn = profile === 0;
  // Straight in: the profile runs along two legs to the corner opposite the edge, in equal steps; with an odd count
  // the middle step cuts across that corner. A leg point's place, as a fraction of the leg from its bound vertex
  const half = Math.floor(n / 2);
  const legAt = (j: number) => (n % 2 ? j / (half + Math.SQRT1_2) : j / half);
  const efaces = edgeFaces(me);
  const bev = new Set(edgeList.map((e) => edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1))));
  const width = clamp ? Math.min(asked, widest(me, bev)) : asked;
  const out = new MeshData();
  const vertOf: number[] = [];
  const touched = new Set([...bev].flatMap(edgeEnds));
  for (let v = 0; v < me.vertCount; v++) if (!touched.has(v)) {
    vertOf[v] = out.vertCount;
    out.co.push(at(me.co, v * 3), at(me.co, v * 3 + 1), at(me.co, v * 3 + 2));
  }
  // The beveled vertex each new vertex was made at
  const madeAt = new Map<number, BevVert>();
  const add3 = (b: BevVert, p: Vec3) => {
    madeAt.set(out.vertCount, b);
    out.co.push(f32(p[0]), f32(p[1]), f32(p[2]));
    return out.vertCount - 1;
  };
  const P = (v: number) => me.vert(v);
  const dir = (v: number, w: number) => normalize(sub(P(w), P(v)));
  // The faces and the first edge of each vertex
  const facesOf = new Map<number, number[]>();
  for (let f = 0; f < me.faceCount; f++) for (const v of me.faceVerts(f)) {
    const list = facesOf.get(v);
    if (list) list.push(f);
    else facesOf.set(v, [f]);
  }
  const firstEdgeOf = new Map<number, number>();
  me.edges.forEach((v, i) => {
    if (!firstEdgeOf.has(v)) firstEdgeOf.set(v, i >> 1);
  });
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
    // Blender starts from v's first edge (in edge order); when that edge's first face runs out of v along it, from
    // the edge before it around v
    const firstEdge = firstEdgeOf.get(v) ?? -1;
    const ea = at(me.edges, firstEdge * 2);
    const eb = at(me.edges, firstEdge * 2 + 1);
    const other = ea === v ? eb : ea;
    const l0 = (efaces.get(edgeKey(ea, eb)) ?? []).reduce<{ f: number; from: number } | undefined>((m, x) => (!m || x.f < m.f ? x : m), undefined);
    const first = l0 && l0.from === v ? (outOf.get(other)?.prev ?? other) : other;
    let w = first;
    for (let guard = 0; guard < 64; guard++) {
      const c = outOf.get(w);
      if (!c) throw unsupported('Bevel at a vertex on an open border', 'Bevel edges of closed meshes.');
      ring.push(w);
      faces.push(c.f);
      w = c.prev;
      if (w === first) break;
    }
    const beveled = ring.filter((x) => bev.has(edgeKey(v, x)));
    const { length: count } = beveled;
    const gapped = ring.some((x, k) => !beveled.includes(x) && !beveled.includes(at(ring, (k + 1) % ring.length)));
    if (gapped || count < 2 || count > 3) throw unsupported(`Bevel where ${ring.length} edges meet and ${count} of them are beveled`, 'Bevel two or three edges at a vertex, with at most one other edge between one and the next.');
    // Blender builds a different corner where two beveled edges run almost straight on (a "pipe"); not made here
    const pipe = count === 3 && beveled.some((a, i) => dot(dir(v, a), dir(v, at(beveled, (i + 1) % 3))) < Math.cos(Math.PI - 0.1));
    if (pipe && n > 1) throw unsupported(`Bevel with ${n} segments where two beveled edges run almost straight on (as along a finely rounded outline)`, 'Use 1 segment, or fewer points on the outline so that its edges turn by more than 6 degrees.');
    bvs.set(v, { v, ring, faces, beveled, bounds: [], profiles: new Map(), legs: new Map() });
  }
  // Bound vertices: after each beveled edge, on the face to the next one or at the edge between them
  const places = [...bvs.values()].flatMap(({ v, ring, faces, beveled, bounds }) => beveled.map((w1, i): Place => {
    const k = ring.indexOf(w1);
    const between = at(ring, (k + 1) % ring.length);
    const w2 = at(beveled, (i + 1) % beveled.length);
    const f1 = at(faces, k);
    const f2 = at(faces, (k + 1) % ring.length);
    const along = between === w2 ? -1 : between;
    const bound = { co: P(v), face: f1, along, index: -1 };
    bounds.push(bound);
    const [d1, d2, on] = [dir(v, w1), dir(v, w2), along < 0 ? undefined : dir(v, along)];
    // An edge that leaves within 0.1 radians of a beveled one's line is too steep to slide on
    const slides = slide && on !== undefined && [d1, d2].every((d) => sine(on, d) > Math.sin(0.1));
    return { v, w1, w2, d1, d2, n1: me.faceNormal(f1), n2: me.faceNormal(on ? f2 : f1), between: on, slides, bound };
  }));
  const widths = slide ? slideWidths(places, width) : undefined;
  const uneven = new Set<number>();
  for (const p of places) {
    const [w1, w2] = widths?.get(p) ?? [width, width];
    if (Math.max(Math.abs(w1 - width), Math.abs(w2 - width)) > 1e-6 * width) uneven.add(p.v);
    p.bound.co = !p.between ? offsetMeet(P(p.v), p.d1, p.d2, p.n1, w1, w2) : p.slides ? add(P(p.v), scale(p.between, w1 / sine(p.between, p.d1))) : offsetAcross(P(p.v), p, p.between, w1, w2);
  }
  for (const b of n > 1 && !squareIn ? bvs.values() : []) {
    const { v, beveled, bounds: [b0, b1, b2] } = b;
    const [e0 = -1, e1 = -1, e2 = -1] = beveled;
    if (!b0 || !b1 || !b2) continue;
    const angles = beveled.map((e) => {
      const [n1 = [0, 0, 0], n2 = [0, 0, 0]] = (efaces.get(edgeKey(v, e)) ?? []).map((x) => me.faceNormal(x.f));
      return 180 - angle(n1, n2) * (180 / Math.PI);
    });
    b.round = roundCorner(P(v), [dir(v, e1), dir(v, e2), dir(v, e0)], angles, [b0.co, b1.co, b2.co], n, !uneven.has(v));
  }
  for (const b of bvs.values()) for (const x of b.bounds) x.index = add3(b, x.co);
  // The bound vertex of a vertex on a face (or the one on an unbeveled edge of that face)
  const boundOn = (b: BevVert, f: number): BoundVert | undefined => b.bounds.find((x) => x.face === f) ?? b.bounds.find((x) => x.along >= 0 && me.faceVerts(f).includes(x.along) && me.faceVerts(f).includes(b.v));
  // Profiles: for each beveled edge at each vertex, from its bound vertex on face A to the one on face B
  for (const b of bvs.values()) {
    for (const [k, w] of b.beveled.entries()) {
      const fs = efaces.get(edgeKey(b.v, w)) ?? [];
      const fa = fs.find((x) => x.from === w)?.f ?? -1;
      const fb = fs.find((x) => x.from === b.v)?.f ?? -1;
      const s = boundOn(b, fa);
      const e = boundOn(b, fb);
      if (!s || !e) continue;
      // Two beveled edges that meet share one profile, each from its own side
      const shared = b.beveled.length === 2 ? b.profiles.get(at(b.beveled, 1 - k))?.pts : undefined;
      if (shared) {
        b.profiles.set(w, { pts: shared[0] === s.index ? shared : shared.toReversed(), faceA: fa });
        continue;
      }
      const pts = [s.index];
      if (squareIn && n > 1) {
        // At a corner of three beveled edges the corner point is shared, and so are the legs (each runs to a bound
        // vertex two profiles share)
        const corner = b.beveled.length === 3;
        const mco = corner ? scale(sub(b.bounds.reduce<Vec3>((acc, x) => add(acc, x.co), [0, 0, 0]), P(b.v)), 0.5) : sub(add(s.co, e.co), P(b.v));
        const leg = (x: BoundVert): number[] => {
          const make = () => Array.from({ length: n % 2 ? half : half - 1 }, (_, i) => add3(b, add(x.co, scale(sub(mco, x.co), legAt(i + 1)))));
          if (!corner) return make();
          const have = b.legs.get(x.index);
          if (have) return have;
          const made = make();
          b.legs.set(x.index, made);
          return made;
        };
        pts.push(...leg(s));
        if (n % 2 === 0) pts.push(corner ? (b.center ??= add3(b, mco)) : add3(b, mco));
        pts.push(...[...leg(e)].reverse());
      } else {
        const line = b.round?.border(k + 2) ?? arc(s.co, P(b.v), e.co, n);
        // The corner's border runs from the bound vertex before the edge to the one after it
        if (b.round && s !== b.bounds[(k + 2) % 3]) line.reverse();
        pts.push(...line.slice(1, -1).map((p) => add3(b, p)));
      }
      pts.push(e.index);
      b.profiles.set(w, { pts, faceA: fa });
    }
  }
  // The other vertex's profile of the same edge shares its middle points (the profile is one arc per end)
  const newFaces: number[] = [];
  const face = (vs: number[], src: number) => {
    out.loopStart.push(out.loopVert.length);
    out.loopTotal.push(vs.length);
    out.loopVert.push(...vs);
    out.sharpFace.push(me.sharpFace[src] ?? false);
    out.materialIndex.push(me.materialIndex[src] ?? 0);
    return out.faceCount - 1;
  };
  const sources: UvSource[][] = [];
  const faceWithUv = (vs: number[], src: number, from: UvSource[] = vs.map(() => ({ face: src }))) => {
    const f = face(vs, src);
    sources[f] = from;
    return f;
  };
  // The UVs part along one line of each strip: its middle one, or with an odd count the far side of the middle quads,
  // which go with the first face in order. How many steps from the face that line is
  const mapped = me.uvLayers.length > 0;
  const order = mapped ? facesInOrder(me, efaces) : (a: number, b: number) => a - b;
  const seam = (from: number, to: number) => (n % 2 && order(from, to) < 0 ? half + 1 : half);
  // Where the UV map runs on across the edge, though, the far side of those quads stays with its own face
  const runsOn = (from: number, to: number, edge: number[]) => mapped && n % 2 === 1 && uvJoined(me, me.activeUv, from, to, edge);
  // Corner patches
  for (const b of bvs.values()) {
    if (b.beveled.length !== 3) continue;
    const bi = b.bounds.map((x) => x.index);
    const cf = b.bounds.map((x) => x.face);
    const best = cf.indexOf([...cf].sort(order)[0] ?? -1);
    // The edge between two thirds
    const between = (k: number, o: number): [number, number] => [b.v, at(b.beveled, o === (k + 1) % 3 ? o : k)];
    // Where third k's face reads a point: a point on a parting line is moved onto the edge of that line first, whichever
    // face reads it. The middle point of a third parts from the first face (with an even count, from the next one)
    const from = (k: number, p: number, q: number): UvSource => {
      const next = (k + 1) % 3;
      const before = (k + 2) % 3;
      if (p > half) return across(k, next, q, n - p);
      if (q > half) return across(k, before, n - q, p);
      return across(k, k, p, q);
    };
    // The point (p, q) of the third `home`, read by the face of third k
    const across = (k: number, home: number, p: number, q: number): UvSource => {
      const next = (home + 1) % 3;
      const before = (home + 2) % 3;
      const other = p === half && q === half ? (n % 2 ? best : next) : p === half ? next : q === half ? before : home;
      const parted = other !== home && seam(at(cf, home), at(cf, other)) === half;
      const face = at(cf, k !== home && runsOn(at(cf, k), at(cf, home), between(k, home)) ? home : k);
      const free = parted && runsOn(at(cf, home), at(cf, other), between(home, other));
      return { face, onto: parted && !free ? between(home, other) : undefined };
    };
    // The triangle across the middle reads the first face for all three; with one segment at their own places
    const middle = (k: number): UvSource => ({
      face: at(cf, best),
      onto: n === 1 || k === best || runsOn(at(cf, k), at(cf, best), between(k, best)) ? undefined : between(k, best),
    });
    if (squareIn && n > 1) {
      // Straight in with an odd count: the legs' last points make a triangle across the corner, facing out
      if (n % 2 === 0) continue;
      const ks = [0, 1, 2];
      const corner = (k: number) => at(b.legs.get(at(bi, k)) ?? [], half - 1);
      const [p0, p1, p2] = ks.map((k) => out.vert(corner(k)));
      if (p0 && p1 && p2 && dot(cross(sub(p1, p0), sub(p2, p0)), sub(P(b.v), p0)) < 0) ks.reverse();
      newFaces.push(faceWithUv(ks.map(corner), at(cf, best), ks.map(middle)));
      continue;
    }
    if (n === 1) {
      newFaces.push(faceWithUv([0, 1, 2].map((i) => at(bi, i)), at(cf, best), [0, 1, 2].map(middle)));
      continue;
    }
    // The points of each third: p steps from its bound vertex towards the next one, q towards the one before
    const made = new Map<number, number>();
    const point = (k: number, p: number, q: number): number => {
      if (p > half || (p === half && n % 2 === 0 && q < half)) return point((k + 1) % 3, q, n - p);
      if (p === 0 || q === 0) {
        const { pts = [] } = b.profiles.get(at(b.beveled, q === 0 ? (k + 1) % 3 : k)) ?? {};
        return at(pts, pts[0] === at(bi, k) ? p + q : n - p - q);
      }
      const middle = n % 2 === 0 && p === half && q === half;
      const key = middle ? -1 : (k * n + p) * n + q;
      const have = made.get(key);
      if (have !== undefined) return have;
      const index = add3(b, b.round?.inside(k, p, q) ?? P(b.v));
      made.set(key, index);
      return index;
    };
    for (let k = 0; k < 3; k++) {
      const next = (k + 1) % 3;
      for (let q = 0; q < half; q++) for (let p = 0; p < n - half; p++) {
        const own = p < seam(at(cf, k), at(cf, next));
        const corners: [number, number][] = [[p, q], [p + 1, q], [p + 1, q + 1], [p, q + 1]];
        newFaces.push(faceWithUv(corners.map(([x, y]) => point(k, x, y)), at(cf, own ? k : next), corners.map(([x, y]) => (own ? from(k, x, y) : from(next, y, n - x)))));
      }
    }
    if (n % 2) newFaces.push(faceWithUv([0, 1, 2].map((k) => point(k, half, half)), at(cf, best), [0, 1, 2].map(middle)));
  }
  // Strips, in edge order. A sharp edge leaves both borders of its strip sharp, and sharp edges that arrive from both
  // sides are joined across it
  const sharp = new Set<number>();
  const sharpBefore = new Set(me.sharpEdge.flatMap((s, e) => (s ? [edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1))] : [])));
  for (const b of bvs.values()) {
    if (b.beveled.length !== 2 || !b.bounds.every((x) => x.along >= 0 && sharpBefore.has(edgeKey(b.v, x.along)))) continue;
    const { pts = [] } = b.profiles.get(at(b.beveled, 0)) ?? {};
    for (let j = 0; j < n; j++) sharp.add(edgeKey(at(pts, j), at(pts, j + 1)));
  }
  for (let e = 0; e < me.edges.length / 2; e++) {
    const a = at(me.edges, e * 2);
    const c = at(me.edges, e * 2 + 1);
    if (!bev.has(edgeKey(a, c))) {
      const end = (v: number, w: number) => bvs.get(v)?.bounds.find((x) => x.along === w)?.index ?? at(vertOf, v);
      if (me.sharpEdge[e]) sharp.add(edgeKey(end(a, c), end(c, a)));
      continue;
    }
    const fs = efaces.get(edgeKey(a, c)) ?? [];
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
    if (me.sharpEdge[e]) sharp.add(edgeKey(at(A, 0), at(C, 0))).add(edgeKey(at(A, n), at(C, n)));
    const parts = seam(f1, f2);
    const from = (j: number, face: number): UvSource => {
      if (j !== parts) return { face };
      return runsOn(f1, f2, [a, c]) ? { face: parts > half ? f2 : f1 } : { face, onto: [a, c] };
    };
    for (let j = 0; j < n; j++) {
      const f = j < parts ? f1 : f2;
      newFaces.push(faceWithUv([at(A, j), at(C, j), at(C, j + 1), at(A, j + 1)], f, [from(j, f), from(j, f), from(j + 1, f), from(j + 1, f)]));
    }
  }
  // The faces of the mesh, with each beveled vertex replaced by its bound vertex on the face
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f).map((v) => {
      const b = bvs.get(v);
      if (!b) return at(vertOf, v);
      return boundOn(b, f)?.index ?? 0;
    });
    faceWithUv(vs, f);
  }
  bevelUvs(me, out, sources, madeAt);
  out.calcEdges();
  out.sharpEdge = out.sharpEdge.map((_, e) => sharp.has(edgeKey(at(out.edges, e * 2), at(out.edges, e * 2 + 1))));
  return { mesh: out, newFaces };
}

/** The width at which, all else growing alike, the borders on some face first close up an edge of it */
function widest(me: MeshData, bev: Set<number>): number {
  let most = Infinity;
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    const n = vs.length;
    const beveled = vs.map((v, i) => bev.has(edgeKey(v, at(vs, (i + 1) % n))));
    if (!beveled.includes(true)) continue;
    const co = vs.map((v) => me.vert(v));
    const angles = co.map((p, i) => angle(sub(co[(i + n - 1) % n] ?? p, p), sub(co[(i + 1) % n] ?? p, p)));
    beveled.forEach((own, i) => {
      // How far, for each unit of width, the border of the edge beside this one at a corner moves along it
      const taken = (a: number, beside: boolean) => (own ? 1 / Math.tan(beside ? a / 2 : a) : beside ? 1 / Math.sin(a) : 0);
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
function slideWidths(places: Place[], width: number): Map<Place, [number, number]> {
  // Each strip's side runs from the place after its edge at one end to the place before it at the other
  const byEdge = new Map(places.map((p) => [`${p.v} ${p.w2}`, p]));
  const next = (p: Place) => byEdge.get(`${p.w1} ${p.v}`);
  const out = new Map<Place, [number, number]>();
  for (const first of places) {
    const ring: Place[] = [];
    for (let p: Place | undefined = first; p && !out.has(p); p = next(p)) {
      ring.push(p);
      out.set(p, [width, width]);
    }
    if (!ring.some((p) => p.slides)) continue;
    // One unknown at a place on an edge (its distance along it), two at others (the widths themselves), in the order
    // around the ring; the terms join each to the next
    const unknowns = ring.flatMap((p) => (p.between && p.slides ? [{ p, before: sine(p.between, p.d2), after: sine(p.between, p.d1) }] : [{ p, before: 1, after: 0 }, { p, before: 0, after: 1 }]));
    const diagonal = unknowns.map((u) => 26 * (u.before ** 2 + u.after ** 2));
    const joined = unknowns.map((u, i) => -25 * u.after * (unknowns[(i + 1) % unknowns.length]?.before ?? 0));
    const x = solveRing(diagonal, joined, unknowns.map((u) => width * (u.before + u.after)));
    unknowns.forEach((u, i) => {
      const had = out.get(u.p) ?? [width, width];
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
  const c = cross(d1, d2);
  // The edges' own plane, as a face may be bent; the face's when they run on straight
  const bent = length(c) > 1e-4;
  const n = bent ? normalize(dot(c, normal) < 0 ? scale(c, -1) : c) : normal;
  if (!bent) return add(v, scale(normalize(cross(n, d1)), (w1 + w2) / 2));
  const s = dot(c, n);
  return add(v, add(scale(d1, w2 / s), scale(d2, w1 / s)));
}

/**
 * Where the offset lines of two edges from v meet across an edge between them that stays: halfway between the lines
 * where they are nearest, brought onto the first face, or onto the second when it falls more than 2 degrees outside the
 * first there and inside the second. Edges that run on straight have one line, on the mean of their faces
 */
function offsetAcross(v: Vec3, { d1, n1, d2, n2 }: Place, between: Vec3, w1: number, w2: number): Vec3 {
  if (dot(d1, d2) < -SAME) return add(v, scale(normalize(cross(dot(n1, n2) > SAME ? n1 : add(n1, n2), d1)), (w1 + w2) / 2));
  const p1 = add(v, scale(normalize(cross(cross(d1, between), d1)), w1));
  const p2 = add(v, scale(normalize(cross(d2, cross(between, d2))), w2));
  const m = sub(scale(add(closestOnLine(p1, d1, p2, add(p2, d2)), closestOnLine(p2, d2, p1, add(p1, d1))), 0.5), v);
  const first = sub(m, scale(n1, dot(m, n1)));
  if (dot(first, normalize(cross(between, n1))) >= -Math.sin(Math.PI / 90) * length(first)) return add(v, first);
  const second = sub(m, scale(n2, dot(m, n2)));
  return add(v, dot(second, cross(n2, between)) >= 0 ? second : m);
}
/** The cosine from which Blender takes two directions for one */
const SAME = 0.9999;
