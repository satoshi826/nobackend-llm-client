// The bevel of vertices (affect VERTICES): each gets a point on each of its edges, and in each face beside it a profile
// from one to the next, round in the vertex itself. Three edges or more leave a hole that a patch fills, as at a corner of
// an edge bevel; offset_type is OFFSET (the distance along the edge) or PERCENT (of the edge). The shape and normals are
// Blender's; so are the UVs on the faces, with 1 segment and with 2 on a box. Inside other patches some are up to 0.02 off,
// as Blender reads them by rules not found
import { placeOf, profileLine, roundCorner, turn } from './bevel-corner';
import { bevelUvs, facesInOrder, mapJoined, type UvSource } from './bevel-uv';
import { add, at, f32v, length, normalize, scale, sub, type Vec3 } from './math';
import { MeshData, UNMARKED, type EdgeMark } from './mesh';
import { EdgeMap } from './rows';
import { unsupported } from './scene';
import { Sides } from './sides';

interface Ring {
  v: number;
  /** The vertices at the other ends of v's edges, in order around it */
  ring: number[];
  /** faces[k] lies between the edges to ring[k] and ring[k + 1]; -1 on an open border */
  faces: number[];
  /** The new vertex on each edge */
  rim: number[];
  /** The new vertices from rim[k] to rim[k + 1], both included */
  lines: number[][];
  /** Of a patch: the new vertex p steps from rim[k] towards rim[k + 1] and q towards rim[k - 1] */
  point?: (k: number, p: number, q: number) => number;
}

const unfit = () => unsupported('Bevel of vertices where faces do not make one fan', 'Bevel vertices of surfaces only, without loose or branching edges.');

/** The faces around v in order, from an open border if it has one */
export function ringOf(me: MeshData, v: number, faces: number[], near: number[]): { ring: number[]; faces: number[] } {
  // By the edge out of v: the face and the edge in
  const outOf = new Map<number, { f: number; prev: number }>();
  for (const f of faces) {
    const vs = me.faceVerts(f);
    const i = vs.indexOf(v);
    const next = at(vs, (i + 1) % vs.length);
    if (outOf.has(next)) throw unfit();
    outOf.set(next, { f, prev: at(vs, (i + vs.length - 1) % vs.length) });
  }
  const prevs = new Set([...outOf.values()].map((x) => x.prev));
  const first = [...outOf.keys()].find((w) => !prevs.has(w)) ?? near[0];
  const edges = near.length;
  const ring: number[] = [];
  const around: number[] = [];
  for (let w = first; w !== undefined && ring.length < edges;) {
    const c = outOf.get(w);
    ring.push(w);
    around.push(c?.f ?? -1);
    w = c && c.prev !== first ? c.prev : undefined;
  }
  if (ring.length !== edges) throw unfit();
  // At the corner of a single face Blender starts at the later of the two edges in the mesh's edge order
  if (edges === 2 && faces.length === 1 && ring[0] === near[0]) return { ring: ring.toReversed(), faces: around.toReversed() };
  // Around a closed fan at the first edge, or at the next where that comes later in edge order than the last
  const closed = around.every((f) => f >= 0);
  if (closed && near.indexOf(at(ring, 1)) > near.indexOf(at(ring, ring.length - 1))) {
    ring.push(...ring.splice(0, 1));
    around.push(...around.splice(0, 1));
  }
  return { ring, faces: around };
}

/**
 * A vertex's faces as Blender goes over them: by the edge each leaves the vertex along (near: the other ends of the
 * vertex's edges in the mesh's order), from the edge that the last face on the first of them leaves along
 */
export function facesInTurn({ ring, faces }: { ring: number[]; faces: number[] }, near: number[]): number[] {
  const leaving = new Map(faces.flatMap((f, i) => (f < 0 ? [] : [[turn(ring, i), f] as const])));
  const first = Math.max(...faces.filter((f, i) => f >= 0 && [turn(ring, i), turn(ring, i + 1)].includes(at(near, 0))));
  const from = near.indexOf(turn(ring, faces.indexOf(first)));
  return near.flatMap((_, i) => leaving.get(turn(near, from + i)) ?? []);
}

