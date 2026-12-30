// Blender's bevel of edges (the Bevel modifier and bmesh.ops.bevel), with up to 16 segments (12 at corners like a box's).
// Each vertex of a beveled edge is replaced by points where the edges' offset lines meet on its faces; each beveled edge by
// a strip of quads across the profile, a quarter circle of `segments` steps; a corner of three beveled edges or more by a
// patch, and the end of a single one by a flat face. Edges without a face on both sides stay as they are. The offset is the
// distance from the edge to the strip's border on each face (offset_type OFFSET). The shape, normals and UVs are Blender's
// for faces with up-to-date normals, but for the UVs of a corner or an end whose faces lie apart in the UV map in part, and
// of an odd corner's inner points where several of its faces lie in one plane, which are a little off
import { boxLike, endCorner, legAt, placeOf, profileLine, roundCorner, turn, type CornerShape, type RoundCorner } from './bevel-corner';
import { hardenNormals } from './bevel-harden';
import { areaOn, bevelUvs, facesInOrder, mapJoined, type UvSource } from './bevel-uv';
import { bevelVertices, facesInTurn, ringOf } from './bevel-vertex';
import { influence } from './influence';
import { add, angle, at, cross, dot, f32, f32v, length, normalize, scale, sub, UP, type Vec3 } from './math';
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
 * Bevels the edges. The profile is 0.5 (a quarter circle) or 0 (straight in to the corner's center): there the three
 * strips of a corner like a box's meet at one point and the corner needs no patch. slide: where an edge
 * that is not beveled lies between two that are, the strips' borders meet on it, and their widths give way for that.
 * clamp: a width that does not fit is taken down to the widest that does
 * material: the slot of the new faces; -1 gives each that of a face beside it
 * kind: what `asked` measures: the offset on each face, the width of the strip, how deep the strip lies under the
 * edge, or how far along the edges beside, in percent of their lengths
 * editing: whether the corners read a selected face first, as the operators on a mesh being edited do and the modifier does not
 * across: the marks that go on across the end of a strip where two or more edges with them meet
 */
export function bevel(me: MeshData, edgeList: number[], asked: number, segments: number, { kind = 'OFFSET', profile = 0.5, slide = false, clamp = false, across = [], material = -1, editing = false }: BevelOptions = {}): BevelResult {
  const sides = new Sides(me);
  const n = segments;
  const half = Math.floor(n / 2);
  const P = (v: number) => me.vert(v);
  // The beveled edges: those between two faces
  const chosen = new Edges(edgeList.length);
  const isNode = new Uint8Array(me.vertCount);
  for (const e of edgeList) {
    const [a, b] = [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
    const uses = sides.usesOf(a, b);
    if (uses > 2) throw unsupported('Bevel of an edge with three faces or more', 'Bevel edges between two faces.');
    if (uses !== 2) continue;
    chosen.of(a, b);
    isNode[a] = isNode[b] = 1;
  }
  if (!chosen.count) return { mesh: me, newFaces: [], strips: [] };
  // What a width of 1 asked comes to on the two faces of an edge, by the angle between their normals
  const share = (f: number, g: number): number => {
    if (kind !== 'WIDTH' && kind !== 'DEPTH') return 1;
    const halfTurn = angle(me.faceNormal(f), me.faceNormal(g)) / 2;
    if (kind === 'WIDTH') return 1 / (2 * Math.cos(halfTurn));
    if (Math.sin(halfTurn) < FLAT) throw unsupported("Bevel with offset_type 'DEPTH' of an edge between two faces in one plane", 'Use OFFSET or WIDTH.');
    return 1 / Math.sin(halfTurn);
  };
  // In percent a clamped bevel stops at half of an edge that strips take of from both ends
  const bothEnds = (): boolean => {
    for (let f = 0; f < me.faceCount; f++) {
      const vs = me.faceVerts(f);
      if (vs.some((v, i) => chosen.has(turn(vs, i + vs.length - 1), v) && chosen.has(turn(vs, i + 1), turn(vs, i + 2)))) return true;
    }
    return false;
  };
  if (clamp && kind === 'PERCENT' && asked > 50 && bothEnds()) asked = 50;
  if (clamp && kind !== 'PERCENT') asked = Math.min(asked, (1 - SLIVER) * widest(me, isNode, (a, b) => {
    const [f, g] = chosen.has(a, b) ? sides.facesOn(sides.edges.at(a, b)) : [];
    return f === undefined || g === undefined ? 0 : share(f, g);
  }));
  const widthOn = (f: number, g: number): number => asked * share(f, g);
  // Around each vertex of a beveled edge: its edges in the mesh's order, and its faces. An edge without faces takes no
  // part in the bevel; it only gets a new end
  const nearOf = new Map<number, number[]>();
  const wiresOf = new Map<number, number[]>();
  const facesOf = new Map<number, number[]>();
  for (let i = 0; i < me.edges.length; i++) {
    const [v, w] = [at(me.edges, i), at(me.edges, i ^ 1)];
    if (!isNode[v]) continue;
    const list = sides.edges.has(v, w) ? nearOf : wiresOf;
    addIn(list, v, w);
  }
  for (let f = 0; f < me.faceCount; f++) for (const v of me.faceVerts(f)) if (isNode[v]) addIn(facesOf, v, f);
  const nodes = new Map<number, Node>();
  const part = kind === 'PERCENT' ? asked / 100 : undefined;
  for (let v = 0; v < me.vertCount; v++) {
    if (!isNode[v]) continue;
    const { ring, faces } = ringOf(me, v, facesOf.get(v) ?? [], nearOf.get(v) ?? []);
    const ends = ring.map((w) => sub(P(w), P(v)));
    const near = nearOf.get(v) ?? [];
    const inRing = ring.flatMap((w, i) => (chosen.has(v, w) ? [i] : []));
    // The way round starts at the first beveled edge in the mesh's edge order, or at the edge before it where that
    // comes later in that order than the edge after it; on a border at the start of the fan of faces. The first rim
    // point lies after the first beveled edge from there on
    const e0 = ring.indexOf(near.find((w) => chosen.has(v, w)) ?? -1);
    const [back, next] = [turn(ring, e0 + ring.length - 1), turn(ring, e0 + 1)];
    const origin = faces.includes(-1) ? 0 : near.indexOf(next) < near.indexOf(back) ? (e0 + ring.length - 1) % ring.length : e0;
    const first = Math.max(0, inRing.findIndex((i) => i >= origin)) + 1;
    const bev = inRing.map((_, i) => turn(inRing, first + i));
    // The beveled edge after the start leads: its faces are what a patch here looks as where it covers too little of any
    const lead = faces.includes(-1) ? inRing.length - 1 : bev.indexOf(inRing.find((i) => i > origin) ?? at(inRing, 0));
    const parts = inRing.includes(origin) && !inRing.includes((origin + 1) % ring.length);
    const width = bev.map((b) => widthOn(turn(faces, b + ring.length - 1), turn(faces, b)));
    const node: Node = { v, at: P(v), ring, faces, normals: faces.map((f) => (f < 0 ? undefined : me.faceNormal(f))), ends, dirs: ends.map(normalize), bev, lead, parts, width, before: [...width], after: [...width], held: [], rim: [], rimAt: [], lines: [], on: [] };
    nodes.set(v, node);
    if (part === undefined) continue;
    // In percent a strip's border starts that far along the edge beside it, at each end and on each side by itself
    const count = ring.length;
    const { dirs } = node;
    const start = (i: number) => part * length(turn(ends, i));
    node.before = bev.map((b) => start(b + count - 1) * sinOf(turn(dirs, b), turn(dirs, b + count - 1)));
    node.after = bev.map((b) => start(b + 1) * sinOf(turn(dirs, b), turn(dirs, b + 1)));
    if (bev.length > 1) bev.forEach((b, k) => {
      const last = (k + bev.length - 1) % bev.length;
      const a = at(bev, last);
      if (nearlyStraight(turn(dirs, a), turn(dirs, b), ROOM)) {
        node.after[last] = start(a + 1);
        node.before[k] = start(b + count - 1);
        return;
      }
      const rail = slide ? railOf(node, k) : undefined;
      if (rail !== undefined) {
        node.held[k] = scale(turn(ends, rail), part);
        return;
      }
      // Blender leaves the point at the vertex where the first or the last face between the two edges turns inwards at it,
      // as the first face is seen (at a right angle to that the last one counts so too), or at the edge's other end
      const [from, to] = [turn(faces, a), turn(faces, b + count - 1)];
      const seen = me.faceNormal(from);
      const stays = dot(cornerNormal(node, a), seen) < 0 || dot(cornerNormal(node, b + count - 1), seen) <= SQUARE || cornerInwards(me, from, turn(ring, a)) || cornerInwards(me, to, turn(ring, b));
      if (!stays) return;
      node.held[k] = [0, 0, 0];
      node.before[k] = node.after[last] = 0;
    });
  }
  if (slide && part === undefined) settle(nodes);

  const out = new MeshData();
  const kept: number[] = [];
  for (let v = 0; v < me.vertCount; v++) if (!isNode[v]) {
    kept[v] = out.vertCount;
    out.keepVert(me, v);
  }
  // Each new vertex belongs to the beveled vertex it is made at: kept for the maps, as what the corners read is
  const mapped = me.uvLayers.length > 0;
  const madeAt = new Map<number, Node>();
  let making: Node | undefined;
  // Counted here, as asking the mesh after each one added takes longer than adding it
  let vertCount = out.vertCount;
  const add = (p: Vec3): number => {
    out.addVert(...f32v<Vec3>([...p]));
    if (making && mapped) madeAt.set(vertCount, making);
    return vertCount++;
  };
  const newFaces: number[] = [];
  const strips: number[] = [];
  // What each corner of each new face reads its UVs from, nothing without a map, and the face a new face looks as
  const sources: UvSource[][] = [];
  const reading = <T>(corners: T[], source: (corner: T) => UvSource): UvSource[] => (mapped ? corners.map(source) : []);
  const face = (vs: number[], like: number, from?: UvSource[], old = !from): number => {
    out.addFace(vs, me.sharpFace[like], old || material < 0 ? me.materialIndex[like] : material);
    sources.push(from ?? reading(vs, () => ({ face: like })));
    return sources.length - 1;
  };
  // Where the UV map runs on from one face to another, a corner beyond the face that is read reads the face it lies in
  const runsOn = (f: number, g: number, vs: number[]): boolean => f !== g && mapJoined(me, f, g, vs);
  const order = facesInOrder(me, sides, editing);
  const firstOf = (faces: number[]): number => faces.reduce((a, b) => (order(a, b) <= 0 ? a : b));
  const edgeOf = (node: Node, k: number): [number, number] => [node.v, turn(node.ring, at(node.bev, k))];
  // The face the middle of a beveled edge looks as, seen from one of its ends: the one that comes first; where the UV
  // map runs on across the edge, though, the one before it around that end
  const middleOf = (node: Node, k: number): number => {
    const [before, after] = besideOf(node, k);
    return runsOn(before, after, edgeOf(node, k)) ? before : firstOf([before, after]);
  };
  // Across an edge's profile the faces on its two sides are read, each up to a step in the middle: with an odd count
  // the middle step goes to the face the middle looks as
  const splitOf = (node: Node, k: number): number => (n % 2 === 0 ? half : middleOf(node, k) === besideOf(node, k)[0] ? half + 1 : half);
  // The new vertices, vertex by vertex, and the patches or ends: their faces wait until the old faces that stay are in
  const patches: { vs: number[]; like: number; from: UvSource[] }[] = [];
  // A face of a patch, without the corners that fell together; nothing where fewer than three are left
  const patch = (vs: number[], like: number, from: UvSource[]): void => {
    const keep = vs.flatMap((v, i) => (v === turn(vs, i + vs.length - 1) ? [] : [i]));
    if (keep.length >= 3) patches.push({ vs: keep.map((i) => at(vs, i)), like, from: reading(keep, (i) => from[i] ?? { face: like }) });
  };
  for (const node of nodes.values()) {
    making = node;
    const m = node.bev.length;
    node.rimAt = rimPoints(me, node, part);
    node.rim = node.rimAt.map(add);
    if (m === 1) {
      // An end: with more than three edges every other edge has a point
      const [b = 0] = node.bev;
      const count = node.ring.length;
      node.on[(b + count - 1) % count] = at(node.rim, 0);
      node.on[(b + 1) % count] = at(node.rim, 1);
      // The other edges: as wide as the bevel, or the diagonal of that with a profile that goes inwards (under 0.25:
      // measured, whatever the angles there); in percent as far as the point on the edge before
      const far = part !== undefined ? part * length(turn(node.ends, b + count - 1)) : at(node.width, 0) * (profile < 0.25 ? Math.SQRT2 : 1);
      for (let i = 2; i < count - 1; i++) node.on[(b + i) % count] = add(addTo(node.at, alongEdge(node, b + i, far), 1));
      const [first, last] = [at3(node.rimAt, 0), at3(node.rimAt, 1)];
      const line = [at(node.rim, 0), ...profileLine(first, endCorner(node.at, turn(node.dirs, b), first, last), last, n, profile).slice(1, -1).map(add), at(node.rim, 1)];
      node.lines = [line];
      // The face at the end: with one more point a fan of triangles from it, with more a single face
      const others = Array.from({ length: count - 3 }, (_, i) => at(node.on, (b + 2 + i) % count));
      // Where the map does not run on across the edge, the end looks as the first of all the faces at the vertex;
      // where it does, the points on the other edges read a face of their own. With more than one step the corners on
      // the profile stay as they are read, not evened with the faces around
      const whole = runsOn(...besideOf(node, 0), edgeOf(node, 0));
      const like = whole ? middleOf(node, 0) : firstOf(node.faces.filter((f) => f >= 0));
      const source = (v: number): UvSource => (others.includes(v) ? { face: whole ? turn(node.faces, b + 1 + others.indexOf(v)) : like } : { face: like, alone: n > 1 });
      const end = (vs: number[]) => patches.push({ vs, like, from: vs.map(source) });
      if (count === 4) for (let i = 0; i < n; i++) end([at(line, i), at(line, i + 1), at(others, 0)]);
      else if (count > 4) end([...line, ...others]);
      continue;
    }
    if (m === 2) {
      const line = profileLine(at3(node.rimAt, 0), node.at, at3(node.rimAt, 1), n, profile);
      const ids = [at(node.rim, 0), ...line.slice(1, -1).map(add), at(node.rim, 1)];
      node.lines = [ids, ids.toReversed()];
      continue;
    }
    // Each sector of the patch reads the face its rim point lies in
    const sectorFace = node.bev.map((_, k) => at(besideOf(node, k), 0));
    // The beveled edges the UV map runs on across: where it does so all around, the patch's middle looks as the
    // first sector's face
    const joined = node.bev.map((_, k) => runsOn(...besideOf(node, k), edgeOf(node, k)));
    const around = joined.every(Boolean);
    // Whether one of the two sectors that meet at a beveled edge reads the face. Where an edge stays beside a sector, that
    // face need not be one of the edge's own two
    const meets = (e: number, f: number): boolean => at(sectorFace, e) === f || turn(sectorFace, e + 1) === f;
    // With an odd count an edge's middle step goes on into the patch, and looks there as one of these two sectors' faces
    const midway = node.bev.map((_, e) => (joined[e] ? at(sectorFace, e) : firstOf([at(sectorFace, e), turn(sectorFace, e + 1)])));
    // Each beveled edge looks as the first of the two faces beside it. The patch looks as the first of these faces
    // that it covers enough of, seen square to the face; where it covers none of them, as the leading edge's
    const fromEdges = (): number => {
      const edgeFace = node.bev.map((_, k) => firstOf(besideOf(node, k).filter((f) => f >= 0)));
      const covered = edgeFace.filter((f) => areaOn(me, f, node.rimAt) >= COVERED);
      return covered.length ? firstOf(covered) : at(edgeFace, node.lead);
    };
    const best = around ? at(sectorFace, 0) : fromEdges();
    // A corner beyond the face that is read reads its own face instead, where the map runs on between the two: across
    // the edge between them, or all around the vertex
    const reaches = (read: number, own: number): boolean => read !== own && (around || joined.some((is, e) => is && meets(e, read) && meets(e, own)));
    if (n === 1) {
      // One face for the corner: it reads the face it looks as, or each rim point its own face where the map runs on all around
      node.lines = node.rim.map((r, k) => [r, turn(node.rim, k + 1)]);
      patches.push({ vs: node.rim, like: best, from: sectorFace.map((own) => ({ face: around ? own : best })) });
      continue;
    }
    const shape = shapeOf(node);
    // An edge that stays keeps the strips from meeting at one point, even flat in its face: such a corner has a patch as any other
    const notch = profile === 0 && shape.box && node.ring.length === m;
    const round = notch ? notched(shape, n) : roundCorner(shape, n, profile);
    const borders = node.rim.map((_, k) => round.border(k));
    const made = new Map<number, number>();
    // Straight in, the borders run along the same lines to the corner's inner point: points at one place are one vertex
    const placed: [Vec3, number][] = [];
    const addOnce = (at: Vec3): number => {
      if (!notch) return add(at);
      let have = placed.find(([q]) => length(sub(q, at)) < SAME);
      if (!have) placed.push((have = [at, add(at)]));
      return have[1];
    };
    const point = (k: number, p: number, q: number): number => {
      const [s, i, j] = placeOf(m, n, k, p, q);
      if (i === 0 && j === 0) return at(node.rim, s);
      const key = (s * (n + 1) + i) * (n + 1) + j;
      const have = made.get(key) ?? addOnce(j === 0 ? at3(at2(borders, s), i) : round.inside(s, i, j));
      made.set(key, have);
      return have;
    };
    // Straight in, the points come border by border, as each is first met
    if (notch) for (let k = 0; k < m; k++) for (let j = 1; j < n; j++) point(k, j, 0);
    // Each sector makes the points that are its own, row by row: of a border the half at its rim point
    for (let k = 0; k < m; k++) for (let q = 0; q <= half; q++) for (let p = 0; p <= half; p++) {
      const [s, i, j] = placeOf(m, n, k, p, q);
      const owner = j === 0 && 2 * i > n ? (s + 1) % m : s;
      if (owner === k) point(k, p, q);
    }
    node.lines = node.rim.map((_, k) => Array.from({ length: n + 1 }, (_, i) => point(k, i, 0)));
    const splits = midway.map((f, k) => (n % 2 && f === at(sectorFace, k) ? half + 1 : half));
    // A point on the line where two faces' parts of the patch meet is read on the beveled edge between them: seen
    // from the rim point nearest to it, that is p steps towards the next one and q towards the one before
    const source = (reader: number, read: number, k: number, p: number, q: number, middle = false): UvSource => {
      const [s, i, j] = placeOf(m, n, k, p, q);
      // The middle of an even patch is as near to all: each sector reads it on its own edge
      const [sector, x, y] = 2 * i === n && 2 * j === n ? [reader, half, half] : j === 0 && 2 * i > n ? [(s + 1) % m, 0, n - i] : [s, i, j];
      const back = (sector + m - 1) % m;
      const own = at(sectorFace, sector);
      // A line divides two faces across a beveled edge, unless the map runs on there and the count is odd. The
      // corners of an odd patch's middle face know only the line towards the face it reads
      const corner = n % 2 === 1 && x === half && y === half;
      const divides = (e: number) => (n % 2 === 0 || !joined[e]) && (!corner || meets(e, best));
      const onNext = x === at(splits, sector) && divides(sector);
      const onBack = y > 0 && y === n - at(splits, back) && divides(back);
      const onto = onNext ? edgeOf(node, sector) : onBack ? edgeOf(node, back) : undefined;
      const reached = !(2 * x === n || 2 * y === n) && reaches(read, own);
      if (reached && !(middle && !around)) return { face: own, onto: corner && !middle ? onto : undefined };
      // Read where it lies, also past the read face's border: an edge that stays may run through the sector
      return { face: read, onto: reached ? undefined : onto, beyond: true };
    };
    for (let k = 0; k < m; k++) for (let q = 0; q < half; q++) for (let p = 0; p < n - half; p++) {
      const corners: [number, number][] = [[p, q], [p + 1, q], [p + 1, q + 1], [p, q + 1]];
      const read = n % 2 && p === half ? at(midway, k) : at(sectorFace, k);
      patch(corners.map(([x, y]) => point(k, x, y)), read, reading(corners, ([x, y]) => source(k, read, k, x, y)));
    }
    if (n % 2) patch(node.rim.map((_, k) => point(k, half, half)), best, node.rim.map((_, k) => source(k, best, k, half, half, true)));
  }
  making = undefined;

  // The faces: those no beveled vertex touches, the patches, the strips in edge order, then the others made anew
  const touched = new Uint8Array(me.faceCount);
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    if (vs.some((v) => isNode[v])) touched[f] = 1;
    else face(vs.map((v) => at(kept, v)), f);
  }
  for (const { vs, like, from } of patches) newFaces.push(face(vs, like, from));
  for (let e = 0; e < me.edges.length / 2; e++) {
    const [a, b] = [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
    if (!chosen.has(a, b)) continue;
    const [A, B] = [lineOf(nodes, a, b), lineOf(nodes, b, a).toReversed()];
    const node = nodes.get(a);
    if (!node) continue;
    const k = node.bev.findIndex((i) => node.ring[i] === b);
    const [before, after] = besideOf(node, k);
    const split = splitOf(node, k);
    const joined = runsOn(before, after, [a, b]);
    const source = (i: number, read: number): UvSource => (joined && 2 * i !== n ? { face: 2 * i < n ? before : after, beyond: true } : { face: read, onto: i === split ? [a, b] : undefined, beyond: i !== split });
    for (let j = 0; j < n; j++) {
      const read = j < split ? before : after;
      const f = face([at(A, j), at(B, j), at(B, j + 1), at(A, j + 1)], read, reading([j, j, j + 1, j + 1], (i) => source(i, read)));
      newFaces.push(f);
      strips.push(f);
    }
  }
  const anew = (f: number) => {
    if (!touched[f]) return;
    touched[f] = 0;
    const vs = me.faceVerts(f).flatMap((v) => {
      const node = nodes.get(v);
      return node ? cornerOf(node, f) : [at(kept, v)];
    });
    // An old face's corner may lie outside it, where the rim point of a flat gap falls into another face of the gap:
    // it has the UVs of the face's map carried on, as the strips' corners have; a patch's corner stays on the border
    face(vs, f, reading(vs, () => ({ face: f, beyond: true })), true);
  };
  for (const node of nodes.values()) facesInTurn(node, nearOf.get(node.v) ?? []).forEach(anew);
  // The edges: those no beveled vertex touches, those of the new faces, then the ones without faces that got a new end
  for (let i = 0; i < me.edges.length; i += 2) {
    const [a, b] = [at(me.edges, i), at(me.edges, i + 1)];
    if (!isNode[a] && !isNode[b]) out.addEdge(at(kept, a), at(kept, b));
  }
  out.calcEdges();
  // Such an edge ends at the rim point nearest to its other end; between two beveled vertices at the two nearest each other
  const wires = new EdgeMap<[number, number]>();
  const pointsAt = (v: number): number[] => {
    const node = nodes.get(v);
    return node ? (node.bev.length === 1 ? node.on.filter((p) => p >= 0).toSorted((a, b) => a - b) : node.rim) : [at(kept, v)];
  };
  for (const [v, ends] of [...wiresOf].sort(([a], [b]) => a - b)) for (const w of ends) {
    if (wires.get(v, w)) continue;
    let [from, to, near] = [-1, -1, Infinity];
    for (const p of pointsAt(v)) for (const q of pointsAt(w)) {
      const far = length(sub(out.vert(p), out.vert(q)));
      if (far < near) [from, to, near] = [p, q, far];
    }
    out.addEdge(from, to);
    wires.set(v, w, [from, to]);
  }
  if (me.marked) {
    const before = me.edgeMarks();
    const marks = new EdgeMap<EdgeMark>();
    const line = (vs: number[], mark: EdgeMark) => vs.slice(1).forEach((v, i) => marks.set(at(vs, i), v, mark));
    // An edge that stays keeps what it has, from the new vertex it ends at; a beveled edge gives it to the two borders of its strip
    const endOf = (v: number, w: number): number => {
      const node = nodes.get(v);
      return node ? stayEnd(node, node.ring.indexOf(w)) : at(kept, v);
    };
    before.edges.ends.forEach(([a, b], e) => {
      const mark = before.values[e] ?? UNMARKED;
      const wire = wires.get(a, b);
      if (wire) return void marks.set(...wire, mark);
      if (!chosen.has(a, b)) return void marks.set(endOf(a, b), endOf(b, a), mark);
      const [A, B] = [lineOf(nodes, a, b), lineOf(nodes, b, a)];
      marks.set(at(A, 0), at(B, n), mark).set(at(A, n), at(B, 0), mark);
    });
    for (const node of nodes.values()) {
      const count = node.ring.length;
      const markOf = (i: number) => before.get(node.v, turn(node.ring, i));
      // What joins two edges of the ring is sharp or a seam as both are, and has the crease and the attributes of the first
      const joins = (vs: number[], i: number, j: number) => {
        const [a, b] = [markOf(i), markOf(j)];
        const mark = { sharp: Math.min(a?.sharp ?? 0, b?.sharp ?? 0), seam: Math.min(a?.seam ?? 0, b?.seam ?? 0), crease: a?.crease ?? 0, like: a?.like };
        if (mark.sharp || mark.seam || mark.crease || mark.like) line(vs, mark);
      };
      // So does what replaces a face's corner at the end of a single strip, and the profile a line of edges that stay
      // crosses two strips on
      if (node.bev.length === 1) node.faces.forEach((f, i) => f >= 0 && joins(cornerOf(node, f), i, i + 1));
      if (node.bev.length === 2 && count === 4 && gapOf(node, 0).length === 1) joins(at2(node.lines, 0), at(gapOf(node, 0), 0), at(gapOf(node, 1), 0));
      if (node.bev.length > 1) for (const kind of across) for (const k of joined(node, (i) => Boolean(markOf(i)?.[kind]), node.ring.indexOf(at(nearOf.get(node.v) ?? [], 0)))) {
        const vs = at2(node.lines, k);
        vs.slice(1).forEach((v, i) => marks.set(at(vs, i), v, { ...(marks.get(at(vs, i), v) ?? UNMARKED), [kind]: 1 }));
      }
    }
    out.markEdges((a, b) => marks.get(a, b));
  }
  bevelUvs(me, out, sources, madeAt, kept, new Map(), true);
  return { mesh: out, newFaces, strips };
}

/** A vertex that beveled edges end at */
interface Node {
  v: number;
  at: Vec3;
  /** The other ends of its edges, counter-clockwise seen from outside, and the face after each (-1: none) */
  ring: number[];
  faces: number[];
  /** The normal of each of these faces; of the whole face, as its corner here may lean another way */
  normals: (Vec3 | undefined)[];
  /** Where each edge ends, seen from the vertex, and where it goes, as a unit vector */
  ends: Vec3[];
  dirs: Vec3[];
  /** Which edges of the ring are beveled */
  bev: number[];
  /** Which of the beveled edges leads: the one whose faces decide what a patch here looks as */
  lead: number;
  /** Whether the way round it starts at a beveled edge with one that stays right after it */
  parts: boolean;
  /** How wide each beveled edge is asked to be, measured on its faces */
  width: number[];
  /** How far from each beveled edge its strip's border is here: on the side of the rim point before it, and after it */
  before: number[];
  after: number[];
  /** Where the rim point before each beveled edge is held on an edge that stays, seen from the vertex; none where it is not */
  held: (Vec3 | undefined)[];
  /** The rim points: rim[k] lies before beveled edge k */
  rimAt: Vec3[];
  rim: number[];
  /** The new vertices across each beveled edge, from its rim point to the next */
  lines: number[][];
  /** At an end: the new vertex on each edge of the ring */
  on: number[];
}

const at2 = <T>(list: T[][], i: number): T[] => list[i] ?? [];
const at3 = (list: Vec3[], i: number): Vec3 => list[i] ?? [0, 0, 0];
const the = <T>(list: T[], i: number): T => {
  const x = list[i];
  if (x === undefined) throw new Error('bevel: nothing at ' + i);
  return x;
};
const addTo = (p: Vec3, d: Vec3, t: number): Vec3 => add(p, scale(d, t));
const sinOf = (a: Vec3, b: Vec3): number => length(cross(a, b));

/** Adds to the list under a key */
function addIn(lists: Map<number, number[]>, key: number, x: number): void {
  const list = lists.get(key);
  if (list) list.push(x);
  else lists.set(key, [x]);
}

/** The new vertices across the edge from v to w, as v has them */
function lineOf(nodes: Map<number, Node>, v: number, w: number): number[] {
  const node = nodes.get(v);
  return node ? at2(node.lines, node.bev.findIndex((i) => node.ring[i] === w)) : [];
}

/** The faces before and after beveled edge k, as the ring goes */
function besideOf({ bev, faces }: Node, k: number): [number, number] {
  const b = at(bev, k);
  return [turn(faces, b + faces.length - 1), turn(faces, b)];
}

/** The ring's edges between beveled edge k - 1 and beveled edge k */
function gapOf({ bev, ring }: Node, k: number): number[] {
  const count = ring.length;
  const from = turn(bev, k + bev.length - 1);
  const steps = (turn(bev, k) - from + count - 1) % count;
  return Array.from({ length: bev.length === 1 ? count - 1 : steps }, (_, i) => (from + 1 + i) % count);
}

/** Where the rim points of a vertex are */
function rimPoints(me: MeshData, node: Node, part?: number): Vec3[] {
  const { at: v, ends, dirs, bev } = node;
  const count = dirs.length;
  if (bev.length === 1) {
    // An end: on the edges beside the beveled one, in percent that part of the way along them
    const [b = 0] = bev;
    if (part !== undefined) return [b + count - 1, b + 1].map((i) => addTo(v, turn(ends, i), part));
    // By width no farther than those edges reach. One that runs straight on, though, has no such point: there the end
    // lies in the face, beside both edges. Where it all but does, the point lies where that edge and the line beside the
    // beveled one come nearest, on the one that comes first around the vertex
    const d = turn(dirs, b);
    const end = (i: number, n: Vec3 | undefined, w: number, side: number): Vec3 => {
      const e = turn(dirs, i);
      const reach = length(turn(ends, i));
      if (dot(d, e) > Math.cos(ROOM)) return alongEdge(node, side > 0 ? i : b, w);
      if (n && nearlyStraight(d, e, ROOM)) return besideLine(turn(ends, side > 0 ? b : i), turn(ends, side > 0 ? i : b), w, n);
      // A face that turns inwards here has no such point on its edge, and the vertex stays
      const inwards = n && side * dot(cross(d, e), n) < 0;
      if (!n || !nearlyStraight(d, e, SLIGHT)) return scale(e, inwards ? 0 : Math.min(w / sinOf(d, e), reach));
      const [p, q] = nearest(scale(normalize(cross(n, d)), side * w), d, [0, 0, 0], e);
      const far = dot(q, e);
      return far > 0 && far < reach ? (side > 0 ? p : q) : scale(e, far > 0 ? reach : 0);
    };
    return [end(b + count - 1, normalAfter(node, b + count - 1), at(node.before, 0), -1), end(b + 1, normalAfter(node, b), at(node.after, 0), 1)].map((p) => add(v, p));
  }
  return bev.map((b, k) => {
    const a = turn(bev, k + bev.length - 1);
    const slants = part === undefined ? undefined : [slantOf(me, node, a, a, part), slantOf(me, node, b, b + count - 1, part)] as const;
    return add(v, node.held[k] ?? between(node, a, b, turn(node.after, k + bev.length - 1), at(node.before, k), slants));
  });
}

/** The normal of the face after edge i of the ring; none on the open side of a border */
const normalAfter = ({ normals }: Node, i: number): Vec3 | undefined => normals[i % normals.length];

/** The normal of the corner between edge i of the ring and the next, seen from inside the angle between the two */
function cornerNormal({ dirs }: Node, i: number): Vec3 {
  return normalize(cross(turn(dirs, i), turn(dirs, i + 1)));
}

/** Whether the face after edge i of the ring turns inwards at the vertex */
function turnsInwards(node: Node, i: number): boolean {
  const n = normalAfter(node, i);
  return n !== undefined && dot(cornerNormal(node, i), n) < 0;
}

/** Whether two edges at a vertex run on from each other, but for a turn of up to `room` radians */
const nearlyStraight = (d: Vec3, e: Vec3, room: number): boolean => dot(d, e) < -Math.cos(room);

/**
 * The point beside a line that bends by next to nothing at the vertex, from the end of the edge d to that of e: square to
 * the straight line between the two ends, in the plane with normal n, and w from both edges where the bend lies in it
 */
function besideLine(d: Vec3, e: Vec3, w: number, n: Vec3): Vec3 {
  return scale(normalize(cross(n, sub(d, e))), w / Math.cos((Math.PI - angle(d, e)) / 2));
}

/** Where the line through p along d and the one through q along e come nearest: the point of each; of parallel ones p and q */
function nearest(p: Vec3, d: Vec3, q: Vec3, e: Vec3): [Vec3, Vec3] {
  const r = sub(p, q);
  const [B, D, E] = [dot(d, e), dot(d, r), dot(e, r)];
  const den = 1 - B * B;
  return den < 1e-12 ? [p, q] : [addTo(p, d, (B * E - D) / den), addTo(q, e, (E - B * D) / den)];
}

/** Whether the corner of face f at its vertex v turns inwards */
function cornerInwards(me: MeshData, f: number, v: number): boolean {
  const vs = me.faceVerts(f);
  const i = vs.indexOf(v);
  const [back, here, next] = [me.vert(turn(vs, i + vs.length - 1)), me.vert(v), me.vert(turn(vs, i + 1))];
  return dot(cross(sub(next, here), sub(back, here)), me.faceNormal(f)) < 0;
}

/** A line, seen from the vertex: a point on it and its direction */
type Line = [Vec3, Vec3];

/**
 * In percent, the border of the strip along beveled edge b of the ring in the face after edge f, b itself or the one before:
 * from the point that part of the way along the face's other edge here to the one as far along its edge at b's other end
 */
function slantOf(me: MeshData, { v, at: here, ring, faces, ends }: Node, b: number, f: number, part: number): Line {
  const vs = me.faceVerts(turn(faces, f));
  const far = turn(ring, b);
  const j = vs.indexOf(far);
  const next = turn(vs, j + 1) === v ? turn(vs, j + vs.length - 1) : turn(vs, j + 1);
  const start = scale(turn(ends, f === b ? f + 1 : f), part);
  const stop = addTo(sub(me.vert(far), here), sub(me.vert(next), me.vert(far)), part);
  return [start, normalize(sub(stop, start))];
}

/** The point w along edge i of the ring, seen from the vertex, or just before the edge's end where it is shorter */
function alongEdge({ ends, dirs }: Node, i: number, w: number): Vec3 {
  const reach = length(turn(ends, i));
  return scale(turn(dirs, i), w > reach ? reach - SHORT : w);
}

/**
 * How far past a face's second edge a point may fall and still count as in it, in radians: Blender takes 1.98 degrees,
 * not 2.03. An edge runs straight on from another up to the same angle: 1.99 degrees, not 2
 */
const ROOM = Math.PI / 90;
/**
 * Within what of straight on, in radians, a line that bends has no plane of its own beside a face it lies on, and up to
 * which bend a face counts as going on with a flat one near it: Blender changes at 10 degrees, between 9.99 and 10.03
 */
const SLIGHT = Math.PI / 18;
/** Two lines meet where the box spanned by their edges and the way from one to the other holds no more than this: measured */
const MEETING = 1e-6;
/** Within how many radians of straight on from a beveled edge no point slides along an edge that stays: measured, between 174.268 and 174.272 degrees */
const OFF_STRAIGHT = 0.1;
/** How far before the end of an edge a point stops that lies as far along it as the bevel is wide: measured, whatever the edge's length */
const SHORT = 5e-5;
/** From which cosine between their normals on two faces count as one plane: Blender's answer changes at 0.8102 degrees */
const LEVEL = 0.9999;
/**
 * What a clamped bevel leaves of an edge it would use up, as a part of the width: a few steps of the 32-bit numbers the
 * points are kept in, so that the face left between two strips keeps a direction for smooth normals (Blender's keeps one step)
 */
const SLIVER = 2 ** -22;
/** The area of a face that a patch has to cover, seen square to it, to look as that face: measured, whatever the mesh's size */
const COVERED = 1e-4;
/** Up to which difference the widths at a corner are even: measured, with widths of 0.05 to 0.4 alike */
const ALIKE = 1e-6;
/** How near two points of a corner are one: our own choice, far under any width that shows */
const SAME = 1e-7;
/** The sine of half the angle between two faces below which they are one plane for a bevel measured by its depth: our own choice */
const FLAT = 1e-6;
/** The cosine between the normals of two faces above which they stand wider than a right angle: room for rounding, our own */
const SQUARE = 1e-6;

/** Whether edge i of the ring has a face on both sides and the two are one plane */
function level(node: Node, i: number): boolean {
  const [n, m] = [normalAfter(node, i + node.normals.length - 1), normalAfter(node, i)];
  return n !== undefined && m !== undefined && dot(n, m) > LEVEL;
}

/**
 * The edge before beveled edge k that the rim point slides on: the only one that stays there, or the only one whose two
 * faces are not one plane. Seen along the vertex's normal, it has to lie less than half a turn after the beveled edge
 * before it and before the one after it, and in space not nearly straight on from either
 */
function railOf(node: Node, k: number): number | undefined {
  const { bev, dirs, normals } = node;
  const gap = gapOf(node, k);
  const [i, another] = gap.length > 1 ? gap.filter((e) => !level(node, e)) : gap;
  if (i === undefined || another !== undefined) return undefined;
  // Which way the surface faces at the vertex: its faces' normals by their angles there
  const up = normals.reduce<Vec3>((sum, n, j) => (n ? add(sum, scale(n, angle(turn(dirs, j), turn(dirs, j + 1)))) : sum), [0, 0, 0]);
  const [before, rail, after] = [turn(dirs, turn(bev, k + bev.length - 1)), turn(dirs, i), turn(dirs, at(bev, k))];
  const fits = (d: Vec3, e: Vec3) => !nearlyStraight(d, e, OFF_STRAIGHT) && dot(cross(d, e), up) > 0;
  return fits(before, rail) && fits(rail, after) ? i : undefined;
}

/**
 * Where the strips of two beveled edges, a and b of the ring, meet on the faces between them, seen from the vertex; wa and wb
 * are the widths there. Three things decide: whether the two edges run on from each other, whether the faces are one plane,
 * and, where they are not, which face the point falls into. slants: the two borders where they do not run beside the edges
 */
function between(node: Node, a: number, b: number, wa: number, wb: number, slants?: readonly [Line, Line]): Vec3 {
  const { ends, dirs } = node;
  const count = dirs.length;
  const [da, db] = [turn(dirs, a), turn(dirs, b)];
  if (dot(da, db) > Math.cos(ROOM)) return alongEdge(node, b, wb);
  // The faces from a round to b
  const across = Array.from({ length: (b - a + count) % count }, (_, i) => a + i);
  const normals = across.map((i) => normalAfter(node, i));
  const first = normals[0] ?? UP;
  const goesOn = across.map((i) => i !== a && level(node, i));
  const flat = goesOn.every((is, i) => is || i === 0);
  if (nearlyStraight(da, db, ROOM)) return besideLine(turn(ends, a), turn(ends, b), Math.max(wa, wb), flat ? first : normals.reduce<Vec3>((sum, n) => add(sum, n ?? [0, 0, 0]), [0, 0, 0]));
  // The two borders, each beside its edge in a plane with this normal
  const borders = (na: Vec3, nb: Vec3) => slants ? nearest(...slants[0], ...slants[1]) : nearest(scale(normalize(cross(na, da)), wa), da, scale(normalize(cross(db, nb)), wb), db);
  if (flat) {
    // One plane: the first face's where the edges bend but slightly, else their own, seen from the side the face is seen from
    const own = cross(da, db);
    const plane = nearlyStraight(da, db, SLIGHT) ? first : normalize(scale(own, dot(own, first) < 0 ? -1 : 1));
    return borders(plane, plane)[0];
  }
  // Else each border lies in the plane of its two edges, on the face's side, and the point is halfway between them unless they meet
  const seen = (i: number) => scale(cornerNormal(node, i), turnsInwards(node, i) ? -1 : 1);
  const [p, q] = borders(seen(a), seen(b + count - 1));
  const meet = Math.abs(dot(sub(p, q), cross(turn(ends, a), turn(ends, b)))) < MEETING;
  const m = meet ? p : scale(add(p, q), 0.5);
  // It moves square onto the first face it falls into. Where some of the faces are one plane, though, only a face
  // that stands off from the last of those takes it
  const plane = normals[goesOn.lastIndexOf(true)];
  for (const [i, n] of normals.entries()) {
    if (!n || (plane && dot(n, plane) > Math.cos(SLIGHT))) continue;
    const [d, e] = [turn(dirs, a + i), turn(dirs, a + i + 1)];
    const on = sub(m, scale(n, dot(m, n)));
    // Angles in space, not in the face's plane: where the face is bent, its edges here stand off that
    const turnTo = (to: Vec3) => (dot(cross(d, to), n) < 0 ? 2 * Math.PI - angle(d, to) : angle(d, to));
    if (turnTo(on) <= turnTo(e) + ROOM) return on;
  }
  return m;
}

/** What the new face in place of an old face's corner at a beveled vertex runs through, in the face's direction */
function cornerOf(node: Node, f: number): number[] {
  const { bev, ring, faces } = node;
  const count = ring.length;
  const i = faces.indexOf(f);
  if (bev.length === 1) {
    const [b = 0] = bev;
    // The face across from the end of an edge has its profile where the vertex has three edges, else the points on its two edges
    if (count === 3 && (i + 1) % count !== b && i !== b) return at2(node.lines, 0);
    return i === b ? [at(node.on, (i + 1) % count)] : (i + 1) % count === b ? [at(node.on, i)] : [at(node.on, (i + 1) % count), at(node.on, i)];
  }
  // The rim point of the gap the face lies in: before the first beveled edge from the face on
  for (let step = 1; step <= count; step++) {
    const k = bev.indexOf((i + step) % count);
    if (k >= 0) return [at(node.rim, k)];
  }
  return [];
}

/**
 * The widest bevel that fits: in each face, the borders of the strips take of each edge, at each of its ends, what the
 * width w of the edge beside and its own width o come to along it, w / sin + o / tan of the face's angle there. No
 * edge may be used up beyond its length: Blender is measured to stop at just that. share: an edge's width for 1 asked
 */
function widest(me: MeshData, isNode: Uint8Array, share: (a: number, b: number) => number): number {
  let most = Infinity;
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    if (!vs.some((v) => isNode[v])) continue;
    const co = vs.map((v) => me.vert(v));
    const widths = vs.map((v, i) => share(v, turn(vs, i + 1)));
    vs.forEach((_, i) => {
      const [own, back, next] = [at(widths, i), turn(widths, i + vs.length - 1), turn(widths, i + 1)];
      if (!own && !back && !next) return;
      const [p, a, b, q] = [turn(co, i + vs.length - 1), at3(co, i), turn(co, i + 1), turn(co, i + 2)];
      const taken = (beside: number, from: Vec3, along: Vec3, other: Vec3): number => {
        const [d, e] = [normalize(sub(along, from)), normalize(sub(other, from))];
        const sin = length(cross(d, e));
        return sin > FLAT ? (beside + own * dot(d, e)) / sin : 0;
      };
      const rate = taken(back, a, b, p) + taken(next, b, a, q);
      if (rate > FLAT) most = Math.min(most, length(sub(b, a)) / rate);
    });
  }
  return most;
}

/** The new vertex that edge i of the ring, one that stays, ends at */
function stayEnd(node: Node, i: number): number {
  const { bev, ring } = node;
  if (bev.length === 1) return at(node.on, i);
  for (let step = 1; step <= ring.length; step++) {
    const k = bev.indexOf((i + step) % ring.length);
    if (k >= 0) return at(node.rim, k);
  }
  return -1;
}

/**
 * The beveled edges at a vertex whose strips' ends take a mark, so that the marked edges that meet there stay joined:
 * the unmarked ones between one marked edge and the next, counter-clockwise, where two or more are marked. Blender
 * leaves out the stretch after a marked edge that stays, when that edge lies between the last strip and the first rim
 * point and that strip is marked too; not, though, when the vertex's first edge lies there as well
 */
function joined(node: Node, marked: (i: number) => boolean, firstEdge: number): number[] {
  const { bev, ring } = node;
  const count = ring.length;
  const from = at(bev, 0);
  const is = Array.from({ length: count }, (_, j) => marked(from + j));
  if (is.filter(Boolean).length < 2) return [];
  const last = (at(bev, bev.length - 1) - from + count) % count;
  const spared = (firstEdge - from + count) % count > last;
  const found: number[] = [];
  for (let j = 0; j < count; j++) {
    if (!is[j] || (j > last && is[last] && !spared)) continue;
    for (let i = (j + 1) % count; !is[i]; i = (i + 1) % count) {
      const k = bev.indexOf((from + i) % count);
      if (k >= 0) found.push(k);
    }
  }
  return found;
}

/**
 * A corner like a box's, without edges that stay, whose profiles go straight in: all runs along the three lines from
 * the rim points to the point they meet at, so a point inside lies on its rim point's line, as far along as the
 * farther of its two steps
 */
function notched({ v, rim }: CornerShape, n: number): RoundCorner {
  const center = scale(sub(rim.reduce((a, b) => add(a, b)), v), 0.5);
  const onLeg = (k: number, step: number): Vec3 => addTo(turn(rim, k), sub(center, turn(rim, k)), legAt(step, n));
  return {
    border: (k) => Array.from({ length: n + 1 }, (_, j) => (j > n - j ? onLeg(k + 1, n - j) : onLeg(k, j))),
    inside: (k, p, q) => onLeg(k, Math.max(p, q))
  };
}

/**
 * The shape of the corner at a vertex of three or more beveled edges. For a box's, the widths on the side of the rim point before
 * each edge have to be even; those on the other side do not count. Blender does not give it on a border, nor where `parts` holds
 */
function shapeOf(node: Node): CornerShape {
  const { bev, dirs } = node;
  // How far the faces turn at each edge of the ring, by the way they turn; none on a border
  const turns = dirs.map((d, i) => {
    const [n, m] = [normalAfter(node, i + dirs.length - 1), normalAfter(node, i)];
    return n && m ? (Math.sign(dot(cross(n, m), d)) * angle(n, m) * 180) / Math.PI : undefined;
  });
  const even = node.before.every((w) => Math.abs(w - at(node.before, 0)) < ALIKE);
  return {
    v: node.at,
    edges: bev.map((b) => turn(dirs, b)),
    normals: node.normals.filter((n) => n !== undefined),
    rim: node.rimAt,
    box: bev.length === 3 && even && !node.parts && turns.every((a) => a !== undefined) && boxLike(turns),
    across: bev.map((_, k) => gapOf(node, k).length > 0)
  };
}

/** How much more a width is held to the width of the same side at the edge's other end than to the width asked */
const EVEN = 25;

/**
 * Where a rim point slides along an edge that stays between two beveled ones, its place gives both widths
 * there, and the widths of a mesh are the least squares answer: each as asked, and EVEN times as much the same as
 * on the same side at the edge's other end. A width that no sliding point holds gives way by itself.
 * The sliding points hang together by twos at most, so each chain or ring of them is solved in one pass.
 */
function settle(nodes: Map<number, Node>): void {
  // A sliding point: the widths it gives are its distance along the edge times the sine to each beveled edge
  interface Slider { node: Node; k: number; along: Vec3; sines: [number, number]; asked: [number, number]; to: [number, number]; other: [number, number] }
  const sliders: Slider[] = [];
  const idOf = new Map<Node, number[]>();
  for (const node of nodes.values()) {
    if (node.bev.length < 2) continue;
    const ids = node.bev.map((b, k) => {
      const rail = railOf(node, k);
      if (rail === undefined) return -1;
      const along = turn(node.dirs, rail);
      const a = turn(node.bev, k + node.bev.length - 1);
      const asked: [number, number] = [turn(node.width, k + node.bev.length - 1), at(node.width, k)];
      sliders.push({ node, k, along, sines: [sinOf(turn(node.dirs, a), along), sinOf(along, turn(node.dirs, b))], asked, to: [-1, -1], other: [0, 0] });
      return sliders.length - 1;
    });
    idOf.set(node, ids);
  }
  if (!sliders.length) return;
  // The width across from each of a slider's two: side 0 is the one after the beveled edge before the point, at the
  // other end it is the one before that edge, held by the slider there if there is one
  const partner = (node: Node, k: number, side: 0 | 1): { node: Node; k: number } | undefined => {
    const far = nodes.get(turn(node.ring, at(node.bev, k)));
    const kk = far?.bev.findIndex((i) => far.ring[i] === node.v) ?? -1;
    return far && kk >= 0 ? { node: far, k: side === 0 ? kk : (kk + 1) % far.bev.length } : undefined;
  };
  sliders.forEach((x) => {
    const m = x.node.bev.length;
    for (const side of [0, 1] as const) {
      const far = partner(x.node, side === 0 ? (x.k + m - 1) % m : x.k, side);
      const there = far ? (idOf.get(far.node)?.[far.k] ?? -1) : -1;
      x.to[side] = there;
      if (there >= 0) x.other[side] = at(the(sliders, there).sines, 1 - side);
    }
  });
  // One row per slider: its own two widths as asked, and each either against a free width or against a slider's
  const free = EVEN / (EVEN + 1);
  const diag = sliders.map((x) => x.sines.reduce((sum, sine, side) => sum + sine * sine * (1 + (at(x.to, side) >= 0 ? EVEN : free)), 0));
  const right = sliders.map((x) => x.sines.reduce((sum, sine, side) => sum + sine * at(x.asked, side) * (1 + (at(x.to, side) >= 0 ? 0 : free)), 0));
  const link = (x: Slider, side: number) => -EVEN * at(x.sines, side) * at(x.other, side);
  const t = new Float64Array(sliders.length);
  const seen = new Uint8Array(sliders.length);
  for (let start = 0; start < sliders.length; start++) {
    if (seen[start]) continue;
    // Back along side 0 to the chain's end, or once round the ring
    let head = start;
    for (let back = at(the(sliders, head).to, 0); back >= 0 && back !== start; back = at(the(sliders, head).to, 0)) head = back;
    const chain: number[] = [];
    for (let j = head; j >= 0 && !seen[j]; j = at(the(sliders, j).to, 1)) {
      seen[j] = 1;
      chain.push(j);
    }
    const ring = at(the(sliders, head).to, 0) >= 0;
    const d = chain.map((j) => at(diag, j));
    const up = chain.map((j) => link(the(sliders, j), 1));
    const b = chain.map((j) => at(right, j));
    const answer = ring && chain.length > 2 ? solveRing(d, up, b) : solveChain(d, ring ? [at(up, 0) + at(up, 1)] : up.slice(0, -1), b);
    chain.forEach((j, i) => (t[j] = at(answer, i)));
  }
  sliders.forEach((x, id) => {
    const m = x.node.bev.length;
    x.node.held[x.k] = scale(x.along, at(t, id));
    x.node.after[(x.k + m - 1) % m] = at(x.sines, 0) * at(t, id);
    x.node.before[x.k] = at(x.sines, 1) * at(t, id);
  });
  // The free widths across from a slider's
  sliders.forEach((x, id) => {
    const m = x.node.bev.length;
    for (const side of [0, 1] as const) {
      if (at(x.to, side) >= 0) continue;
      const far = partner(x.node, side === 0 ? (x.k + m - 1) % m : x.k, side);
      if (!far) continue;
      const width = (at(x.asked, side) + EVEN * at(x.sines, side) * at(t, id)) / (EVEN + 1);
      if (side === 0) far.node.before[far.k] = width;
      else far.node.after[(far.k + far.node.bev.length - 1) % far.node.bev.length] = width;
    }
  });
}

/** Solves a symmetric system with one neighbour on each side: d on the diagonal, up[i] between rows i and i + 1 */
function solveChain(d: number[], up: number[], b: number[]): number[] {
  const n = d.length;
  const [c, x] = [Array.from({ length: n }, () => 0), Array.from({ length: n }, () => 0)];
  let pivot = at(d, 0);
  x[0] = at(b, 0) / pivot;
  for (let i = 1; i < n; i++) {
    c[i - 1] = at(up, i - 1) / pivot;
    pivot = at(d, i) - at(up, i - 1) * at(c, i - 1);
    x[i] = (at(b, i) - at(up, i - 1) * at(x, i - 1)) / pivot;
  }
  for (let i = n - 2; i >= 0; i--) x[i] = at(x, i) - at(c, i) * at(x, i + 1);
  return x;
}

/** The same for a ring: up[n - 1] lies between the last row and the first */
function solveRing(d: number[], up: number[], b: number[]): number[] {
  // The ring is a chain with one more link: solve the chain twice and join the answers (Sherman and Morrison)
  const n = d.length;
  const corner = at(up, n - 1);
  const gamma = -at(d, 0);
  const dd = d.map((v, i) => (i === 0 ? v - gamma : i === n - 1 ? v - (corner * corner) / gamma : v));
  const y = solveChain(dd, up.slice(0, -1), b);
  const u = Array.from({ length: n }, () => 0);
  u[0] = gamma;
  u[n - 1] = corner;
  const z = solveChain(dd, up.slice(0, -1), u);
  const factor = (at(y, 0) + (corner * at(y, n - 1)) / gamma) / (1 + at(z, 0) + (corner * at(z, n - 1)) / gamma);
  return y.map((v, i) => v - factor * at(z, i));
}
