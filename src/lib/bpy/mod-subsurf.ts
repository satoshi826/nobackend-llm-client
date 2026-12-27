// The Subdivision Surface modifier: Catmull-Clark as Blender 5.3 evaluates it with OpenSubdiv, each level split into
// quads, the last moved to the limit surface; UVs refined on their own islands, linear along island borders
import { CREASE_VERT } from './attributes';
import { isCarried, UvLayer } from './columns';
import { at, f32 } from './math';
import { edgeEnds, edgeKey, MeshData, type EdgeMark } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import type { Obj } from './scene';

/** A mesh as faces over points with values of one dimension (positions, or UVs) */
interface Grid {
  faces: number[][];
  values: number[][];
}

/** The rules where the surface ends: linear (UV island borders, Simple) or smooth, keeping corners or not */
interface Rules {
  linear: boolean;
  linearBorder: boolean;
  keepCorners: boolean;
}

/** A point's value; none past the end */
const pt = (vs: number[][], i: number): number[] => vs[i] ?? [];
const avg = (vs: number[][]) => {
  const out = vs[0] ? vs[0].map(() => 0) : [];
  for (const v of vs) for (let k = 0; k < v.length; k++) out[k] = at(out, k) + at(v, k) / vs.length;
  return out;
};
const comb = (terms: [number, number[]][]) => {
  const out = terms[0] ? terms[0][1].map(() => 0) : [];
  for (const [w, v] of terms) for (let k = 0; k < v.length; k++) out[k] = at(out, k) + w * at(v, k);
  return out;
};

/** An edge between two of a grid's points, with the faces on it */
interface GridEdge {
  a: number;
  b: number;
  faces: number[];
}
const isBorder = (e: GridEdge): boolean => e.faces.length !== 2;
function edgesOf(g: Grid): Map<number, GridEdge> {
  const m = new Map<number, GridEdge>();
  g.faces.forEach((f, fi) =>
    f.forEach((a, i) => {
      const b = at(f, (i + 1) % f.length);
      const k = edgeKey(a, b);
      const e = m.get(k);
      if (e) e.faces.push(fi);
      else m.set(k, { a: Math.min(a, b), b: Math.max(a, b), faces: [fi] });
    })
  );
  return m;
}

/** The edges between a grid's points with a sharpness, by their two points, and the points with one */
interface Creases {
  edges: Map<number, number>;
  points: Map<number, number>;
}
const NO_CREASES: Creases = { edges: new Map(), points: new Map() };
/** From here on nothing is rounded, however often it is subdivided */
const SHARPEST = 10;
const sharpness = (crease: number): number => (crease >= 1 ? Infinity : SHARPEST * Math.max(0, crease) ** 2);
/** What a level leaves of a sharpness */
const blunted = (s: number): number => (s >= SHARPEST ? s : Math.max(0, s - 1));

/** What decides how a point moves: the other ends of its sharp edges, those of the border among them, and whether it stays where it is */
interface Hold {
  ends: { to: number; sharp: number }[];
  own: number;
}
const FREE: Hold = { ends: [], own: 0 };
type Rule = 'smooth' | 'crease' | 'corner';
function ruleOf({ ends, own }: Hold): Rule {
  const n = ends.filter((e) => e.sharp > 0).length;
  return own > 0 || n > 2 ? 'corner' : n === 2 ? 'crease' : 'smooth';
}

/** What holds a point in a mesh: its border edges and creases */
function holdOf(v: number, es: GridEdge[], faces: number, r: Rules, c: Creases): Hold {
  const border = es.filter(isBorder);
  if (!border.length && !c.edges.size && !c.points.size) return FREE;
  const fixed = border.length && (r.linearBorder || border.length !== 2 || (r.keepCorners && faces === 1));
  return {
    ends: es.map((e) => ({ to: e.a === v ? e.b : e.a, sharp: isBorder(e) ? Infinity : (c.edges.get(edgeKey(e.a, e.b)) ?? 0) })).filter((e) => e.sharp > 0),
    own: fixed ? Infinity : (c.points.get(v) ?? 0)
  };
}

