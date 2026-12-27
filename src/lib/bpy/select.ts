// What selecting a part of a BMesh does to the parts it is made of and is part of
import { BMEdge, BMFace, BMVert, type BMElem, type BMesh, type SelectMode } from './bmesh';

/** Selects or deselects an element, and what it is made of with it: with vertices or edges selected on their own, those that others use stay */
export function setSelect(x: BMElem, on: boolean): void {
  x.select = on;
  if (x instanceof BMVert) return;
  const { bm } = x;
  const edges = x instanceof BMEdge ? [x] : bm.faceEdges(x);
  const verts = x instanceof BMEdge ? [x.v1, x.v2] : x.verts;
  const mode = finest(bm);
  if (x instanceof BMFace) for (const e of edges) e.select = on || (mode === 'FACE' && bm.facesOfEdge(e).some((f) => f.select));
  for (const v of verts) v.select = on || (mode !== 'VERT' && v.edges.some((e) => e.select));
}

/** Selects these elements, with what they are made of and what they make, and nothing else */
export function selectOnly(bm: BMesh, elems: Iterable<BMElem>): void {
  for (const x of [...bm.verts.all, ...bm.edges.all, ...bm.faces.all]) x.select = false;
  for (const x of elems) setSelect(x, true);
  flushMode(bm);
}

/** The elements one selects on their own */
export const ofMode = (bm: BMesh): readonly BMElem[] => ({ VERT: bm.verts, EDGE: bm.edges, FACE: bm.faces })[finest(bm)].all;

export const finest = (bm: BMesh) => (['VERT', 'EDGE'] as const).find((m) => bm.selectMode.includes(m)) ?? 'FACE';

/** Goes over to selecting other parts on their own: what is left are the selected ones of those, and what they make */
export function changeMode(bm: BMesh, to: SelectMode[]): void {
  bm.selectMode = to;
  const mode = finest(bm);
  const kept = mode === 'FACE' ? bm.faces.all.filter((f) => f.select) : bm.edges.all.filter((e) => e.select);
  if (mode !== 'VERT') {
    for (const x of [...bm.verts.all, ...bm.edges.all]) x.select = false;
    for (const x of kept) setSelect(x, true);
  }
  flushMode(bm);
}

/** Selects the edges and faces whose vertices all are, and no others; with edges selected on their own, the faces whose edges all are */
export function flushMode(bm: BMesh): void {
  const mode = finest(bm);
  if (mode === 'FACE') return;
  if (mode === 'VERT') for (const e of bm.edges.all) e.select = e.v1.select && e.v2.select;
  for (const f of bm.faces.all) f.select = mode === 'VERT' ? f.verts.every((v) => v.select) : bm.faceEdges(f).every((e) => e.select);
}

/** Selects the edges and faces whose vertices all are, or deselects those where one is not */
export function flushSelect(bm: BMesh, on: boolean): void {
  for (const e of bm.edges.all) if (e.select !== on && (e.v1.select && e.v2.select) === on) e.select = on;
  for (const f of bm.faces.all) if (f.select !== on && bm.faceEdges(f).every((e) => e.select) === on) f.select = on;
}
