// The Subdivision Surface modifier: Catmull-Clark as Blender 5.3 evaluates it with OpenSubdiv, each level split into
// quads, the last moved to the limit surface; UVs refined on their own islands, linear along island borders
import { CREASE_VERT, isOwn, kept, SIZES } from './attributes';
import { avg, blunted, comb, limit, refine, refined, settled, sharpness, valueAt, type Creases, type Grid, type Rules } from './catmull';
import { int, Net, num } from './catmull-net';
import { faceless } from './carry';
import { isCarried, UvLayer } from './columns';
import { add, at, f32, scale, zeros, type Vec3 } from './math';
import { MeshData } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { Edges, Rows } from './rows';
import type { Obj } from './scene';

/** A corner where a grid ends: a point of one face, with a neighbor on each side */
interface Corner {
  vertex: number;
  ends: [number, number];
  sharp: number;
  patches: Patch[];
}

/** The points of a grid on one face, between two neighbors: the corners where it ends */
function openCorners(net: Net, creases: Creases | undefined): Corner[] {
  const [edges, corners] = [net.pointEdges, net.pointCorners.starts];
  const found: Corner[] = [];
  for (let v = 0; v < net.count; v++) {
    const first = int(edges.starts, v);
    if (int(corners, v + 1) - int(corners, v) !== 1 || int(edges.starts, v + 1) - first !== 2) continue;
    found.push({ vertex: v, ends: [net.across(int(edges.all, first), v), net.across(int(edges.all, first + 1), v)], sharp: creases ? num(creases.points, v) : 0, patches: [] });
  }
  return found;
}

/**
 * Where a corner that is not kept ends up: not at the limit of the border's curve, but where `quality` levels of
 * subdividing it leave it
 */
function cornerPlace(g: Grid, { vertex, ends: [a, b], sharp }: Corner, quality: number): number[] {
  let [p, q, r] = [valueAt(g, vertex), valueAt(g, a), valueAt(g, b)];
  for (let i = 0, left = sharp; i < quality; i++, left = blunted(left)) {
    const held = Math.min(1, left);
    [p, q, r] = [comb([[held, p], [1 - held, comb([[1 / 8, q], [6 / 8, p], [1 / 8, r]])]]), avg([p, q]), avg([p, r])];
  }
  return p;
}

/**
 * The bicubic B-spline patch over a corner's face: its 16 control points by rows, and the finer mesh's faces and points
 * on it, with their places from the corner (0, 0) to the far one (1, 1)
 */
interface Patch {
  points: number[][];
  faces: number[];
  at: Map<number, [number, number]>;
}

function cornerPatch(g: Grid, corner: number): Patch {
  const { net } = g;
  const place = int(net.pointCorners.all, int(net.pointCorners.starts, corner));
  const [first, i] = [place >> 2, place & 3];
  const own = net.face(first);
  const [a, d, b] = [at(own, (i + 1) % 4), at(own, (i + 2) % 4), at(own, (i + 3) % 4)];
  // The face on the other side of an edge of a face, and its points beyond the edge's two ends
  const beyond = (face: number, x: number, y: number) => {
    const from = net.face(face);
    const e = int(net.edges, face * 4 + from.findIndex((v, k) => (v === x && from[(k + 1) % 4] === y) || (v === y && from[(k + 1) % 4] === x)));
    const [one, other] = [int(net.beside, e * 2), int(net.beside, e * 2 + 1)];
    const next = int(net.uses, e) < 2 ? face : one === face ? other : one;
    const f = net.face(next);
    const past = (end: number, away: number) => {
      const k = f.indexOf(end);
      return at(f, (k + 1) % 4) === away ? at(f, (k + 3) % 4) : at(f, (k + 1) % 4);
    };
    return { face: next, x: past(x, y), y: past(y, x) };
  };
  const right = beyond(first, a, d);
  const up = beyond(first, b, d);
  const diagonal = beyond(right.face, d, right.y);
  const rows = [
    [corner, a, right.x],
    [b, d, right.y],
    [up.x, up.y, diagonal.y]
  ].map((row) => {
    const [p0 = [], p1 = [], p2 = []] = row.map((v) => valueAt(g, v));
    // Past the border the surface goes on straight
    return [comb([[2, p0], [-1, p1]]), p0, p1, p2];
  });
  const [r0 = [], r1 = []] = rows;
  const before = r0.map((p, k) => comb([[2, p], [-1, r1[k] ?? []]]));
  return { points: [before, ...rows].flat(), faces: [first], at: new Map([[corner, [0, 0]], [a, [1, 0]], [d, [1, 1]], [b, [0, 1]]]) };
}