/** One level: the face's points, then the edges' and the old points moved; each corner of a face becomes a quad */
function refine(g: Grid, r: Rules, c = NO_CREASES): Grid & { mids: Map<number, number> } {
  const n = g.values.length;
  const edges = edgesOf(g);
  const facePts = g.faces.map((f) => avg(f.map((v) => pt(g.values, v))));
  // The point on each edge
  const mids = new Map<number, number>();
  const values: number[][] = [];
  // Old points
  const vEdges = Array.from({ length: n }, (): GridEdge[] => []);
  for (const e of edges.values()) {
    vEdges[e.a]?.push(e);
    vEdges[e.b]?.push(e);
  }
  const vFaces = Array.from({ length: n }, (): number[] => []);
  g.faces.forEach((f, fi) => f.forEach((v) => vFaces[v]?.push(fi)));
  for (let v = 0; v < n; v++) {
    const p = pt(g.values, v);
    const es = vEdges[v] ?? [];
    if (!es.length || r.linear) {
      values.push(p);
      continue;
    }
    const by = (rule: Rule, hold: Hold): number[] => {
      if (rule === 'corner') return p;
      if (rule === 'crease') return comb([[1 / 8, pt(g.values, hold.ends[0]?.to ?? v)], [6 / 8, p], [1 / 8, pt(g.values, hold.ends[1]?.to ?? v)]]);
      const k = es.length;
      const F = avg((vFaces[v] ?? []).map((f) => pt(facePts, f)));
      const R = avg(es.map((e) => avg([pt(g.values, e.a), pt(g.values, e.b)])));
      return comb([[1 / k, F], [2 / k, R], [(k - 3) / k, p]]);
    };
    const now = holdOf(v, es, vFaces[v]?.length ?? 0, r, c);
    const next: Hold = { ends: now.ends.map((e) => ({ ...e, sharp: blunted(e.sharp) })).filter((e) => e.sharp > 0), own: blunted(now.own) };
    const [rule, then] = [ruleOf(now), ruleOf(next)];
    if (rule === then) values.push(by(rule, now));
    else {
      // Between the two rules by the mean of what ends here
      const ending = [...now.ends.map((e) => e.sharp), now.own].filter((s) => s > 0 && !blunted(s));
      const w = ending.reduce((sum, s) => sum + s, 0) / ending.length;
      values.push(comb([[w, by(rule, now)], [1 - w, by(then, next)]]));
    }
  }
  // Face points
  for (const fp of facePts) values.push(fp);
  // Edge points
  for (const [k, e] of edges) {
    mids.set(k, values.length);
    const mid = avg([pt(g.values, e.a), pt(g.values, e.b)]);
    const s = isBorder(e) || r.linear ? 1 : Math.min(1, c.edges.get(k) ?? 0);
    const smooth = s < 1 ? avg([pt(g.values, e.a), pt(g.values, e.b), ...e.faces.map((f) => pt(facePts, f))]) : mid;
    values.push(s > 0 && s < 1 ? comb([[s, mid], [1 - s, smooth]]) : smooth);
  }
  const faces: number[][] = [];
  g.faces.forEach((f, fi) =>
    f.forEach((v, i) => {
      const next = at(f, (i + 1) % f.length);
      const prev = at(f, (i + f.length - 1) % f.length);
      // A quad's children keep its directions (Blender's grid over the quad): the i-th starts i places on. An n-gon's
      // children each start at their corner, as Blender's grid per corner does
      const q = [v, mids.get(edgeKey(v, next)) ?? 0, n + fi, mids.get(edgeKey(prev, v)) ?? 0];
      const k = f.length === 4 ? (4 - i) % 4 : 0;
      faces.push([...q.slice(k), ...q.slice(0, k)]);
    })
  );
  return { faces, values, mids };
}

/** The creases of a refined grid */
function refined(c: Creases, mids: Map<number, number>): Creases {
  if (!c.edges.size && !c.points.size) return c;
  const edges = new Map<number, number>();
  for (const [k, s] of c.edges) {
    const [mid, sharp] = [mids.get(k), blunted(s)];
    if (mid !== undefined && sharp) for (const v of edgeEnds(k)) edges.set(edgeKey(v, mid), sharp);
  }
  return { edges, points: new Map([...c.points].map(([v, s]): [number, number] => [v, blunted(s)]).filter(([, s]) => s)) };
}