/** The mesh beveled, and the vertex each new one was made of */
export function bevelVertices(me: MeshData, picked: number[], asked: number, n: number, { percent, profile, clamp, material, editing }: { percent: boolean; profile: number; clamp: boolean; material: number; editing: boolean }): { mesh: MeshData; from: Map<number, number> } {
  const chosen = new Set(picked);
  const facesOf = new Map<number, number[]>();
  for (let f = 0; f < me.faceCount; f++) for (const v of me.faceVerts(f)) facesOf.set(v, [...(facesOf.get(v) ?? []), f]);
  const others = new Map<number, number[]>();
  me.edges.forEach((v, i) => {
    if (chosen.has(v)) others.set(v, [...(others.get(v) ?? []), at(me.edges, i ^ 1)]);
  });
  // An edge without faces is beveled too, where two of them meet; its end is left as it is
  for (const [v, near] of others) if (!facesOf.has(v)) {
    if (near.length < 2) others.delete(v);
    if (near.length > 2) throw unfit();
  }
  const P = (v: number) => me.vert(v);
  // Borders that grow from both ends of an edge meet halfway
  let amount = asked;
  if (clamp) for (const [v, near] of others) for (const w of near) {
    const part = others.has(w) ? 0.5 : 1;
    amount = Math.min(amount, part * (percent ? 100 : length(sub(P(w), P(v)))));
  }
  const out = new MeshData();
  const vertOf: number[] = [];
  for (let v = 0; v < me.vertCount; v++) if (!others.has(v)) {
    vertOf[v] = out.vertCount;
    out.keepVert(me, v);
  }
  const madeAt = new Map<number, Ring>();
  const addAt = (r: Ring, p: Vec3) => {
    madeAt.set(out.vertCount, r);
    // In 32 bits, as the triangles of a face with points in a line depend on the last bit
    out.addVert(...f32v(p));
    return out.vertCount - 1;
  };
  const half = Math.floor(n / 2);
  const rings = new Map<number, Ring>();
  for (const [v, near] of [...others].sort(([a], [b]) => a - b)) {
    const around = facesOf.get(v);
    const r: Ring = { v, ...(around ? ringOf(me, v, around, near) : { ring: near, faces: [-1, -1] }), rim: [], lines: [] };
    rings.set(v, r);
    const along = r.ring.map((w) => sub(P(w), P(v)));
    const rim = along.map((d) => add(P(v), percent ? scale(d, amount / 100) : scale(normalize(d), amount)));
    r.rim = rim.map((p) => addAt(r, p));
    // Three edges or more have a patch, whose borders the profiles are
    const corner = near.length > 2 && n > 1;
    if (corner && profile !== 0.5) throw unsupported(`Bevel of vertices with profile ${profile} where three or more edges meet`, 'Use 1 segment or profile 0.5.');
    if (corner) {
      const round = roundCorner({ v: P(v), edges: [], normals: [], rim, box: false, middles: rim.map(() => P(v)) }, n, profile);
      const made = new Map<number, number>();
      const point = (k: number, p: number, q: number): number => {
        const [s, i, j] = placeOf(near.length, n, k, p, q);
        if (i === 0 && j === 0) return at(r.rim, s);
        const key = (s * (n + 1) + i) * (n + 1) + j;
        const have = made.get(key) ?? addAt(r, j === 0 ? (round.border(s)[i] ?? P(v)) : round.inside(s, i, j));
        made.set(key, have);
        return have;
      };
      // Each sector makes the points that are its own, row by row: of a border the half at its rim point
      for (let k = 0; k < near.length; k++) for (let q = 0; q <= half; q++) for (let p = 0; p <= half; p++) {
        const [s, i, j] = placeOf(near.length, n, k, p, q);
        if ((j === 0 && 2 * i > n ? (s + 1) % near.length : s) === k) point(k, p, q);
      }
      r.point = point;
      r.lines = r.rim.map((_, k) => Array.from({ length: n + 1 }, (_, i) => point(k, i, 0)));
      continue;
    }
    // With two edges, a second profile only where a second face has its own
    const count = near.length === 2 && at(r.faces, 1) < 0 ? 1 : near.length;
    for (let k = 0; k < count; k++) {
      const back = near.length === 2 && k === 1 ? r.lines[0]?.toReversed() : undefined;
      const inner = () => profileLine(turn(rim, k), P(v), turn(rim, k + 1), n, profile).slice(1, -1).map((p) => addAt(r, p));
      r.lines[k] = back ?? [at(r.rim, k), ...inner(), at(r.rim, (k + 1) % near.length)];
    }
  }

  const sources: UvSource[][] = [];
  const face = (vs: number[], src: number, from: UvSource[] = vs.map(() => ({ face: src }))) => {
    out.addFace(vs, me.sharpFace[src], me.materialIndex[src]);
    sources[out.faceCount - 1] = from;
    return out.faceCount - 1;
  };
  const sides = new Sides(me);
  const order = facesInOrder(me, sides, editing);
  const patches: number[] = [];
  // First the faces that no beveled vertex touches
  const done = new Uint8Array(me.faceCount);
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    if (vs.some((v) => rings.has(v))) continue;
    done[f] = 1;
    face(vs.map((v) => at(vertOf, v)), f);
  }
  for (const r of rings.values()) {
    const count = r.ring.length;
    if (count < 3) continue;
    const sectors = r.ring.map((_, k) => k);
    // The face a sector reads: the one between its edge and the next
    const reads = sectors.map((k) => (at(r.faces, k) >= 0 ? at(r.faces, k) : at(r.faces, (k + 1) % count)));
    const best = [...reads].sort(order)[0] ?? 0;
    const edgeOf = (k: number): [number, number] => [r.v, at(r.ring, k)];
    // The face before the sector's, where the UV map runs on into it across the sector's edge
    const runsOn = (k: number): number | undefined => {
      const [f, g] = [at(reads, k), at(r.faces, (k + count - 1) % count)];
      return at(r.faces, k) >= 0 && g >= 0 && f !== g && mapJoined(me, f, g, edgeOf(k)) ? g : undefined;
    };
    // The middle reads the first face, a point outside it at the nearest point of its border. Where the map runs on all
    // around, though, each sector reads the face before its own there
    const whole = sectors.every((k) => runsOn(k) !== undefined);
    // The face the middle looks as
    const before = (k: number) => at(reads, (k + count - 1) % count);
    const look = whole ? before(0) : best;
    const middle = (k: number): UvSource => (whole ? { face: before(k) } : { face: best, within: true });
    if (n === 1) {
      patches.push(face(r.rim, look, sectors.map(middle)));
      continue;
    }
    const point = r.point ?? ((k: number) => at(r.rim, k));
    // Whether a sector lies beside the open side of a border
    const open = (k: number) => at(r.faces, k) < 0 || at(r.faces, (k + count - 1) % count) < 0;
    for (const k of sectors) for (let q = 0; q < half; q++) for (let p = 0; p < n - half; p++) {
      const corners: [number, number][] = [[p, q], [p + 1, q], [p + 1, q + 1], [p, q + 1]];
      // A sector reads one face; the points of its middle are moved onto its edge, those of its diagonal half the way
      const from = corners.map(([x, y], i): UvSource => {
        const onDiagonal = x === y && x > 0 && (x === half || i % 2 === 0);
        // The middle point of the next sector, onto the edge between the two
        if (x > half && y === half) return { face: at(reads, k), onto: edgeOf((k + 1) % count) };
        const across = x === 0 && y > 0;
        const own = across ? runsOn(k) : undefined;
        return own === undefined ? { face: at(reads, k), onto: onDiagonal || (across && !open(k)) ? edgeOf(k) : undefined } : { face: own };
      });
      patches.push(face(corners.map(([x, y]) => point(k, x, y)), at(reads, k), from));
    }
    if (n % 2) patches.push(face(sectors.map((k) => point(k, half, half)), look, sectors.map(middle)));
  }

  // The faces of the mesh at beveled vertices, vertex by vertex, each vertex replaced by its profile in the face, from the
  // edge in to the edge out
  for (const r of rings.values()) for (const f of facesOf.has(r.v) ? facesInTurn(r, others.get(r.v) ?? []) : []) {
    if (done[f]) continue;
    done[f] = 1;
    face(me.faceVerts(f).flatMap((v) => {
      const there = rings.get(v);
      if (!there) return at(vertOf, v);
      return (there.lines[there.faces.indexOf(f)] ?? []).toReversed();
    }), f);
  }
  bevelUvs(me, out, sources, madeAt, vertOf, new Map());
  const end = (v: number, w: number) => {
    const r = rings.get(v);
    return r ? at(r.rim, r.ring.indexOf(w)) : at(vertOf, v);
  };
  // The edges without faces: those as before, the profiles, then those that end at a new vertex
  const loose = Array.from({ length: me.edges.length / 2 }, (_, e): [number, number] => [at(me.edges, e * 2), at(me.edges, e * 2 + 1)]).filter((e) => !sides.edges.has(...e));
  const moved = loose.filter((e) => e.some((v) => rings.has(v)));
  for (const [v, w] of loose) if (!rings.has(v) && !rings.has(w)) out.addEdge(at(vertOf, v), at(vertOf, w));
  for (const r of rings.values()) if (!facesOf.has(r.v)) r.lines[0]?.slice(1).forEach((v, i) => out.addEdge(at(r.lines[0] ?? [], i), v));
  for (const [v, w] of moved) out.addEdge(...(rings.has(v) ? [end(v, w), end(w, v)] as const : [end(w, v), end(v, w)] as const));
  out.calcEdges();
  const marks = new EdgeMap<EdgeMark>();
  const before = me.edgeMarks();
  // The profile on a face between two edges is sharp or a seam as both are, and has the crease and the attributes of the first
  for (const r of me.marked ? rings.values() : []) r.lines.forEach((line, k) => {
    if (at(r.faces, k) < 0) return;
    const [a, b] = [k, (k + 1) % r.ring.length].map((i) => before.get(r.v, at(r.ring, i)));
    const mark = { sharp: Math.min(a?.sharp ?? 0, b?.sharp ?? 0), seam: Math.min(a?.seam ?? 0, b?.seam ?? 0), crease: a?.crease ?? 0, like: a?.like };
    if (mark.sharp || mark.seam || mark.crease || mark.like) line.slice(1).forEach((v, i) => marks.set(at(line, i), v, mark));
  });
  before.edges.ends.forEach(([a, b], e) => marks.set(end(a, b), end(b, a), before.values[e] ?? UNMARKED));
  out.markEdges((a, b) => marks.get(a, b));
  if (material >= 0) for (const f of patches) out.materialIndex[f] = material;
  return { mesh: out, from: new Map([...madeAt].map(([made, r]) => [made, r.v])) };
}