/** One level of the faces on a patch, as `refine` splits the quads of a grid */
function splitPatch(patch: Patch, net: Net): void {
  patch.faces = patch.faces.flatMap((fi) => {
    const places = net.face(fi).map((v) => patch.at.get(v) ?? [0, 0]);
    const middle = (vs: number[][]): [number, number] => {
      const [s = 0, t = 0] = avg(vs);
      return [s, t];
    };
    places.forEach((p, i) => patch.at.set(net.count + net.faceCount + int(net.edges, fi * 4 + i), middle([p, places[(i + 1) % 4] ?? [0, 0]])));
    patch.at.set(net.count + fi, middle(places));
    return [0, 1, 2, 3].map((k) => fi * 4 + k);
  });
}

const spline = (t: number): number[] => [(1 - t) ** 3, 3 * t ** 3 - 6 * t ** 2 + 4, -3 * t ** 3 + 3 * t ** 2 + 3 * t + 1, t ** 3].map((w) => w / 6);

function onPatch(points: number[][], s: number, t: number): number[] {
  const [u, v] = [spline(s), spline(t)];
  return comb(points.map((p, k): [number, number[]] => [at(u, k % 4) * at(v, Math.floor(k / 4)), p]));
}

/** The number each edge of a net has in the mesh when it has more than its ends there, -1 when it has not; undefined where none has */
function markedEdges(me: MeshData, net: Net): Int32Array | undefined {
  const { edges, sharpEdge, seam, crease, held } = me;
  let found: Int32Array | undefined;
  const have = new Edges(net.edgeCount);
  for (let e = 0; e < sharpEdge.length; e++) {
    if (!held && !sharpEdge[e] && !seam[e] && !crease[e]) continue;
    if (!found) for (let k = 0; k < net.edgeCount; k++) have.of(int(net.ends, k * 2), int(net.ends, k * 2 + 1));
    found ??= new Int32Array(net.edgeCount).fill(-1);
    const k = have.at(at(edges, e * 2), at(edges, e * 2 + 1));
    if (k >= 0) found[k] = e;
  }
  return found;
}

/** The creases a mesh asks for */
function creasesOf(me: MeshData, { attributes }: MeshData, net: Net, marked: Int32Array | undefined): Creases | undefined {
  const own = attributes.find((a) => a.name === CREASE_VERT && a.type === 'FLOAT' && a.domain === 'POINT');
  const [edges, points] = [new Float64Array(net.edgeCount), new Float64Array(net.count)];
  marked?.forEach((e, k) => (edges[k] = e < 0 ? 0 : sharpness(at(me.crease, e))));
  own?.v.forEach((c, v) => (points[v] = sharpness(c)));
  return edges.some((s) => s) || points.some((s) => s) ? { edges, points } : undefined;
}

/** Whether a face shows the back of the texture: its corners run the other way round there */
function turnedOver(uv: ArrayLike<number>, start: number, n: number): boolean {
  let area = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = [(start + i) * 2, (start + ((i + 1) % n)) * 2];
    area = f32(area + f32(f32(at(uv, a) * at(uv, b + 1)) - f32(at(uv, a + 1) * at(uv, b))));
  }
  return area < 0;
}

/**
 * The UV points of a mesh, one per vertex and UV, shared by the corners that have both, and the creases between them.
 * Faces that show the texture's back share none with those that show its front
 */