/** What counts of the creases past the quality: those that are wholly sharp, and the rest where it meets them (limit) */
function settled({ edges, points }: Creases): Creases {
  const whole = new Map<number, number>();
  const [once, part] = [new Map<number, number>(), new Set<number>()];
  for (const [k, s] of edges) {
    if (s >= SHARPEST) whole.set(k, s);
    for (const v of edgeEnds(k)) {
      if (s >= SHARPEST) once.set(v, (once.get(v) ?? 0) + 1);
      else part.add(v);
    }
  }
  for (const v of points.keys()) part.add(v);
  const held = [...part].filter((v) => once.get(v) === 1);
  return { edges: whole, points: new Map([...[...points].filter(([, s]) => s >= SHARPEST), ...held.map((v): [number, number] => [v, Infinity])]) };
}

/** The points moved onto the limit surface of a mesh of quads. levels: how many more the creases that are not wholly sharp count for */
function limit(g: Grid, r: Rules, c = NO_CREASES, levels = 0): number[][] {
  const n = g.values.length;
  const vEdges = Array.from({ length: n }, (): GridEdge[] => []);
  for (const e of edgesOf(g).values()) {
    vEdges[e.a]?.push(e);
    vEdges[e.b]?.push(e);
  }
  const vFaces = Array.from({ length: n }, (): number[][] => []);
  for (const f of g.faces) for (const v of f) vFaces[v]?.push(f);
  return g.values.map((p, v) => {
    const es = vEdges[v] ?? [];
    const fs = vFaces[v] ?? [];
    if (!es.length) return p;
    const hold = holdOf(v, es, fs.length, r, c);
    const sharps = [hold.own, ...hold.ends.map((e) => e.sharp)].filter((s) => s > 0);
    // Where a crease ends, or is not wholly sharp, the surface is not yet what the rules below take it for
    if (levels > 0 && (sharps.some((s) => s < SHARPEST) || (sharps.length === 1 && !hold.own))) {
      // The faces around it decide where it goes: they alone are subdivided on
      const around = [v, ...new Set(fs.flat().filter((u) => u !== v))];
      const place = new Map(around.map((u, i) => [u, i]));
      const own: Grid = { faces: fs.map((f) => f.map((u) => place.get(u) ?? 0)), values: around.map((u) => pt(g.values, u)) };
      const creases: Creases = { edges: new Map(hold.ends.map((e) => [edgeKey(0, place.get(e.to) ?? 0), e.sharp])), points: new Map([[0, c.points.get(v) ?? 0]]) };
      const next = refine(own, r, creases);
      return pt(limit({ faces: next.faces.filter((f) => f.includes(0)), values: next.values }, r, refined(creases, next.mids), levels - 1), 0);
    }
    // What is left of a crease holds the point where one that is wholly sharp ends, and counts for nothing elsewhere
    const whole = hold.ends.filter((e) => e.sharp >= SHARPEST);
    const rule = whole.length === 1 && sharps.length > 1 ? 'corner' : ruleOf({ ends: whole, own: hold.own >= SHARPEST ? hold.own : 0 });
    if (rule === 'corner') return p;
    if (rule === 'crease') return comb([[1 / 6, pt(g.values, whole[0]?.to ?? v)], [4 / 6, p], [1 / 6, pt(g.values, whole[1]?.to ?? v)]]);
    const k = es.length;
    const d = k * (k + 5);
    return comb([[(k * k) / d, p], ...es.map((e): [number, number[]] => [4 / d, pt(g.values, e.a === v ? e.b : e.a)]), ...fs.map((f): [number, number[]] => [1 / d, pt(g.values, at(f, (f.indexOf(v) + 2) % 4))])]);
  });
}

/** A corner where a grid ends: a point of one face, with a neighbor on each side */
interface Corner {
  vertex: number;
  ends: [number, number];
  sharp: number;
  patches: Patch[];
}

