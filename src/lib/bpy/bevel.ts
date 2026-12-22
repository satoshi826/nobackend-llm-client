// Blender's bevel of edges (the Bevel modifier and bmesh.ops.bevel), for the vertices it is reproduced at: where
// three edges meet and all three are beveled (1 segment, or up to 12 at right angles), and where three meet and two
// are beveled (any segments). Each beveled vertex is replaced by points where the edges' offset lines meet on its
// faces; each beveled edge by a strip of quads across the profile, a quarter circle of `segments` steps; a corner of
// three by a patch. The offset is the distance from the edge to the strip's border on each face (offset_type OFFSET).
// The shape and normals are Blender's; the UVs are interpolated in one face per new face, which Blender then evens
// out across the bevel: those differ
import corners from './bevel-corners.json';
import { add, at, cross, dot, f32, length, normalize, scale, sub, type Vec3 } from './math';
import { edgeEnds, edgeKey, MeshData } from './mesh';
import type { Settings } from './modifiers';
import { unsupported } from './scene';

/** By the number of segments: scripts/bpy-diff/bevel-corners.py says what the points are */
const cornerPoints: Partial<Record<string, number[]>> = corners;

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
  const angleLimit = s.num('angle_limit');
  const edges: number[] = [];
  const faces = edgeFaces(me);
  for (let e = 0; e < me.edges.length / 2; e++) {
    const fs = faces.get(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)));
    if (!fs || fs.length !== 2) continue;
    if (limit === 'ANGLE') {
      const [a, b] = fs;
      const d = Math.max(-1, Math.min(1, dot(me.faceNormal(a?.f ?? 0), me.faceNormal(b?.f ?? 0))));
      if (Math.acos(d) < angleLimit) continue;
    }
    edges.push(e);
  }
  if (!edges.length || s.num('width') <= 0) return me;
  return bevel(me, edges, s.num('width'), Math.max(1, Math.round(s.num('segments')))).mesh;
}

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
  /** The face it lies on, or −1 when it lies on an edge that is not beveled */
  face: number;
  /** The unbeveled edge it slides along (the other vertex), or −1 */
  along: number;
  index: number;
}

interface BevVert {
  v: number;
  /** Its edges around it (the other vertex of each), each followed by the edge that shares the face the first leaves */
  ring: number[];
  /** The face between ring[k] and ring[k+1] */
  faces: number[];
  bevel: boolean[];
  bounds: BoundVert[];
  /** Per beveled edge (by its other vertex): its profile's points at this vertex, from the bound vertex on its first face */
  profiles: Map<number, { pts: number[]; faceA: number }>;
  center?: number;
  /** Straight in, at a corner: the points on the leg from each bound vertex (by its index) to the corner point */
  legs: Map<number, number[]>;
}

/**
 * Bevels the edges. The profile is 0.5 (a quarter circle) or 0 (straight in to the corner's center, with 2 segments
 * at most): there the three strips of a corner meet at one point and the corner needs no patch
 */