function uvGrid(me: MeshData, uv: ArrayLike<number>, main: Net, c: Creases | undefined, sharpened: string): { grid: Grid; creases: Creases | undefined } {
  const rows = new Rows(4, main.count);
  const points = new Int32Array(main.points.length);
  for (let f = 0; f < main.faceCount; f++) {
    const [s, first, n] = [int(main.starts, f), at(me.loopStart, f), at(me.loopTotal, f)];
    const over = Number(turnedOver(uv, first, n));
    for (let i = 0; i < n; i++) {
      const { next } = rows;
      rows.ints[next] = over;
      rows.ints[next + 1] = int(main.points, s + i);
      rows.floats[next + 2] = at(uv, (first + i) * 2);
      rows.floats[next + 3] = at(uv, (first + i) * 2 + 1);
      points[s + i] = rows.keep();
    }
  }
  const net = Net.of(rows.count, main.starts, points);
  const held = sharpened.includes('JUNCTIONS') ? junctions(main, net, sharpened.includes('CONCAVE')) : [];
  let creases: Creases | undefined;
  if (c || held.length) {
    creases = { edges: new Float64Array(net.edgeCount), points: new Float64Array(net.count) };
    if (c) for (let l = 0; l < points.length; l++) {
      creases.edges[int(net.edges, l)] = num(c.edges, int(main.edges, l));
      creases.points[int(points, l)] = num(c.points, int(main.points, l));
    }
    for (const p of held) creases.points[p] = Infinity;
  }
  return { grid: { net, size: 2, values: Float64Array.from(rows.part(2, 2)) }, creases };
}

/**
 * The UV points kept in place besides the corners: all those of a vertex where three or more meet. With `concave` also
 * the one that turns inward around a corner of another island, and the one where a seam ends
 */
function junctions(main: Net, uv: Net, concave: boolean): number[] {
  // How many UV points each vertex has, those on one face among them, and the vertices a seam reaches
  const [own, single, seamed] = [new Int32Array(main.count), new Int32Array(main.count), new Uint8Array(main.count)];
  const { starts, all } = uv.pointCorners;
  const faces = (p: number): number => int(starts, p + 1) - int(starts, p);
  const vertex = (p: number): number => int(main.points, int(all, int(starts, p)));
  for (let p = 0; p < uv.count; p++) {
    own[vertex(p)] = int(own, vertex(p)) + 1;
    if (faces(p) === 1) single[vertex(p)] = int(single, vertex(p)) + 1;
  }
  const met = new Uint8Array(main.edgeCount);
  const first = new Int32Array(main.edgeCount);
  for (let l = 0; l < main.edges.length; l++) {
    const [e, there] = [int(main.edges, l), int(uv.edges, l)];
    const times = at(met, e);
    if (!times) first[e] = there;
    else if (times === 1 && int(first, e) !== there) seamed[int(main.ends, e * 2)] = seamed[int(main.ends, e * 2 + 1)] = 1;
    met[e] = Math.min(2, times + 1);
  }
  const held: number[] = [];
  for (let p = 0; p < uv.count; p++) {
    const v = vertex(p);
    const n = int(own, v);
    if (n >= 3 || (concave && (n === 1 ? seamed[v] : single[v] && faces(p) > 1))) held.push(p);
  }
  return held;
}

/** A grid being subdivided: the positions, or one UV map */
interface Surface {
  grid: Grid;
  rules: Rules;
  creases: Creases | undefined;
  /** On the limit surface, the corners that are not kept, which go their own way */
  corners: Corner[];
  from: Grid;
}

function surface(grid: Grid, rules: Rules, creases: Creases | undefined, limited: boolean): Surface {
  return { grid, rules, creases, corners: limited && !rules.linear && !rules.keepCorners ? openCorners(grid.net, creases) : [], from: grid };
}

/** One level on. Returns the two parts of each edge */
function subdivide(s: Surface, level: number, levels: number, quality: number): Int32Array {
  const next = refine(s.grid, s.rules, s.creases);
  for (const c of s.corners) {
    for (const patch of c.patches) splitPatch(patch, s.grid.net);
    // Around a corner the surface is worked out from the grid `quality` levels down, and goes on as that patch
    if (level === quality && level < levels) c.patches = [cornerPatch(next, c.vertex)];
  }
  const creases = s.creases && refined(s.creases, next);
  s.creases = creases && level >= quality && level < levels ? settled(creases, next.net) : creases;
  s.grid = next;
  return next.halves;
}