/** The points of a grid on one face, between two neighbors: the corners where it ends */
function openCorners(g: Grid, creases: Creases): Corner[] {
  const faces = new Int32Array(g.values.length);
  for (const f of g.faces) for (const v of f) faces[v] = at(faces, v) + 1;
  const near = Array.from({ length: g.values.length }, (): number[] => []);
  for (const e of edgesOf(g).values()) {
    near[e.a]?.push(e.b);
    near[e.b]?.push(e.a);
  }
  return near.flatMap((ends, vertex): Corner[] => {
    const [a, b] = ends;
    return faces[vertex] === 1 && ends.length === 2 && a !== undefined && b !== undefined ? [{ vertex, ends: [a, b], sharp: creases.points.get(vertex) ?? 0, patches: [] }] : [];
  });
}

/**
 * Where a corner that is not kept ends up: not at the limit of the border's curve, but where `quality` levels of
 * subdividing it leave it
 */
function cornerPlace(g: Grid, { vertex, ends: [a, b], sharp }: Corner, quality: number): number[] {
  let [p, q, r] = [pt(g.values, vertex), pt(g.values, a), pt(g.values, b)];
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
  const edges = edgesOf(g);
  const first = g.faces.findIndex((f) => f.includes(corner));
  const own = g.faces[first] ?? [];
  const i = own.indexOf(corner);
  const [a, d, b] = [at(own, (i + 1) % 4), at(own, (i + 2) % 4), at(own, (i + 3) % 4)];
  // The face on the other side of an edge of a face, and its points beyond the edge's two ends
  const beyond = (face: number, x: number, y: number) => {
    const next = edges.get(edgeKey(x, y))?.faces.find((f) => f !== face) ?? face;
    const f = g.faces[next] ?? [];
    const past = (end: number, other: number) => {
      const k = f.indexOf(end);
      return at(f, (k + 1) % 4) === other ? at(f, (k + 3) % 4) : at(f, (k + 1) % 4);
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
    const [p0 = [], p1 = [], p2 = []] = row.map((v) => pt(g.values, v));
    // Past the border the surface goes on straight
    return [comb([[2, p0], [-1, p1]]), p0, p1, p2];
  });
  const [r0 = [], r1 = []] = rows;
  const before = r0.map((p, k) => comb([[2, p], [-1, pt(r1, k)]]));
  return { points: [before, ...rows].flat(), faces: [first], at: new Map([[corner, [0, 0]], [a, [1, 0]], [d, [1, 1]], [b, [0, 1]]]) };
}

/** One level of the faces on a patch, as `refine` splits the quads of the grid `g` */
function splitPatch(patch: Patch, g: Grid, mids: Map<number, number>): void {
  const n = g.values.length;
  patch.faces = patch.faces.flatMap((fi) => {
    const f = g.faces[fi] ?? [];
    const places = f.map((v) => patch.at.get(v) ?? [0, 0]);
    const middle = (vs: number[][]): [number, number] => {
      const [s = 0, t = 0] = avg(vs);
      return [s, t];
    };
    f.forEach((v, i) => {
      const j = (i + 1) % f.length;
      patch.at.set(mids.get(edgeKey(v, at(f, j))) ?? 0, middle([places[i] ?? [0, 0], places[j] ?? [0, 0]]));
    });
    patch.at.set(n + fi, middle(places));
    return [0, 1, 2, 3].map((k) => fi * 4 + k);
  });
}

const spline = (t: number): number[] => [(1 - t) ** 3, 3 * t ** 3 - 6 * t ** 2 + 4, -3 * t ** 3 + 3 * t ** 2 + 3 * t + 1, t ** 3].map((w) => w / 6);

function onPatch(points: number[][], s: number, t: number): number[] {
  const [u, v] = [spline(s), spline(t)];
  return comb(points.map((p, k): [number, number[]] => [at(u, k % 4) * at(v, Math.floor(k / 4)), p]));
}

