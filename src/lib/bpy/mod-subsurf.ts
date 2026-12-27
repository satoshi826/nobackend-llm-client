// The Subdivision Surface modifier: Catmull-Clark as Blender 5.3 evaluates it with OpenSubdiv, each level split into
// quads, the last moved to the limit surface; UVs refined on their own islands, linear along island borders
import { CREASE_VERT } from './attributes';
import { isCarried, UvLayer } from './columns';
import { at } from './math';
import { edgeEnds, edgeKey, MeshData, type EdgeMark } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { unsupported, type Obj } from './scene';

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
    if (rule === 'crease') {
      // OpenSubdiv leaves the corner of an open mesh where it is after as many levels as the quality says
      const way = fs.length === 1 && es.length === 2 ? 1 - 4 ** -levels : 1;
      return comb([[way / 6, pt(g.values, whole[0]?.to ?? v)], [1 - way / 3, p], [way / 6, pt(g.values, whole[1]?.to ?? v)]]);
    }
    const k = es.length;
    const d = k * (k + 5);
    return comb([[(k * k) / d, p], ...es.map((e): [number, number[]] => [4 / d, pt(g.values, e.a === v ? e.b : e.a)]), ...fs.map((f): [number, number[]] => [1 / d, pt(g.values, at(f, (f.indexOf(v) + 2) % 4))])]);
  });
}

/** The creases a mesh asks for */
function creasesOf(me: MeshData, { attributes }: MeshData): Creases {
  const edges = new Map<number, number>();
  me.crease.forEach((c, e) => c > 0 && edges.set(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), sharpness(c)));
  const own = attributes.find((a) => a.name === CREASE_VERT && a.type === 'FLOAT' && a.domain === 'POINT');
  const points = new Map((own?.v ?? []).flatMap((c, v): [number, number][] => (c > 0 ? [[v, sharpness(c)]] : [])));
  // A vertex with only two edges is as sharp as the less sharp of them
  if (edges.size) {
    const ofVert = Array.from({ length: me.vertCount }, (): number[] => []);
    me.edges.forEach((v, i) => ofVert[v]?.push(edges.get(edgeKey(at(me.edges, i - (i % 2)), at(me.edges, i - (i % 2) + 1))) ?? 0));
    ofVert.forEach((s, v) => {
      const least = Math.min(...s);
      if (s.length === 2 && least > (points.get(v) ?? 0)) points.set(v, least);
    });
  }
  return { edges, points };
}

/** The UV points of a mesh, one per vertex and UV, shared by the corners that have both, and the creases between them */
function uvGrid(me: MeshData, uv: ArrayLike<number>, c: Creases): { grid: Grid; creases: Creases } {
  const ids = new Map<string, number>();
  const values: number[][] = [];
  const faces: number[][] = [];
  for (let f = 0; f < me.faceCount; f++) {
    const s = at(me.loopStart, f);
    const face: number[] = [];
    for (let i = 0; i < at(me.loopTotal, f); i++) {
      const l = s + i;
      const u = [at(uv, l * 2), at(uv, l * 2 + 1)];
      const k = `${at(me.loopVert, l)}:${u[0]},${u[1]}`;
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
  return { grid: { faces, values }, creases };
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
  if (!simple && uvSmooth !== 'PRESERVE_BOUNDARIES' && uvSmooth !== 'NONE' && me.uvLayers.some((l) => !isCarried(l.name))) throw unsupported(`SubsurfModifier.uv_smooth '${uvSmooth}'`, 'Use PRESERVE_BOUNDARIES or NONE.');
  const useLimit = s.useLimit && !simple;
  const pos: Rules = { linear: simple, linearBorder: false, keepCorners: s.boundarySmooth === 'PRESERVE_CORNERS' };
  // Colors and vertex groups are carried as UV maps are, and never smoothed
  const uvRules = me.uvLayers.map((l): Rules => ({ linear: simple || uvSmooth === 'NONE' || isCarried(l.name), linearBorder: true, keepCorners: true }));
  // Past the quality, a corner of an open mesh (a vertex of one face) smoothed and moved to the limit is evaluated from
  // OpenSubdiv's patches, which this does not reproduce
  if (useLimit && !pos.keepCorners && levels > s.quality) {
    const faces = Array.from({ length: me.vertCount }, () => 0);
    for (const v of me.loopVert) faces[v] = at(faces, v) + 1;
    const edges = Array.from({ length: me.vertCount }, () => 0);
    for (const v of me.edges) edges[v] = at(edges, v) + 1;
    if (faces.some((n, v) => n === 1 && at(edges, v) === 2)) throw unsupported("Subdivision on the limit surface to more levels than its quality, with boundary_smooth 'ALL', at a corner of an open mesh (a vertex on one face only)", "Raise quality to the levels, set boundary_smooth to 'PRESERVE_CORNERS', or use_limit_surface to False.");
  }
  let g: Grid = { faces: Array.from({ length: me.faceCount }, (_, f) => me.faceVerts(f)), values: Array.from({ length: me.vertCount }, (_, v) => me.vert(v)) };
  // On the limit surface a crease that is not wholly sharp counts for nothing past the quality
  const quality = useLimit ? s.quality : Infinity;
  let creases = s.useCreases ? creasesOf(me, given) : NO_CREASES;
  let uvs = me.uvLayers.map((l) => uvGrid(me, l.uv, creases));
  // Which original face each face comes from
  let origin = Array.from({ length: me.faceCount }, (_, f) => f);
  // An edge stays sharp and creased in its parts
  let marks = me.edgeMarks();
  for (let i = 0; i < levels; i++) {
    const after = (c: Creases, mids: Map<number, number>) => (i + 1 >= quality && i + 1 < levels ? settled(refined(c, mids)) : refined(c, mids));
    const next = refine(g, pos, creases);
    marks = new Map([...marks].flatMap(([k, mark]) => {
      const mid = next.mids.get(k);
      return mid === undefined ? [] : edgeEnds(k).map((v): [number, EdgeMark] => [edgeKey(v, mid), mark]);
    }));
    creases = after(creases, next.mids);
    origin = g.faces.flatMap((f, fi) => f.map(() => at(origin, fi)));
    uvs = uvs.map(({ grid, creases: own }, k) => {
      const uv = refine(grid, uvRules[k] ?? pos, own);
      return { grid: uv, creases: after(own, uv.mids) };
    });
    g = next;
  }
  const values = useLimit ? limit(g, pos, creases, quality - levels) : g.values;
  const uvValues = uvs.map(({ grid, creases: own }, k) => (useLimit && uvRules[k] && !uvRules[k].linear ? limit(grid, uvRules[k], own, quality - levels) : grid.values));
  const out = new MeshData();
  out.co = values.flat();
  g.faces.forEach((f, fi) => {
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