/** The points after the levels, moved to the limit surface when asked */
function placed({ grid, rules, creases, corners, from }: Surface, useLimit: boolean, levels: number, quality: number): Float64Array {
  if (!useLimit || rules.linear) return grid.values;
  const values = limit(grid, rules, creases, quality - levels);
  for (const c of corners) {
    if (quality >= levels) values.set(cornerPlace(from, c, quality), c.vertex * grid.size);
    for (const patch of c.patches) for (const [v, [s, t]] of patch.at) values.set(onPatch(patch.points, s, t), v * grid.size);
  }
  return values;
}

/** One level of values that are spread evenly over each face, two per corner */
function spread(values: Float64Array, { starts, faceCount, points }: Net): Float64Array {
  const out = new Float64Array(points.length * 8);
  for (let f = 0; f < faceCount; f++) {
    const [s, end] = [int(starts, f), int(starts, f + 1)];
    for (let k = 0; k < 2; k++) {
      let middle = 0;
      for (let l = s; l < end; l++) middle += num(values, l * 2 + k) / (end - s);
      for (let l = s; l < end; l++) {
        const own = num(values, l * 2 + k);
        const to = 0 + own / 2 + num(values, (l + 1 < end ? l + 1 : s) * 2 + k) / 2;
        const from = 0 + own / 2 + num(values, (l > s ? l - 1 : end - 1) * 2 + k) / 2;
        // Turned as the corners of the quads are (Net.split)
        const turn = end - s === 4 ? l - s : 0;
        const put = (j: number, x: number) => (out[(l * 4 + ((j + turn) % 4)) * 2 + k] = x);
        put(0, own);
        put(1, to);
        put(2, middle);
        put(3, from);
      }
    }
  }
  return out;
}

export const subsurf = (me: MeshData, s: Settings, _ctx: EvalContext, _o: Obj, given: MeshData): MeshData =>
  subdivided(me, { levels: Math.round(s.num('levels')), simple: s.str('subdivision_type') === 'SIMPLE', uvSmooth: s.str('uv_smooth'), boundarySmooth: s.str('boundary_smooth'), useLimit: s.bool('use_limit_surface'), quality: Math.round(s.num('quality')), useCreases: s.bool('use_creases') }, given);

/** The modifier's settings, with their words */
export interface Subdivision {
  levels: number;
  simple: boolean;
  uvSmooth: string;
  boundarySmooth: string;
  useLimit: boolean;
  quality: number;
  useCreases: boolean;
}