/** The creases a mesh asks for */
function creasesOf(me: MeshData, { attributes }: MeshData): Creases {
  const edges = new Map<number, number>();
  me.crease.forEach((c, e) => c > 0 && edges.set(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), sharpness(c)));
  const own = attributes.find((a) => a.name === CREASE_VERT && a.type === 'FLOAT' && a.domain === 'POINT');
  return { edges, points: new Map((own?.v ?? []).flatMap((c, v): [number, number][] => (c > 0 ? [[v, sharpness(c)]] : []))) };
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
function uvGrid(me: MeshData, uv: ArrayLike<number>, c: Creases, sharpened: string): { grid: Grid; creases: Creases } {
  const ids = new Map<string, number>();
  const values: number[][] = [];
  const faces: number[][] = [];
  for (let f = 0; f < me.faceCount; f++) {
    const s = at(me.loopStart, f);
    const n = at(me.loopTotal, f);
    const face: number[] = [];
    const over = turnedOver(uv, s, n);
    for (let i = 0; i < n; i++) {
      const l = s + i;
      const u = [at(uv, l * 2), at(uv, l * 2 + 1)];
      const k = `${over}${at(me.loopVert, l)}:${u[0]},${u[1]}`;
      let id = ids.get(k);
      if (id === undefined) {
        id = values.length;
        ids.set(k, id);
        values.push(u);
      }
      face.push(id);
    }
    faces.push(face);
  }
  const creases: Creases = { edges: new Map(), points: new Map() };
  if (c.edges.size || c.points.size) faces.forEach((ids, f) => {
    const vs = me.faceVerts(f);
    ids.forEach((id, i) => {
      const next = (i + 1) % vs.length;
      const [edge, point] = [c.edges.get(edgeKey(at(vs, i), at(vs, next))), c.points.get(at(vs, i))];
      if (edge) creases.edges.set(edgeKey(id, at(ids, next)), edge);
      if (point) creases.points.set(id, point);
    });
  });
  if (sharpened.includes('JUNCTIONS')) for (const v of junctions(me, faces, sharpened.includes('CONCAVE'))) creases.points.set(v, Infinity);
  return { grid: { faces, values }, creases };
}

/**
 * The UV points kept in place besides the corners: all those of a vertex where three or more meet. With `concave` also
 * the one that turns inward around a corner of another island, and the one where a seam ends
 */
function junctions(me: MeshData, faces: number[][], concave: boolean): number[] {
  // Each vertex's UV points with how many faces have them, and the vertices a seam reaches
  const own = Array.from({ length: me.vertCount }, () => new Map<number, number>());
  const sides = new Map<number, string[]>();
  faces.forEach((ids, f) => {
    const vs = me.faceVerts(f);
    ids.forEach((id, i) => {
      const next = (i + 1) % vs.length;
      const [a = 0, b = 0, q = 0] = [vs[i], vs[next], ids[next]];
      own[a]?.set(id, (own[a].get(id) ?? 0) + 1);
      const k = edgeKey(a, b);
      sides.set(k, [...(sides.get(k) ?? []), a < b ? `${id},${q}` : `${q},${id}`]);
    });
  });
  const seamed = new Set([...sides].flatMap(([k, [one, other]]) => (other !== undefined && one !== other ? edgeEnds(k) : [])));
  return own.flatMap((points, v) => {
    const all = [...points.keys()];
    if (all.length >= 3) return all;
    if (!concave) return [];
    if (all.length === 1) return seamed.has(v) ? all : [];
    return [...points.values()].includes(1) ? all.filter((id) => (points.get(id) ?? 0) > 1) : [];
  });
}

/** A grid being subdivided: the positions, or one UV map */
interface Surface {
  grid: Grid;
  rules: Rules;
  creases: Creases;
  /** On the limit surface, the corners that are not kept, which go their own way */
  corners: Corner[];
  from: Grid;
}

function surface(grid: Grid, rules: Rules, creases: Creases, limited: boolean): Surface {
  return { grid, rules, creases, corners: limited && !rules.linear && !rules.keepCorners ? openCorners(grid, creases) : [], from: grid };
}

/** One level on. Returns where the edges were split */
function subdivide(s: Surface, level: number, levels: number, quality: number): Map<number, number> {
  const next = refine(s.grid, s.rules, s.creases);
  for (const c of s.corners) {
    for (const patch of c.patches) splitPatch(patch, s.grid, next.mids);
    // Around a corner the surface is worked out from the grid `quality` levels down, and goes on as that patch
    if (level === quality && level < levels) c.patches = [cornerPatch(next, c.vertex)];
  }
  const creases = refined(s.creases, next.mids);
  s.creases = level >= quality && level < levels ? settled(creases) : creases;
  s.grid = next;
  return next.mids;
}

