// The Subdivision Surface modifier: Catmull-Clark as Blender 5.3 evaluates it with OpenSubdiv, each level split into
// quads, the last moved to the limit surface; UVs refined on their own islands, linear along island borders
import { at } from './math';
import { edgeKey, MeshData } from './mesh';
import type { Settings } from './modifiers';
import { isCarried } from './carry';
import { unsupported } from './scene';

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

/** The edges of a grid by their two points, with the faces on each */
function edgesOf(g: Grid): Map<number, { a: number; b: number; faces: number[] }> {
  const m = new Map<number, { a: number; b: number; faces: number[] }>();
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

/** One level: the face's points, then the edges' and the old points moved; each corner of a face becomes a quad */
function refine(g: Grid, r: Rules): Grid & { mids: Map<number, number> } {
  const n = g.values.length;
  const edges = edgesOf(g);
  const facePts = g.faces.map((f) => avg(f.map((v) => pt(g.values, v))));
  // The point on each edge
  const mids = new Map<number, number>();
  const values: number[][] = [];
  const border = (e: { faces: number[] }) => e.faces.length !== 2;
  // Old points
  const vEdges = Array.from({ length: n }, (): { a: number; b: number; faces: number[] }[] => []);
  for (const e of edges.values()) {
    vEdges[e.a]?.push(e);
    vEdges[e.b]?.push(e);
  }
  const vFaces = Array.from({ length: n }, (): number[] => []);
  g.faces.forEach((f, fi) => f.forEach((v) => vFaces[v]?.push(fi)));
  for (let v = 0; v < n; v++) {
    const p = pt(g.values, v);
    const es = vEdges[v] ?? [];
    const bes = es.filter(border);
    if (!es.length || r.linear) values.push(p);
    else if (bes.length) {
      if (r.linearBorder || bes.length !== 2 || (r.keepCorners && (vFaces[v]?.length ?? 0) === 1)) values.push(p);
      else {
        const [e1, e2] = bes.map((e) => pt(g.values, e.a === v ? e.b : e.a));
        values.push(comb([[1 / 8, e1 ?? p], [6 / 8, p], [1 / 8, e2 ?? p]]));
      }
    } else {
      const k = es.length;
      const F = avg((vFaces[v] ?? []).map((f) => pt(facePts, f)));
      const R = avg(es.map((e) => avg([pt(g.values, e.a), pt(g.values, e.b)])));
      values.push(comb([[1 / k, F], [2 / k, R], [(k - 3) / k, p]]));
    }
  }
  // Face points
  for (const fp of facePts) values.push(fp);
  // Edge points
  for (const [k, e] of edges) {
    mids.set(k, values.length);
    const mid = avg([pt(g.values, e.a), pt(g.values, e.b)]);
    values.push(border(e) || r.linear ? mid : avg([pt(g.values, e.a), pt(g.values, e.b), ...e.faces.map((f) => pt(facePts, f))]));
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

/** The points moved onto the limit surface of a mesh of quads */
function limit(g: Grid, r: Rules): number[][] {
  const edges = edgesOf(g);
  const n = g.values.length;
  const nbr = Array.from({ length: n }, (): number[] => []);
  const bnbr = Array.from({ length: n }, (): number[] => []);
  for (const e of edges.values()) {
    nbr[e.a]?.push(e.b);
    nbr[e.b]?.push(e.a);
    if (e.faces.length !== 2) {
      bnbr[e.a]?.push(e.b);
      bnbr[e.b]?.push(e.a);
    }
  }
  const opposite = Array.from({ length: n }, (): number[] => []);
  const faceCount = Array.from({ length: n }, () => 0);
  for (const f of g.faces)
    f.forEach((v, i) => {
      opposite[v]?.push(at(f, (i + 2) % 4));
      faceCount[v] = at(faceCount, v) + 1;
    });
  return g.values.map((p, v) => {
    const ns = nbr[v] ?? [];
    const bs = bnbr[v] ?? [];
    if (!ns.length) return p;
    if (bs.length) {
      if (r.linearBorder || bs.length !== 2 || (r.keepCorners && at(faceCount, v) === 1)) return p;
      return comb([[1 / 6, pt(g.values, at(bs, 0))], [4 / 6, p], [1 / 6, pt(g.values, at(bs, 1))]]);
    }
    const k = ns.length;
    const d = k * (k + 5);
    return comb([[(k * k) / d, p], ...ns.map((u): [number, number[]] => [4 / d, pt(g.values, u)]), ...(opposite[v] ?? []).map((u): [number, number[]] => [1 / d, pt(g.values, u)])]);
  });
}

/** The UV points of a mesh: one per vertex and UV, shared by the corners that have both */
function uvGrid(me: MeshData, uv: number[]): { grid: Grid } {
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
  return { grid: { faces, values } };
}

export function subsurf(me: MeshData, s: Settings): MeshData {
  const levels = Math.round(s.num('levels'));
  if (levels <= 0 || !me.faceCount) return me;
  const simple = s.str('subdivision_type') === 'SIMPLE';
  const uvSmooth = s.str('uv_smooth');
  if (!simple && uvSmooth !== 'PRESERVE_BOUNDARIES' && uvSmooth !== 'NONE' && me.uvLayers.some((l) => !isCarried(l.name))) throw unsupported(`SubsurfModifier.uv_smooth '${uvSmooth}'`, 'Use PRESERVE_BOUNDARIES or NONE.');
  const useLimit = s.bool('use_limit_surface') && !simple;
  const pos: Rules = { linear: simple, linearBorder: false, keepCorners: s.str('boundary_smooth') === 'PRESERVE_CORNERS' };
  // Colors and vertex groups are carried as UV maps are, and never smoothed
  const uvRules = me.uvLayers.map((l): Rules => ({ linear: simple || uvSmooth === 'NONE' || isCarried(l.name), linearBorder: true, keepCorners: true }));
  // A corner of an open mesh (a vertex of one face) smoothed and moved to the limit: OpenSubdiv evaluates it from its
  // patches, which this does not reproduce
  if (useLimit && !pos.keepCorners) {
    const faces = Array.from({ length: me.vertCount }, () => 0);
    for (const v of me.loopVert) faces[v] = at(faces, v) + 1;
    const edges = Array.from({ length: me.vertCount }, () => 0);
    for (const v of me.edges) edges[v] = at(edges, v) + 1;
    if (faces.some((n, v) => n === 1 && at(edges, v) === 2)) throw unsupported("Subdivision on the limit surface with boundary_smooth 'ALL' at a corner of an open mesh (a vertex on one face only)", "Set boundary_smooth to 'PRESERVE_CORNERS', or use_limit_surface to False.");
  }
  let g: Grid = { faces: Array.from({ length: me.faceCount }, (_, f) => me.faceVerts(f)), values: Array.from({ length: me.vertCount }, (_, v) => me.vert(v)) };
  let uvs = me.uvLayers.map((l) => uvGrid(me, l.uv).grid);
  // Which original face each face comes from
  let origin = Array.from({ length: me.faceCount }, (_, f) => f);
  // A sharp edge stays sharp in its parts
  let sharp = me.sharpPairs();
  for (let i = 0; i < levels; i++) {
    const next = refine(g, pos);
    sharp = sharp.flatMap(([a, b]): [number, number][] => {
      const mid = next.mids.get(edgeKey(a, b));
      return mid === undefined ? [] : [[a, mid], [mid, b]];
    });
    origin = g.faces.flatMap((f, fi) => f.map(() => at(origin, fi)));
    uvs = uvs.map((u, k) => refine(u, uvRules[k] ?? pos));
    g = next;
  }
  const values = useLimit ? limit(g, pos) : g.values;
  const uvValues = uvs.map((u, k) => (useLimit && uvRules[k] && !uvRules[k].linear ? limit(u, uvRules[k]) : u.values));
  const out = new MeshData();
  for (const v of values) out.co.push(...v.map(Math.fround));
  g.faces.forEach((f, fi) => {
    out.loopStart.push(out.loopVert.length);
    out.loopTotal.push(4);
    out.loopVert.push(...f);
    const o = at(origin, fi);
    out.sharpFace.push(me.sharpFace[o] ?? false);
    out.materialIndex.push(me.materialIndex[o] ?? 0);
  });
  out.uvLayers = me.uvLayers.map((l, i) => ({ name: l.name, uv: (uvs[i]?.faces ?? []).flatMap((f) => f.flatMap((p) => (uvValues[i]?.[p] ?? [0, 0]).map(Math.fround))) }));
  out.activeUv = me.activeUv;
  out.calcEdges();
  out.sharpen(sharp);
  return out;
}
