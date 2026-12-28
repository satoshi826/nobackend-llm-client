// The Build modifier: the mesh as far as the scene's frame has built it, face by face; with no face due yet, edge by
// edge, and with no edge due either, vertex by vertex
import { clock } from './clock';
import { UvLayer } from './columns';
import { at, f32 } from './math';
import { MeshData } from './mesh';
import type { Settings } from './modifiers';

export function build(me: MeshData, s: Settings): MeshData {
  const done = Math.min(1, Math.max(0, f32((clock.frame() - s.num('frame_start')) / s.num('frame_duration'))));
  const share = s.bool('use_reverse') ? f32(1 - done) : done;
  const due = (n: number): number[] => Array.from({ length: Math.floor(f32(n * share)) }, (_, i) => i);
  const faces = due(me.faceCount);
  const edgeCount = me.edges.length / 2;
  let edges = faces.length ? [] : due(edgeCount);
  const out = new MeshData();
  // The vertices stand in the order in which what is built reaches them
  const places = new Map<number, number>();
  const place = (v: number): number => {
    const got = places.get(v);
    if (got !== undefined) return got;
    places.set(v, places.size);
    out.keepVert(me, v);
    return places.size - 1;
  };
  const corners = faces.map((f) => me.faceVerts(f).map(place));
  for (const e of edges) for (const v of [at(me.edges, e * 2), at(me.edges, e * 2 + 1)]) place(v);
  // Beside the faces come all edges between the vertices reached
  if (faces.length) edges = Array.from({ length: edgeCount }, (_, e) => e).filter((e) => places.has(at(me.edges, e * 2)) && places.has(at(me.edges, e * 2 + 1)));
  else if (!edges.length) due(me.vertCount).forEach(place);
  for (const e of edges) out.addEdge(place(at(me.edges, e * 2)), place(at(me.edges, e * 2 + 1)), me.markOf(e));
  faces.forEach((f, i) => out.addFace(corners[i] ?? [], me.sharpFace[f], me.materialIndex[f]));
  out.calcEdges();
  const loops = faces.flatMap((f) => me.faceVerts(f).map((_, i) => at(me.loopStart, f) + i));
  out.uvLayers = me.uvLayers.map((l) => new UvLayer(l.name, loops.flatMap((x) => [at(l.uv, x * 2), at(l.uv, x * 2 + 1)])));
  if (me.hasCustomNormals) {
    const own = me.cornerNormals();
    out.setNormals(loops.map((l) => own[l] ?? [0, 0, 1]));
  }
  const { activeUv, renderUv } = me;
  return Object.assign(out, { activeUv, renderUv });
}