/** The points after the levels, moved to the limit surface when asked */
function placed({ grid, rules, creases, corners, from }: Surface, useLimit: boolean, levels: number, quality: number): number[][] {
  if (!useLimit || rules.linear) return grid.values;
  const values = limit(grid, rules, creases, quality - levels);
  for (const c of corners) {
    if (quality >= levels) values[c.vertex] = cornerPlace(from, c, quality);
    for (const patch of c.patches) for (const [v, [s, t]] of patch.at) values[v] = onPatch(patch.points, s, t);
  }
  return values;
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
  if (levels <= 0 || !me.faceCount) return me;
  const useLimit = s.useLimit && !simple;
  const pos: Rules = { linear: simple, linearBorder: false, keepCorners: s.boundarySmooth === 'PRESERVE_CORNERS' };
  // Colors and vertex groups are carried as UV maps are, and never smoothed
  const uvRules = me.uvLayers.map((l): Rules => ({ linear: simple || uvSmooth === 'NONE' || isCarried(l.name), linearBorder: uvSmooth === 'PRESERVE_BOUNDARIES', keepCorners: uvSmooth !== 'SMOOTH_ALL' }));
  const points: Grid = { faces: Array.from({ length: me.faceCount }, (_, f) => me.faceVerts(f)), values: Array.from({ length: me.vertCount }, (_, v) => me.vert(v)) };
  // On the limit surface a crease that is not wholly sharp counts for nothing past the quality
  const quality = useLimit ? s.quality : Infinity;
  let creases = s.useCreases ? creasesOf(me, given) : NO_CREASES;
  const uvs = me.uvLayers.map((l, i) => {
    const uv = uvGrid(me, l.uv, creases, uvSmooth);
    return surface(uv.grid, uvRules[i] ?? pos, uv.creases, useLimit);
  });
  // With boundary_smooth 'ALL' a corner of an open mesh is as sharp as the less creased of its edges, besides its own
  // crease
  if (!simple && !pos.keepCorners) {
    for (const c of openCorners(points, creases)) {
      const [a, b] = c.ends.map((end) => creases.edges.get(edgeKey(c.vertex, end)) ?? 0);
      const both = Math.min(a ?? 0, b ?? 0);
      if (both) creases = { edges: creases.edges, points: new Map(creases.points).set(c.vertex, c.sharp + both) };
    }
  }
  const main = surface(points, pos, creases, useLimit);
  // Which original face each face comes from
  let origin = Array.from({ length: me.faceCount }, (_, f) => f);
  // An edge stays sharp and creased in its parts
  let marks = me.edgeMarks();
  for (let i = 1; i <= levels; i++) {
    origin = main.grid.faces.flatMap((f, fi) => f.map(() => at(origin, fi)));
    const mids = subdivide(main, i, levels, quality);
    marks = new Map([...marks].flatMap(([k, mark]) => {
      const mid = mids.get(k);
      return mid === undefined ? [] : edgeEnds(k).map((v): [number, EdgeMark] => [edgeKey(v, mid), mark]);
    }));
    for (const uv of uvs) subdivide(uv, i, levels, quality);
  }
  const values = placed(main, useLimit, levels, quality);
  const uvValues = uvs.map((uv) => placed(uv, useLimit, levels, quality));
  const out = new MeshData();
  out.co = values.flat();
  main.grid.faces.forEach((f, fi) => {
    const o = at(origin, fi);
    out.addFace(f, me.sharpFace[o], me.materialIndex[o]);
  });
  out.uvLayers = me.uvLayers.map((l, i) => new UvLayer(l.name, (uvs[i]?.grid.faces ?? []).flatMap((f) => f.flatMap((p) => (uvValues[i]?.[p] ?? [0, 0]).map(Math.fround)))));
  out.activeUv = me.activeUv;
  out.renderUv = me.renderUv;
  out.calcEdges();
  out.markEdges(marks);
  return out;
}
