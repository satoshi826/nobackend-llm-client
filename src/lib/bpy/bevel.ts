// Blender's bevel of edges (the Bevel modifier and bmesh.ops.bevel), with up to 16 segments (12 at corners like a box's).
// Each vertex of a beveled edge is replaced by points where the edges' offset lines meet on its faces; each beveled edge by
// a strip of quads across the profile, a quarter circle of `segments` steps; a corner of three beveled edges or more by a
// patch, and the end of a single one by a flat face. Edges without a face on both sides stay as they are. The offset is the
// distance from the edge to the strip's border on each face (offset_type OFFSET). The shape, normals and UVs are Blender's
// for faces with up-to-date normals, but for the UVs of a corner or an end whose faces lie apart in the UV map in part, and
// of an odd corner's inner points where several of its faces lie in one plane, which are a little off
import { boxLike, legAt, placeOf, profileLine, roundCorner, turn, type CornerShape, type RoundCorner } from './bevel-corner';
import { hardenNormals } from './bevel-harden';
import { bevelUvs, facesInOrder, mapJoined, type UvSource } from './bevel-uv';
import { bevelVertices, ringOf } from './bevel-vertex';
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
  // Around each vertex of a beveled edge: its edges in the mesh's order, and its faces
  const nearOf = new Map<number, number[]>();
  const facesOf = new Map<number, number[]>();
  for (let i = 0; i < me.edges.length; i++) {
    const v = at(me.edges, i);
    if (isNode[v]) nearOf.set(v, [...(nearOf.get(v) ?? []), at(me.edges, i ^ 1)]);
  }
  for (let f = 0; f < me.faceCount; f++) for (const v of me.faceVerts(f)) if (isNode[v]) facesOf.set(v, [...(facesOf.get(v) ?? []), f]);
  const nodes = new Map<number, Node>();
  for (let v = 0; v < me.vertCount; v++) {
    if (!isNode[v]) continue;
    const { ring, faces } = ringOf(me, v, facesOf.get(v) ?? [], nearOf.get(v) ?? []);
    const dirs = ring.map((w) => normalize(sub(P(w), P(v))));
    const near = nearOf.get(v) ?? [];
    const inRing = ring.flatMap((w, i) => (chosen.has(v, w) ? [i] : []));
    // The first rim point lies after the first beveled edge in the mesh's edge order; before it, where the edge
    // before it is beveled too and comes later in that order than the edge after it. On a border the fan of faces
    // has a start of its own: after the first beveled edge from there
    const lead = ring.indexOf(near.find((w) => chosen.has(v, w)) ?? -1);
    const k = inRing.indexOf(lead);
    const [back, next] = [turn(ring, lead + ring.length - 1), turn(ring, lead + 1)];
    const first = faces.includes(-1) ? 1 : chosen.has(v, back) && near.indexOf(next) < near.indexOf(back) ? k : k + 1;
    const bev = inRing.map((_, i) => turn(inRing, first + i));
    const width = bev.map((b) => widthOn(turn(faces, b + ring.length - 1), turn(faces, b)));
    const node: Node = { v, at: P(v), ring, faces, dirs, bev, width, before: [...width], after: [...width], slides: [], rim: [], rimAt: [], lines: [], on: [] };
    nodes.set(v, node);
    if (kind !== 'PERCENT') continue;
    // In percent a strip's border starts that far along the edge beside it, at each end and on each side by itself.
    // A single edge that stays between two beveled ones has the point both borders start at. Where the faces beside
    // the two beveled edges, on the side of the edges that stay, stand at a right angle or less, Blender leaves
    // the point at the vertex; not one that may slide
    const count = ring.length;
    const along = (i: number) => (asked / 100) * length(sub(P(turn(ring, i)), P(v)));
    node.before = bev.map((b) => along(b + count - 1) * sinOf(turn(dirs, b), turn(dirs, b + count - 1)));
    node.after = bev.map((b) => along(b + 1) * sinOf(turn(dirs, b), turn(dirs, b + 1)));
    if (bev.length > 1) bev.forEach((b, k) => {
      const gap = gapOf(node, k);
      if (!gap.length) return;
      const a = turn(bev, k + bev.length - 1);
      const single = gap.length === 1;
      if ((single && slide) || dot(faceNormal(node, a), faceNormal(node, b + count - 1)) > SQUARE) {
        if (single) node.slides[k] = along(at(gap, 0));
        return;
      }
      node.slides[k] = node.before[k] = node.after[(k + bev.length - 1) % bev.length] = 0;
    });
  }
  if (slide && kind !== 'PERCENT') settle(nodes);

  const out = new MeshData();
  const kept: number[] = [];
  for (let v = 0; v < me.vertCount; v++) if (!isNode[v]) {
    kept[v] = out.vertCount;
    out.keepVert(me, v);
  }
  // Each new vertex belongs to the beveled vertex it is made at
  const madeAt = new Map<number, Node>();
  let making: Node | undefined;
  const add = (p: Vec3): number => {
    out.addVert(...f32v<Vec3>([...p]));
    if (making) madeAt.set(out.vertCount - 1, making);
    return out.vertCount - 1;
  };
  const newFaces: number[] = [];
  const strips: number[] = [];
  // What each corner of each new face reads its UVs from, and the face a new face looks as
  const sources: UvSource[][] = [];
  const face = (vs: number[], like: number, from?: UvSource[]): number => {
    out.addFace(vs, me.sharpFace[like], !from || material < 0 ? me.materialIndex[like] : material);
    sources.push(from ?? vs.map((): UvSource => ({ face: like })));
    return out.faceCount - 1;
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
    if (keep.length >= 3) patches.push({ vs: keep.map((i) => at(vs, i)), like, from: keep.map((i) => from[i] ?? { face: like }) });
  };
  for (const node of nodes.values()) {
    making = node;
    const m = node.bev.length;
    node.rimAt = rimPoints(me, node, kind === 'PERCENT' ? asked / 100 : undefined);
    node.rim = node.rimAt.map(add);
    if (m === 1) {
      // An end: with more than three edges every other edge has a point
      const [b = 0] = node.bev;
      const count = node.ring.length;
      node.on[(b + count - 1) % count] = at(node.rim, 0);
      node.on[(b + 1) % count] = at(node.rim, 1);
      // The other edges: as wide as the bevel; in percent as far as the point on the edge before
      const far = kind === 'PERCENT' ? at(node.before, 0) / sinOf(turn(node.dirs, b), turn(node.dirs, b + count - 1)) : at(node.width, 0);
      for (let i = 2; i < count - 1; i++) node.on[(b + i) % count] = add(addTo(node.at, turn(node.dirs, b + i), far));
      const line = [at(node.rim, 0), ...profileLine(at3(node.rimAt, 0), node.at, at3(node.rimAt, 1), n, profile).slice(1, -1).map(add), at(node.rim, 1)];
      node.lines = [line];
      // The face at the end: with one more point a fan of triangles from it, with more a single face
      const others = Array.from({ length: count - 3 }, (_, i) => at(node.on, (b + 2 + i) % count));
      // Where the map does not run on across the edge, the end looks as the first of all the faces at the vertex
      const like = runsOn(...besideOf(node, 0), edgeOf(node, 0)) ? middleOf(node, 0) : firstOf(node.faces.filter((f) => f >= 0));
      const end = (vs: number[]) => patches.push({ vs, like, from: vs.map(() => ({ face: like })) });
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
    // A small triangle at a corner of three edges does not look as its third sector's face: measured in Blender on
    // box corners, whose triangle's sides are then under 0.02 whatever the box's size
    const small = n === 1 && m === 3 && Math.min(...node.rimAt.map((p, k) => Math.hypot(...sub(p, turn(node.rimAt, k + 1))))) < SMALL_CORNER;
    const best = around ? at(sectorFace, 0) : firstOf(small ? sectorFace.slice(0, 2) : sectorFace);
    // A corner beyond the face that is read reads its own face instead, where the map runs on between the two
    const reaches = (read: number, own: number): boolean => read !== own && joined.some((is, e) => is && besideOf(node, e).includes(read) && besideOf(node, e).includes(own));
    if (n === 1) {
      // One face for the corner: it reads the face it looks as, or each rim point its own face where the map runs on all around
      node.lines = node.rim.map((r, k) => [r, turn(node.rim, k + 1)]);
      patches.push({ vs: node.rim, like: best, from: sectorFace.map((own) => ({ face: around ? own : best })) });
      continue;
    }
    const shape = shapeOf(node, me);
    const notch = profile === 0 && boxLike(shape);
    const round = notch ? notched(shape, n) : roundCorner(shape, n, profile);
    const borders = node.rim.map((_, k) => round.border(k));
    const made = new Map<number, number>();
    // Straight in, the borders run along the same lines to the corner's inner point: points at one place are one vertex
    const placed: [Vec3, number][] = [];
    const addOnce = (at: Vec3): number => {
      const have = notch ? placed.find(([q]) => length(sub(q, at)) < SAME) : undefined;
      if (have) return have[1];
      placed.push([at, add(at)]);
      return out.vertCount - 1;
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
    const splits = node.bev.map((_, k) => splitOf(node, k));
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
      const divides = (e: number) => (n % 2 === 0 || !joined[e]) && (!corner || besideOf(node, e).includes(best));
      const onNext = x === at(splits, sector) && divides(sector);
      const onBack = y > 0 && y === n - at(splits, back) && divides(back);
      const onto = onNext ? edgeOf(node, sector) : onBack ? edgeOf(node, back) : undefined;
      if (!(2 * x === n || 2 * y === n) && reaches(read, own)) return { face: middle && !around ? read : own, onto: corner && !middle ? onto : undefined };
      return { face: read, onto };
    };
    for (let k = 0; k < m; k++) for (let q = 0; q < half; q++) for (let p = 0; p < n - half; p++) {
      const corners: [number, number][] = [[p, q], [p + 1, q], [p + 1, q + 1], [p, q + 1]];
      // With an odd count the steps in the middle of the edge's profile go on into the patch
      const read = n % 2 && p === half ? middleOf(node, k) : at(sectorFace, k);
      patch(corners.map(([x, y]) => point(k, x, y)), read, corners.map(([x, y]) => source(k, read, k, x, y)));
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
    const source = (i: number, read: number): UvSource => (joined && 2 * i !== n ? { face: 2 * i < n ? before : after } : { face: read, onto: i === split ? [a, b] : undefined });
    for (let j = 0; j < n; j++) {
      const read = j < split ? before : after;
      const f = face([at(A, j), at(B, j), at(B, j + 1), at(A, j + 1)], read, [source(j, read), source(j, read), source(j + 1, read), source(j + 1, read)]);
      newFaces.push(f);
      strips.push(f);
    }
  }
  const anew = (f: number) => {
    if (f < 0 || !touched[f]) return;
    touched[f] = 0;
    face(me.faceVerts(f).flatMap((v) => {
      const node = nodes.get(v);
      return node ? cornerOf(node, f) : [at(kept, v)];
    }), f);
  };
  // Around a vertex Blender goes by the edge each face leaves it along, in the mesh's edge order, from the edge that
  // the last face on the vertex's first edge leaves along
  for (const node of nodes.values()) {
    const near = nearOf.get(node.v) ?? [];
    const leaving = new Map(node.faces.flatMap((f, i) => (f < 0 ? [] : [[turn(node.ring, i), f] as const])));
    const first = Math.max(...node.faces.filter((f, i) => f >= 0 && [turn(node.ring, i), turn(node.ring, i + 1)].includes(at(near, 0))));
    const from = near.indexOf(turn(node.ring, node.faces.indexOf(first)));
    for (let i = 0; i < near.length; i++) anew(leaving.get(at(near, (from + i) % near.length)) ?? -1);
  }
  out.calcEdges();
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
      if (!chosen.has(a, b)) return void marks.set(endOf(a, b), endOf(b, a), mark);
      const [A, B] = [lineOf(nodes, a, b), lineOf(nodes, b, a)];
      marks.set(at(A, 0), at(B, n), mark).set(at(A, n), at(B, 0), mark);
    });
    for (const node of nodes.values()) {
      const count = node.ring.length;
      const markOf = (i: number) => before.get(node.v, turn(node.ring, i));
      // The end of a single strip: what replaces a face's corner between two edges is sharp or a seam as both are,
      // and has the crease and the attributes of the first
      if (node.bev.length === 1) for (let i = 0; i < count; i++) {
        const [a, b] = [markOf(i), markOf(i + 1)];
        const mark = { sharp: Math.min(a?.sharp ?? 0, b?.sharp ?? 0), seam: Math.min(a?.seam ?? 0, b?.seam ?? 0), crease: a?.crease ?? 0, like: a?.like };
        if ((mark.sharp || mark.seam || mark.crease || mark.like) && at(node.faces, i) >= 0) line(cornerOf(node, at(node.faces, i)), mark);
      }
      else for (const kind of across) for (const k of joined(node, (i) => Boolean(markOf(i)?.[kind]), node.ring.indexOf(at(nearOf.get(node.v) ?? [], 0)))) {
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
  /** Where each edge goes, as a unit vector */
  dirs: Vec3[];
  /** Which edges of the ring are beveled */
  bev: number[];
  /** How wide each beveled edge is asked to be, measured on its faces */
  width: number[];
  /** How far from each beveled edge its strip's border is here: on the side of the rim point before it, and after it */
  before: number[];
  after: number[];
  /** How far along the first edge that stays before each beveled edge the rim point there lies; none where it is not on that edge */
  slides: (number | undefined)[];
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
  const { at: v, dirs, bev } = node;
  const count = dirs.length;
  if (bev.length === 1) {
    // An end: on the edges beside the beveled one. An edge that runs straight on, though, has no such point: there
    // the end lies in the face, where the lines beside both edges meet
    const [b = 0] = bev;
    const d = turn(dirs, b);
    const end = (i: number, f: number, w: number, side: number): Vec3 => {
      const e = turn(dirs, i);
      if (f < 0 || dot(d, e) > -Math.cos(ROOM)) return addTo(v, e, w / sinOf(d, e));
      return side > 0 ? inFace(v, d, e, w, w, me.faceNormal(f)) : inFace(v, e, d, w, w, me.faceNormal(f));
    };
    return [end(b + count - 1, turn(node.faces, b + count - 1), at(node.before, 0), -1), end(b + 1, turn(node.faces, b), at(node.after, 0), 1)];
  }
  return bev.map((b, k) => {
    const a = turn(bev, k + bev.length - 1);
    const [wa, wb] = [turn(node.after, k + bev.length - 1), at(node.before, k)];
    const gap = gapOf(node, k);
    if (!gap.length) {
      if (part !== undefined) return crossing(me, turn(node.faces, a), node.v, part);
      const [d, e, f] = [turn(dirs, a), turn(dirs, b), turn(node.faces, a)];
      // Two edges that run straight on span no plane: the face's own normal says where its inside is
      if (f >= 0 && dot(d, e) < -Math.cos(ROOM)) return inFace(v, d, e, wa, wb, me.faceNormal(f));
      // At a corner that turns inwards the face lies outside the angle between its two edges
      const inwards = f >= 0 && dot(cross(d, e), me.faceNormal(f)) < 0;
      return meet(v, d, e, wa, wb, scale(faceNormal(node, a), inwards ? -1 : 1));
    }
    const t = node.slides[k];
    if (t !== undefined) return addTo(v, turn(dirs, at(gap, 0)), t);
    // Edges that stay within one plane, each with the faces beside it, are as good as not there
    const [da, db] = [turn(dirs, a), turn(dirs, b)];
    const across = cross(da, db);
    if (gap.every((i) => level(node, i)) && length(across) > 1e-6) return meet(v, da, db, wa, wb, scale(normalize(across), Math.sign(dot(across, faceNormal(node, a))) || 1));
    return midway(me, node, a, b, wa, wb);
  });
}

/** The normal of the face after edge i of the ring, by its two edges */
function faceNormal({ dirs }: Node, i: number): Vec3 {
  return normalize(cross(turn(dirs, i), turn(dirs, i + 1)));
}

/** Where the lines offset by wa from the edge along a and by wb from the one along b meet, in the face from a round to b */
function meet(v: Vec3, a: Vec3, b: Vec3, wa: number, wb: number, normal: Vec3): Vec3 {
  const s = dot(cross(a, b), normal);
  return add(v, scale(add(scale(b, wa), scale(a, wb)), 1 / s));
}

/** The same in a face with normal n whose edges along d and then e run (nearly) straight on */
function inFace(v: Vec3, d: Vec3, e: Vec3, wd: number, we: number, n: Vec3): Vec3 {
  const [pd, pe] = [normalize(cross(n, d)), normalize(cross(e, n))];
  const c = dot(pd, pe);
  // Wholly straight on, one line beside both: at the mean of the two widths
  if (1 - c * c < 1e-12) return addTo(v, pd, (wd + we) / 2);
  return add(addTo(v, pd, (wd - c * we) / (1 - c * c)), scale(pe, (we - c * wd) / (1 - c * c)));
}

/**
 * Where the borders of the two strips along the edges of face f at its vertex v cross, for a bevel in percent: each
 * border is the straight line between the points that part of the way along the face's edges before and after its edge
 */
function crossing(me: MeshData, f: number, v: number, part: number): Vec3 {
  const vs = me.faceVerts(f);
  const i = vs.indexOf(v);
  const [far, back, here, next, on] = [-2, -1, 0, 1, 2].map((step) => me.vert(turn(vs, i + step + vs.length)));
  const along = (from: Vec3 = [0, 0, 0], to: Vec3 = [0, 0, 0]): Vec3 => addTo(from, sub(to, from), part);
  const [p, q] = [along(here, back), along(here, next)];
  const [d, e] = [sub(along(next, on), p), sub(along(back, far), q)];
  // Where the two lines come nearest, halfway between them: the face need not be flat
  const r = sub(p, q);
  const [dd, de, ee] = [dot(d, d), dot(d, e), dot(e, e)];
  const den = dd * ee - de * de;
  const [s, t] = [(de * dot(e, r) - ee * dot(d, r)) / den, (dd * dot(e, r) - de * dot(d, r)) / den];
  return scale(add(addTo(p, d, s), addTo(q, e, t)), 0.5);
}

/** The unit vector square to a, in the plane of a and b, on b's side */
const squareTo = (a: Vec3, b: Vec3): Vec3 => normalize(sub(b, scale(a, dot(a, b))));

/**
 * How far past a face's second edge a point may fall and still count as in it, in radians: Blender takes 1.98 degrees,
 * not 2.03. An edge runs straight on from another up to the same angle: 1.99 degrees, not 2
 */
const ROOM = Math.PI / 90;
/** From which cosine between their normals on two faces count as one plane: Blender's answer changes between 0.80 and 0.83 degrees */
const LEVEL = 0.9999;
/**
 * What a clamped bevel leaves of an edge it would use up, as a part of the width: a few steps of the 32-bit numbers the
 * points are kept in, so that the face left between two strips keeps a direction for smooth normals (Blender's keeps one step)
 */
const SLIVER = 2 ** -22;
// Under this side a corner's triangle counts as small: measured, box corners change at 0.02
const SMALL_CORNER = 0.02;
/** How near two points of a corner are one: our own choice, far under any width that shows */
const SAME = 1e-7;
/** The sine of half the angle between two faces below which they are one plane for a bevel measured by its depth: our own choice */
const FLAT = 1e-6;
/** The cosine between the normals of two faces above which they stand wider than a right angle: room for rounding, our own */
const SQUARE = 1e-6;
/** Whether the faces before and after edge i of the ring are one plane */
const level = (node: Node, i: number): boolean => dot(faceNormal(node, i + node.dirs.length - 1), faceNormal(node, i)) > LEVEL;

/**
 * Where two beveled edges meet across edges that stay, when the point does not slide: halfway between their offset
 * lines where these come nearest, moved square onto the first face between them that it falls into. A face beside
 * an edge that stays in one plane with the face on its other side takes no point, and neither does a gap between faces
 */
function midway(me: MeshData, node: Node, a: number, b: number, wa: number, wb: number): Vec3 {
  const { at: v, dirs } = node;
  const count = dirs.length;
  const [da, db] = [turn(dirs, a), turn(dirs, b)];
  const [pa, pb] = [scale(squareTo(da, turn(dirs, a + 1)), wa), scale(squareTo(db, turn(dirs, b + count - 1)), wb)];
  const r = sub(pa, pb);
  const [B, D, E] = [dot(da, db), dot(da, r), dot(db, r)];
  const den = 1 - B * B;
  const [s, t] = den < 1e-12 ? [0, 0] : [(B * E - D) / den, (E - B * D) / den];
  const m = scale(add(addTo(pa, da, s), addTo(pb, db, t)), 0.5);
  for (let i = a; i % count !== b; i++) {
    if ((i !== a && level(node, i)) || ((i + 1) % count !== b && level(node, i + 1))) continue;
    const [d, e] = [turn(dirs, i), turn(dirs, i + 1)];
    const f = turn(node.faces, i);
    if (f < 0) continue;
    // A face that is not flat takes the point in the plane of its own normal, not of its corner here
    const normal = me.faceNormal(f);
    const flat = sub(m, scale(normal, dot(m, normal)));
    const turnOf = (to: Vec3) => Math.atan2(dot(cross(d, to), normal), dot(d, to));
    const at = turnOf(flat);
    if (at >= 0 && at <= turnOf(e) + ROOM) return add(v, flat);
  }
  return add(v, m);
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
 * A corner like a box's whose profiles go straight in: all runs along the three lines from the rim points to the
 * point they meet at, so a point inside lies on its rim point's line, as far along as the farther of its two steps
 */
function notched({ v, rim }: CornerShape, n: number): RoundCorner {
  const center = scale(sub(rim.reduce((a, b) => add(a, b)), v), 0.5);
  const onLeg = (k: number, step: number): Vec3 => addTo(turn(rim, k), sub(center, turn(rim, k)), legAt(step, n));
  return {
    border: (k) => Array.from({ length: n + 1 }, (_, j) => (j > n - j ? onLeg(k + 1, n - j) : onLeg(k, j))),
    inside: (k, p, q) => onLeg(k, Math.max(p, q))
  };
}

/** The shape of the corner at a vertex of three or more beveled edges */
function shapeOf(node: Node, me: MeshData): CornerShape {
  const { bev, dirs, faces } = node;
  const m = bev.length;
  const normals = faces.map((f) => me.faceNormal(f));
  const angles = bev.map((b) => 180 - (angle(turn(normals, b + dirs.length - 1), turn(normals, b)) * 180) / Math.PI);
  const widths = [...node.before, ...node.after];
  const even = widths.every((w) => Math.abs(w - at(widths, 0)) < 1e-6 * Math.abs(at(widths, 0)));
  return { v: node.at, edges: bev.map((b) => turn(dirs, b)), angles, rim: node.rimAt, even, across: bev.map((_, k) => gapOf(node, k).length > 0).slice(0, m) };
}

/** How much more a width is held to the width of the same side at the edge's other end than to the width asked */
const EVEN = 25;

/**
 * Where a rim point slides along the one edge that stays between two beveled ones, its place gives both widths
 * there, and the widths of a mesh are the least squares answer: each as asked, and EVEN times as much the same as
 * on the same side at the edge's other end. A width that no sliding point holds gives way by itself.
 * The sliding points hang together by twos at most, so each chain or ring of them is solved in one pass.
 */
function settle(nodes: Map<number, Node>): void {
  // A sliding point: the widths it gives are its distance along the edge times the sine to each beveled edge
  interface Slider { node: Node; k: number; sines: [number, number]; asked: [number, number]; to: [number, number]; other: [number, number] }
  const sliders: Slider[] = [];
  const idOf = new Map<Node, number[]>();
  for (const node of nodes.values()) {
    if (node.bev.length < 2) continue;
    const ids = node.bev.map((b, k) => {
      const gap = gapOf(node, k);
      if (gap.length !== 1) return -1;
      const [a, c] = [turn(node.bev, k + node.bev.length - 1), at(gap, 0)];
      const asked: [number, number] = [turn(node.width, k + node.bev.length - 1), at(node.width, k)];
      sliders.push({ node, k, sines: [sinOf(turn(node.dirs, a), turn(node.dirs, c)), sinOf(turn(node.dirs, c), turn(node.dirs, b))], asked, to: [-1, -1], other: [0, 0] });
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
    x.node.slides[x.k] = at(t, id);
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