export function bevel(me: MeshData, edgeList: number[], width: number, segments: number, profile = 0.5): BevelResult {
  const n = segments;
  if (profile !== 0.5 && profile !== 0) throw unsupported(`Bevel with profile ${profile}`, 'Use profile 0.5 (round) or 0 (straight in to the corner).');
  const squareIn = profile === 0;
  // Straight in: the profile runs along two legs to the corner opposite the edge, in equal steps; with an odd count
  // the middle step cuts across that corner. A leg point's place, as a fraction of the leg from its bound vertex
  const half = Math.floor(n / 2);
  const legAt = (j: number) => (n % 2 ? j / (half + Math.SQRT1_2) : j / half);
  const efaces = edgeFaces(me);
  const bev = new Set(edgeList.map((e) => edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1))));
  const out = new MeshData();
  const vertOf: number[] = [];
  const touched = new Set([...bev].flatMap(edgeEnds));
  for (let v = 0; v < me.vertCount; v++) if (!touched.has(v)) {
    vertOf[v] = out.vertCount;
    out.co.push(at(me.co, v * 3), at(me.co, v * 3 + 1), at(me.co, v * 3 + 2));
  }
  const add3 = (p: Vec3) => {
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
    const bevel = ring.map((x) => bev.has(edgeKey(v, x)));
    const count = bevel.filter(Boolean).length;
    if (ring.length !== 3 || count < 2) throw unsupported(`Bevel where ${ring.length} edges meet and ${count} of them are beveled`, 'Bevel edges whose ends meet two other edges, as on boxes and the rims of cylinders.');
    if (count === 3 && n > 1 && !squareIn && !cornerPoints[n]) throw unsupported(`Bevel with ${n} segments at a corner where three beveled edges meet`, `Use at most ${Object.keys(cornerPoints).at(-1)} segments.`);
    // Blender builds a different corner where two beveled edges run almost straight on (a "pipe"); not made here
    const pipe = count === 3 && ring.some((a, i) => dot(dir(v, a), dir(v, at(ring, (i + 1) % 3))) < Math.cos(Math.PI - 0.1));
    if (pipe && squareIn && n > 1) throw unsupported(`Bevel with profile 0 and ${n} segments where two beveled edges run almost straight on (as along a finely rounded outline)`, 'Use 1 segment, or fewer points on the outline so that its edges turn by more than 6 degrees.');
    const right = ring.every((a, i) => Math.abs(dot(dir(v, a), dir(v, at(ring, (i + 1) % 3)))) < 1e-4);
    if (count === 3 && n > 1 && !right && !squareIn) throw unsupported('Bevel with 2 or more segments at a corner where three beveled edges meet at other than right angles', 'Use 1 segment there, or limit the bevel by angle so that fewer edges meet.');
    bvs.set(v, { v, ring, faces, bevel, bounds: [], profiles: new Map(), legs: new Map() });
  }
  // Bound vertices: between ring[k] and ring[k+1], on the face between them
  for (const b of bvs.values()) {
    const { v, ring, faces, bevel } = b;
    for (let k = 0; k < 3; k++) {
      const e1 = at(ring, k);
      const e2 = at(ring, (k + 1) % 3);
      if (bevel[k] && bevel[(k + 1) % 3]) {
        b.bounds.push({ co: offsetMeet(P(v), dir(v, e1), dir(v, e2), width), face: at(faces, k), along: -1, index: -1 });
      }
    }
    if (b.bevel.every(Boolean)) continue;
    // Two beveled: the third edge carries one bound vertex where both offset lines reach it
    const k = b.bevel.indexOf(false);
    const ec = at(ring, k);
    const d = dir(v, ec);
    const reach = (eb: number) => width / Math.max(1e-9, Math.sin(Math.acos(Math.max(-1, Math.min(1, dot(d, dir(v, eb)))))));
    const t = (reach(at(ring, (k + 2) % 3)) + reach(at(ring, (k + 1) % 3))) / 2;
    b.bounds.splice(k, 0, { co: add(P(v), scale(d, t)), face: -1, along: ec, index: -1 });
  }
  for (const b of bvs.values()) for (const x of b.bounds) x.index = add3(x.co);
  // The bound vertex of a vertex on a face (or the one on an unbeveled edge of that face)
  const boundOn = (b: BevVert, f: number): BoundVert | undefined => b.bounds.find((x) => x.face === f) ?? b.bounds.find((x) => x.along >= 0 && me.faceVerts(f).includes(x.along) && me.faceVerts(f).includes(b.v));
  // Profiles: for each beveled edge at each vertex, from its bound vertex on face A to the one on face B
  for (const b of bvs.values()) {
    for (let k = 0; k < 3; k++) {
      if (!b.bevel[k]) continue;
      const w = at(b.ring, k);
      const fs = efaces.get(edgeKey(b.v, w)) ?? [];
      const fa = fs.find((x) => x.from === w)?.f ?? -1;
      const fb = fs.find((x) => x.from === b.v)?.f ?? -1;
      const s = boundOn(b, fa);
      const e = boundOn(b, fb);
      if (!s || !e) continue;
      const mid = b.bevel.every(Boolean) ? closestOnLine(P(b.v), dir(b.v, w), s.co, e.co) : P(b.v);
      const pts = [s.index];
      if (squareIn && n > 1) {
        // At a corner of three beveled edges the corner point is shared, and so are the legs (each runs to a bound
        // vertex two profiles share)
        const corner = b.bevel.every(Boolean);
        const mco = corner ? scale(sub(b.bounds.reduce<Vec3>((acc, x) => add(acc, x.co), [0, 0, 0]), P(b.v)), 0.5) : sub(add(s.co, e.co), mid);
        const leg = (x: BoundVert): number[] => {
          const make = () => Array.from({ length: n % 2 ? half : half - 1 }, (_, i) => add3(add(x.co, scale(sub(mco, x.co), legAt(i + 1)))));
          if (!corner) return make();
          const have = b.legs.get(x.index);
          if (have) return have;
          const made = make();
          b.legs.set(x.index, made);
          return made;
        };
        pts.push(...leg(s));
        if (n % 2 === 0) pts.push(corner ? (b.center ??= add3(mco)) : add3(mco));
        pts.push(...[...leg(e)].reverse());
      } else for (let j = 1; j < n; j++) pts.push(add3(profilePoint(s.co, mid, e.co, j / n)));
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
  const sources: { f: number; uvFrom: number[] }[] = [];
  const faceWithUv = (vs: number[], src: number, uvFaces: number[]) => {
    const f = face(vs, src);
    sources[f] = { f: src, uvFrom: uvFaces };
    return f;
  };
  // Corner patches
  for (const b of bvs.values()) {
    if (!b.bevel.every(Boolean)) continue;
    const bi = b.bounds.map((x) => x.index);
    if (squareIn && n > 1) {
      // Straight in with an odd count: the legs' last points make a triangle across the corner, facing out
      if (n % 2 === 0) continue;
      const tri = b.bounds.map((x) => at(b.legs.get(x.index) ?? [], half - 1));
      const [p0, p1, p2] = tri.map((i) => out.vert(i));
      const facing = p0 && p1 && p2 ? dot(cross(sub(p1, p0), sub(p2, p0)), sub(P(b.v), p0)) : 1;
      const fk = b.bounds[0]?.face ?? at(b.faces, 0);
      newFaces.push(faceWithUv(facing >= 0 ? tri : [...tri].reverse(), fk, [fk, fk, fk]));
      continue;
    }
    if (n === 1) {
      newFaces.push(faceWithUv(bi, at(b.faces, 0), bi.map(() => at(b.faces, 1))));
      continue;
    }
    const sum = b.bounds.reduce<Vec3>((acc, x) => add(acc, x.co), [0, 0, 0]);
    const cc = scale(sub(sum, P(b.v)), 0.5);
    const table = cornerPoints[n] ?? [];
    // The points of each third: p steps from its bound vertex towards the next one, q towards the one before
    const made = new Map<number, number>();
    const point = (k: number, p: number, q: number): number => {
      if (p > half || (p === half && n % 2 === 0 && q < half)) return point((k + 1) % 3, q, n - p);
      if (p === 0 || q === 0) {
        const { pts = [] } = b.profiles.get(at(b.ring, q === 0 ? (k + 1) % 3 : k)) ?? {};
        return at(pts, pts[0] === at(bi, k) ? p + q : n - p - q);
      }
      const middle = n % 2 === 0 && p === half && q === half;
      const key = middle ? -1 : (k * n + p) * n + q;
      const have = made.get(key);
      if (have !== undefined) return have;
      const from = ((p - 1) * half + q - 1) * 3;
      const co = [0, 1, 2].reduce<Vec3>((acc, i) => add(acc, scale(sub(b.bounds[(k + i) % 3]?.co ?? cc, cc), at(table, from + i))), cc);
      const index = add3(co);
      made.set(key, index);
      return index;
    };
    for (let k = 0; k < 3; k++) {
      const fk = b.bounds[k]?.face ?? 0;
      for (let q = 0; q < half; q++) {
        for (let p = 0; p < n - half; p++) newFaces.push(faceWithUv([point(k, p, q), point(k, p + 1, q), point(k, p + 1, q + 1), point(k, p, q + 1)], fk, [fk, fk, fk, fk]));
      }
    }
    if (n % 2) {
      const fk = b.bounds[0]?.face ?? 0;
      newFaces.push(faceWithUv([0, 1, 2].map((k) => point(k, half, half)), fk, [fk, fk, fk]));
    }
  }
  // Strips, in edge order
  for (let e = 0; e < me.edges.length / 2; e++) {
    const a = at(me.edges, e * 2);
    const c = at(me.edges, e * 2 + 1);
    if (!bev.has(edgeKey(a, c))) continue;
    const fs = efaces.get(edgeKey(a, c)) ?? [];
    const f1 = fs.find((x) => x.from === c)?.f ?? 0;
        const ba = bvs.get(a);
    const bc = bvs.get(c);
    const pa = ba?.profiles.get(c);
    const pc = bc?.profiles.get(a);
    if (!pa || !pc) continue;
    // From the bound vertex on f1 to the one on f2 at each end
    const A = pa.faceA === f1 ? pa.pts : [...pa.pts].reverse();
    const C = pc.faceA === f1 ? pc.pts : [...pc.pts].reverse();
    for (let j = 0; j < n; j++) newFaces.push(faceWithUv([at(A, j), at(C, j), at(C, j + 1), at(A, j + 1)], f1, [f1, f1, f1, f1]));
  }
  // The faces of the mesh, with each beveled vertex replaced by its bound vertex on the face
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f).map((v) => {
      const b = bvs.get(v);
      if (!b) return at(vertOf, v);
      return boundOn(b, f)?.index ?? 0;
    });
    faceWithUv(vs, f, vs.map(() => f));
  }
  // UVs: each corner's from the face it lies on, at its position (mean value coordinates)
  out.uvLayers = me.uvLayers.map((l) => ({ name: l.name, uv: [] }));
  out.activeUv = me.activeUv;
  for (let f = 0; f < out.faceCount; f++) {
    const src = sources[f];
    const vs = out.faceVerts(f);
    vs.forEach((v, i) => {
      const from = at(src?.uvFrom ?? [], i);
      out.uvLayers.forEach((l, li) => {
        const uv = interpolateUv(me, from, me.uvLayers[li]?.uv ?? [], out.vert(v));
        l.uv.push(uv[0], uv[1]);
      });
    });
  }
  out.calcEdges();
  return { mesh: out, newFaces };
}