/** given: the mesh that has the vertices' creases */
export function subdivided(me: MeshData, s: Subdivision, given: MeshData): MeshData {
  const { levels, simple, uvSmooth } = s;
  if (levels <= 0 || (!me.faceCount && !me.edges.length)) return me;
  const useLimit = s.useLimit && !simple;
  const pos: Rules = { linear: simple, linearBorder: false, keepCorners: s.boundarySmooth === 'PRESERVE_CORNERS' };
  const uvRules: Rules = { linear: false, linearBorder: uvSmooth === 'PRESERVE_BOUNDARIES', keepCorners: uvSmooth !== 'SMOOTH_ALL' };
  const starts = new Int32Array(me.faceCount + 1);
  for (let f = 0; f < me.faceCount; f++) starts[f + 1] = int(starts, f) + at(me.loopTotal, f);
  const loops = new Int32Array(int(starts, me.faceCount));
  for (let f = 0; f < me.faceCount; f++) for (let l = int(starts, f), i = at(me.loopStart, f); l < int(starts, f + 1); l++, i++) loops[l] = i;
  const net = Net.of(me.vertCount, starts, loops.map((l) => at(me.loopVert, l)));
  // The edge of the mesh each marked edge is a part of, which stays sharp and creased in its parts
  let marked = markedEdges(me, net);
  // On the limit surface a crease that is not wholly sharp counts for nothing past the quality
  const quality = useLimit ? s.quality : Infinity;
  let creases = s.useCreases ? creasesOf(me, given, net, marked) : undefined;
  const wires = looseEdges(me, net);
  if (wires.length) {
    creases ??= { edges: new Float64Array(net.edgeCount), points: new Float64Array(net.count) };
    // A vertex that a wire leaves its face from stays where it is
    for (const e of wires) for (const v of [at(me.edges, e * 2), at(me.edges, e * 2 + 1)]) creases.points[v] = Infinity;
  }
  // Colors and vertex groups are carried as UV maps are, and never smoothed
  const uvs = me.uvLayers.map(({ name, uv }): Surface | Float64Array => {
    if (simple || uvSmooth === 'NONE' || isCarried(name)) return Float64Array.from({ length: loops.length * 2 }, (_, i) => at(uv, int(loops, i >> 1) * 2 + (i & 1)));
    const own = uvGrid(me, uv, net, creases, uvSmooth);
    return surface(own.grid, uvRules, own.creases, useLimit);
  });
  // With boundary_smooth 'ALL' a corner of an open mesh is as sharp as the less creased of its edges, besides its own
  // crease
  if (creases && !simple && !pos.keepCorners) {
    for (const { vertex, sharp } of openCorners(net, creases)) {
      const first = int(net.pointEdges.starts, vertex);
      creases.points[vertex] = sharp + Math.min(num(creases.edges, int(net.pointEdges.all, first)), num(creases.edges, int(net.pointEdges.all, first + 1)));
    }
  }
  const main = surface({ net, size: 3, values: Float64Array.from(me.co) }, pos, creases, useLimit);
  // Which original face each face comes from
  let origin = Int32Array.from({ length: me.faceCount }, (_, f) => f);
  for (let i = 1; i <= levels; i++) {
    const before = main.grid.net;
    const finer = new Int32Array(before.points.length);
    for (let f = 0; f < before.faceCount; f++) finer.fill(int(origin, f), int(before.starts, f), int(before.starts, f + 1));
    origin = finer;
    const halves = subdivide(main, i, levels, quality);
    if (marked) {
      const parts = new Int32Array(main.grid.net.edgeCount).fill(-1);
      for (let h = 0; h < halves.length; h++) parts[int(halves, h)] = int(marked, h >> 1);
      marked = parts;
    }
    uvs.forEach((uv, k) => {
      if (uv instanceof Float64Array) uvs[k] = spread(uv, before);
      else subdivide(uv, i, levels, quality);
    });
  }
  const out = new MeshData();
  out.co = placed(main, useLimit, levels, quality);
  const { net: fine } = main.grid;
  out.loopStart = fine.starts.subarray(0, fine.faceCount);
  out.loopTotal = new Int32Array(fine.faceCount).fill(4);
  out.loopVert = fine.points;
  out.sharpFace = origin.map((f) => at(me.sharpFace, f));
  out.materialIndex = origin.map((f) => at(me.materialIndex, f));
  out.uvLayers = me.uvLayers.map(({ name }, i) => {
    const uv = uvs[i];
    if (!uv || uv instanceof Float64Array) return new UvLayer(name, Float32Array.from(uv ?? []));
    const values = placed(uv, useLimit, levels, quality);
    const { points } = uv.grid.net;
    const own = new Float32Array(points.length * 2);
    for (let l = 0; l < points.length; l++) for (let k = 0; k < 2; k++) own[l * 2 + k] = num(values, int(points, l) * 2 + k);
    return new UvLayer(name, own);
  });
  out.activeUv = me.activeUv;
  out.renderUv = me.renderUv;
  giveEdges(out, fine, me, marked);
  giveWires(out, me, wires, simple, 2 ** levels);
  return out;
}

/** The edges on no face */
function looseEdges(me: MeshData, net: Net): number[] {
  const { edges } = me;
  if (edges.length <= net.edgeCount * 2) return [];
  const ofFaces = new Edges(net.edgeCount);
  for (let e = 0; e < net.edgeCount; e++) ofFaces.of(int(net.ends, e * 2), int(net.ends, e * 2 + 1));
  return Array.from({ length: edges.length / 2 }, (_, e) => e).filter((e) => !ofFaces.has(at(edges, e * 2), at(edges, e * 2 + 1)));
}

