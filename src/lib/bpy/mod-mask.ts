// The Mask modifier: the vertices of a vertex group that weigh more than the threshold stay (the others with invert),
// with the edges and faces whose vertices all stay. With use_smooth, edges and faces are cut where the weight crosses
// the threshold instead
import { carriedAttributes, carriedValues, groupOf, restoreCarried } from './carry';
import { UvLayer } from './columns';
import { add, at, f32, normalize, scale, type Vec3 } from './math';
import { MeshData } from './mesh';
import type { Settings } from './modifiers';
import { EdgeMap } from './rows';

/** What an element of the result is mixed of: elements of the mesh, each with its share */
type Mix = [number, number][];

const mixed = (mix: Mix, of: (i: number) => number): number => mix.reduce((sum, [i, share]) => sum + share * of(i), 0);

export function mask(me: MeshData, s: Settings): MeshData {
  if (s.str('mode') !== 'VERTEX_GROUP') return me;
  // A mesh with no weights at all is all hidden, or with invert all shown, whatever group is named
  const weighted = me.groups.some((g) => g.w.some((w) => w >= 0));
  if (!weighted) return s.bool('invert_vertex_group') ? me : new MeshData();
  const group = me.groups.find((g) => g.name === s.str('vertex_group'));
  if (!group) return me;
  const weight = (v: number) => Math.max(0, at(group.w, v));
  const threshold = s.num('threshold');
  const smooth = s.bool('use_smooth');
  const stays = Array.from({ length: me.vertCount }, (_, v) => (weight(v) > threshold) !== s.bool('invert_vertex_group'));

  const verts: Mix[] = [];
  const place = new Map<number, number>();
  stays.forEach((kept, v) => kept && place.set(v, verts.push([[v, 1]]) - 1));
  const edges: { a: number; b: number; from: number }[] = [];
  const cuts: typeof edges = [];
  /** The vertex that cuts an edge, and how far along the edge from its first end */
  const cut = new EdgeMap<{ vert: number; from: number; t: number }>();
  for (let e = 0; e < me.edges.length / 2; e++) {
    const a = at(me.edges, e * 2);
    const b = at(me.edges, e * 2 + 1);
    if (stays[a] && stays[b]) edges.push({ a: place.get(a) ?? 0, b: place.get(b) ?? 0, from: e });
    else if (smooth && (stays[a] || stays[b])) {
      const t = (threshold - weight(a)) / (weight(b) - weight(a));
      const vert = verts.push([[a, 1 - t], [b, t]]) - 1;
      cut.set(a, b, { vert, from: a, t });
      cuts.push({ a: vert, b: place.get(stays[a] ? a : b) ?? 0, from: e });
    }
  }

  interface Face {
    verts: number[];
    corners: Mix[];
    from: number;
  }
  const faces: Face[] = [];
  const parts: Face[] = [];
  for (let f = 0; f < me.faceCount; f++) {
    const vs = me.faceVerts(f);
    const start = at(me.loopStart, f);
    const n = vs.length;
    const first = vs.findIndex((v) => !stays[v]);
    if (first < 0) faces.push({ verts: vs.map((v) => place.get(v) ?? 0), corners: vs.map((_, i): Mix => [[start + i, 1]]), from: f });
    if (first < 0 || !smooth) continue;
    // Around the face from a corner that goes: each run of corners that stay is a face, closed by the two cuts
    let part: Face = { verts: [], corners: [], from: f };
    for (let k = 0; k < n; k++) {
      const i = (first + k) % n;
      const j = (i + 1) % n;
      const a = at(vs, i);
      const b = at(vs, j);
      if (stays[a]) {
        part.verts.push(place.get(a) ?? 0);
        part.corners.push([[start + i, 1]]);
      }
      if (stays[a] === stays[b]) continue;
      const c = cut.get(a, b);
      if (!c) continue;
      const t = c.from === a ? c.t : 1 - c.t;
      part.verts.push(c.vert);
      part.corners.push([[start + i, 1 - t], [start + j, t]]);
      if (stays[a]) {
        if (part.verts.length > 2) parts.push(part);
        part = { verts: [], corners: [], from: f };
      }
    }
  }
  faces.push(...parts);

  const out = new MeshData();
  for (const mix of verts) {
    const along = (k: number) => f32(mixed(mix, (v) => at(me.co, v * 3 + k)));
    out.addVert(along(0), along(1), along(2));
  }
  for (const { a, b, from } of [...edges, ...cuts]) out.addEdge(a, b, me.markOf(from));
  for (const face of faces) out.addFace(face.verts, me.sharpFace[face.from], me.materialIndex[face.from]);
  out.calcEdges();

  // The UV maps, and what else vertices, faces and corners carry
  const carried = carriedValues(me);
  const ofElement = (v: ArrayLike<number>, mix: Mix) => [0, 1].map((k) => mixed(mix, (i) => at(v, i * 2 + k)));
  // A vertex cut into an edge is in none of the groups it would weigh nothing in
  const ofVertex = ({ name, v }: { name: string; v: ArrayLike<number> }, mix: Mix) => {
    const out = ofElement(v, mix);
    return mix.length > 1 && out[0] === 0 && groupOf(name) !== undefined ? [0, 0] : out;
  };
  out.uvLayers = me.uvLayers.map((l) => new UvLayer(l.name, faces.flatMap((face) => face.corners.flatMap((mix) => ofElement(l.uv, mix).map(f32)))));
  for (const l of carried) {
    out.uvLayers.push(new UvLayer(l.name, faces.flatMap((face) => face.corners.flatMap((mix, i) => (l.domain === 'POINT' ? ofVertex(l, verts[at(face.verts, i)] ?? []) : ofElement(l.v, l.domain === 'FACE' ? [[face.from, 1]] : mix))))));
  }
  const { colors, groups, shapes, activeColor, renderColor, activeGroup, activeUv, renderUv } = me;
  restoreCarried(out, { colors, groups, shapes, attributes: carriedAttributes(me) }, (v, name) => {
    const l = carried.find((x) => x.name === name);
    return l?.domain === 'POINT' ? ofVertex(l, verts[v] ?? []) : [0, 0];
  });
  if (me.hasCustomNormals) {
    const own = me.cornerNormals();
    out.setNormals(faces.flatMap((face) => face.corners.map((mix) => normalize(mix.reduce<Vec3>((sum, [l, share]) => add(sum, scale(own[l] ?? [0, 0, 1], share)), [0, 0, 0])))));
  }
  // Those of the edges are there where an edge is
  for (const { name, type, domain } of me.attributes) if (domain === 'EDGE' && !out.attributes.some((a) => a.name === name)) out.attributes.push({ name, type, domain, v: [] });
  return Object.assign(out, { activeColor, renderColor, activeGroup, activeUv, renderUv });
}