/** Where the offset lines of two edges from v meet in their face: on the bisector, the offset away from both */
function offsetMeet(v: Vec3, d1: Vec3, d2: Vec3, w: number): Vec3 {
  const bis = normalize(add(d1, d2));
  const half = Math.acos(Math.max(-1, Math.min(1, dot(d1, d2)))) / 2;
  return add(v, scale(bis, w / Math.max(1e-9, Math.sin(half))));
}

/** The point of the line through p along d nearest the line through a and b */
function closestOnLine(p: Vec3, d: Vec3, a: Vec3, b: Vec3): Vec3 {
  const u = sub(b, a);
  const w0 = sub(p, a);
  const A = dot(d, d), B = dot(d, u), C = dot(u, u), D = dot(d, w0), E = dot(u, w0);
  const den = A * C - B * B;
  const t = Math.abs(den) < 1e-12 ? 0 : (B * E - C * D) / den;
  return add(p, scale(d, t));
}

/** A point of the quarter circle from s to e in the parallelogram with corner m: s at t = 0, e at t = 1 */
function profilePoint(s: Vec3, m: Vec3, e: Vec3, t: number): Vec3 {
  const u = sub(s, m);
  const w = sub(e, m);
  const th = (t * Math.PI) / 2;
  return sub(add(add(m, u), w), add(scale(u, Math.sin(th)), scale(w, Math.cos(th))));
}

