// What selecting a part of a BMesh does to the parts it is made of and is part of
import { BMEdge, BMFace, BMVert, type BMElem, type BMesh, type SelectMode } from './bmesh';

/** Selects or deselects an element, and what it is made of with it: with vertices or edges selected on their own, those that others use stay. A hidden one is not selected */
export function setSelect(x: BMElem, on: boolean): void {
  if (on && x.hide) return;
  x.select = on;
  if (x instanceof BMVert) return;
  const { bm } = x;
  const edges = x instanceof BMEdge ? [x] : bm.faceEdges(x);
  const verts = x instanceof BMEdge ? [x.v1, x.v2] : x.verts;
  const mode = finest(bm);
  if (x instanceof BMFace) for (const e of edges) e.select = on || (mode === 'FACE' && bm.facesOfEdge(e).some((f) => f.select));
  for (const v of verts) v.select = on ? !v.hide : (mode !== 'VERT' && v.edges.some((e) => e.select));
}

/** Hides an element, with all that uses it and what only hidden ones use, or shows it, with what it is made of and what uses it */
export function setHide(x: BMElem, on: boolean): void {
  if (on && x.select) setSelect(x, false);
  x.hide = on;
  const { bm } = x;
  if (x instanceof BMVert) for (const e of [...x.edges, ...x.faces]) e.hide = on;
  else {
    const edges = x instanceof BMEdge ? [x] : bm.faceEdges(x);
    if (x instanceof BMEdge) for (const f of bm.facesOfEdge(x)) f.hide = on;
    else for (const e of edges) e.hide = on && bm.facesOfEdge(e).every((f) => f.hide);
    for (const v of edges.flatMap((e) => [e.v1, e.v2])) v.hide = on && v.edges.every((e) => e.hide);
  }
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
  if (mode === 'VERT') for (const e of bm.edges.all) e.select = !e.hide && e.v1.select && e.v2.select;
  for (const f of bm.faces.all) f.select = !f.hide && (mode === 'VERT' ? f.verts.every((v) => v.select) : bm.faceEdges(f).every((e) => e.select));
}

/** Selects the edges and faces whose vertices all are, or deselects those where one is not */
export function flushSelect(bm: BMesh, on: boolean): void {
  for (const e of bm.edges.all) if (e.select !== on && !(on && e.hide) && (e.v1.select && e.v2.select) === on) e.select = on;
  for (const f of bm.faces.all) if (f.select !== on && !(on && f.hide) && bm.faceEdges(f).every((e) => e.select) === on) f.select = on;
}