/**
 * The point a share of the way from one vertex of an edge on no face to the other, along the cubic B-spline of the vertices
 * that such edges join one after another. The curve ends at a vertex on a face and where not just two of them meet
 */
export function alongWires(me: MeshData, wires: number[]): (e: number, t: number) => Vec3 {
  const beside = new Map<number, number[]>();
  for (const e of wires) for (const [v, to] of [[at(me.edges, e * 2), at(me.edges, e * 2 + 1)] as const, [at(me.edges, e * 2 + 1), at(me.edges, e * 2)] as const]) beside.set(v, [...(beside.get(v) ?? []), to]);
  const free = new Set(faceless(me));
  // The point before a on the way to b
  const before = (a: number, b: number): number[] => {
    const to = beside.get(a) ?? [];
    const next = free.has(a) && to.length === 2 ? to.find((v) => v !== b) : undefined;
    return next === undefined ? comb([[2, me.vert(a)], [-1, me.vert(b)]]) : me.vert(next);
  };
  return (e, t) => {
    const [a, b] = [at(me.edges, e * 2), at(me.edges, e * 2 + 1)];
    const points = [before(a, b), me.vert(a), me.vert(b), before(b, a)];
    const [x = 0, y = 0, z = 0] = comb(spline(t).map((w, i): [number, number[]] => [w, points[i] ?? []]));
    return [x, y, z];
  };
}

/** Splits the edges on no face into n, along their curve or straight. What the vertices have goes on evenly */
function giveWires(out: MeshData, me: MeshData, wires: number[], simple: boolean, n: number): void {
  const own = me.attributes.filter((a) => a.domain === 'POINT' && isOwn(a)).map((a) => ({ ...a, v: [...a.v, ...zeros((out.vertCount - me.vertCount) * SIZES[a.type])] }));
  out.attributes.push(...own);
  if (!wires.length) return;
  const curve = alongWires(me, wires);
  if (!simple) {
    const free = new Set(faceless(me));
    for (const e of wires) for (const t of [0, 1]) if (free.has(at(me.edges, e * 2 + t))) out.setVert(at(me.edges, e * 2 + t), curve(e, t));
  }
  for (const e of wires) {
    const [a, b, mark] = [at(me.edges, e * 2), at(me.edges, e * 2 + 1), me.markOf(e)];
    let last = a;
    for (let k = 1; k <= n; k++) {
      let to = b;
      if (k < n) {
        to = out.vertCount;
        out.addVert(...(simple ? add(scale(me.vert(a), 1 - k / n), scale(me.vert(b), k / n)) : curve(e, k / n)));
        for (const { type, v } of own) for (let j = 0, size = SIZES[type]; j < size; j++) v.push(kept(type, at(v, a * size + j) * (1 - k / n) + at(v, b * size + j) * (k / n)));
      }
      out.addEdge(last, to, mark);
      last = to;
    }
  }
}

/** The edges of what was made, in the order calcEdges finds them, marked as those they are parts of */
function giveEdges(out: MeshData, net: Net, from: MeshData, marked: Int32Array | undefined): void {
  const edges = new Int32Array(net.edgeCount * 2);
  const taken = new Uint8Array(net.edgeCount);
  const order = new Int32Array(net.edgeCount);
  let n = 0;
  for (let l = 0; l < net.edges.length; l++) {
    // Each face from the edge that closes it
    const e = int(net.edges, l & 3 ? l - 1 : l + 3);
    if (taken[e]) continue;
    taken[e] = 1;
    edges[n * 2] = int(net.ends, e * 2);
    edges[n * 2 + 1] = int(net.ends, e * 2 + 1);
    order[n++] = e;
  }
  out.edges = edges;
  if (!marked) return;
  for (let k = 0; k < n; k++) {
    const e = int(marked, int(order, k));
    if (e >= 0) out.markEdge(k, from.markOf(e));
  }
}