/**
 * A point's UV in a face of the original mesh, by mean value coordinates in the face's plane; a point outside the
 * face takes the UV of the face's border point nearest it
 */
function interpolateUv(me: MeshData, f: number, uv: number[], p: Vec3): [number, number] {
  if (!uv.length) return [0, 0];
  const vs = me.faceVerts(f).map((v) => me.vert(v));
  const s = at(me.loopStart, f);
  const n = me.faceNormal(f);
  let q = sub(p, scale(n, dot(sub(p, vs[0] ?? p), n)));
  const inside = vs.every((a, i) => dot(cross(sub(vs[(i + 1) % vs.length] ?? a, a), sub(q, a)), n) >= -1e-9);
  if (!inside) {
    let best = q;
    let bestD = Infinity;
    vs.forEach((a, i) => {
      const b = vs[(i + 1) % vs.length] ?? a;
      const ab = sub(b, a);
      const t = Math.max(0, Math.min(1, dot(sub(q, a), ab) / Math.max(1e-30, dot(ab, ab))));
      const c = add(a, scale(ab, t));
      const d = length(sub(q, c));
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    });
    q = best;
  }
  const ws = meanValue(vs, q, n);
  let u = 0, v = 0;
  ws.forEach((w, i) => {
    u += w * at(uv, (s + i) * 2);
    v += w * at(uv, (s + i) * 2 + 1);
  });
  return [f32(u), f32(v)];
}

function meanValue(vs: Vec3[], p: Vec3, n: Vec3): number[] {
  const k = vs.length;
  const d = vs.map((v) => sub(v, p));
  const r = d.map(length);
  const hit = r.findIndex((x) => x < 1e-9);
  if (hit >= 0) return vs.map((_, i) => (i === hit ? 1 : 0));
  const tanHalf = d.map((di, i) => {
    const dj = d[(i + 1) % k] ?? di;
    const c = cross(di, dj);
    const sn = dot(c, n);
    const cs = dot(di, dj);
    const a = Math.atan2(sn, cs);
    return Math.tan(a / 2);
  });
  const w = vs.map((_, i) => (at(tanHalf, (i + k - 1) % k) + at(tanHalf, i)) / at(r, i));
  const sum = w.reduce((x, y) => x + y, 0);
  if (!Number.isFinite(sum) || Math.abs(sum) < 1e-12) return vs.map((_, i) => (i === 0 ? 1 : 0));
  return w.map((x) => x / sum);
}
