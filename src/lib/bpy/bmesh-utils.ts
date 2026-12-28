// bmesh.utils: single cuts of a face or an edge
import { meanValue } from './bevel-uv';
import { BMEdge, BMFace, BMVert, KINDS } from './bmesh';
import { add, at, dot, f32, scale, sub, type Vec3 } from './math';
import { BpyError, unsupported } from './scene';
import { bool, num, vec3 } from './values';

/** bmesh.utils.edge_split: a new vertex on an edge, that far from one of its ends to the other; the new edge runs from that end to it */
export function edgeSplit(edge: BMEdge, v: BMVert, factor: number): { edge: BMEdge; vert: BMVert } {
  if (v !== edge.v1 && v !== edge.v2) throw new BpyError('ValueError', 'edge_split(edge, vert): the vertex is not found in the edge');
  const { bm } = edge;
  const t = f32(Math.max(0, Math.min(1, factor)));
  const end = edge.other(v);
  const faces = bm.facesOfEdge(edge);
  const vert = bm.newVert(add(scale(v.co, 1 - t), scale(end.co, t)));
  vert.normal = [...v.normal];
  bm.setEdgeVerts(edge, edge.v1 === v ? vert : edge.v1, edge.v2 === v ? vert : edge.v2);
  const made = bm.newEdge(v, vert);
  copyEdge(edge, made);
  // Beside a face its corners say what the vertex has
  if (!faces.length) bm.meanOfVerts(vert, [v, end], [1 - t, t]);
  for (const f of faces) {
    const n = f.verts.length;
    const i = f.verts.indexOf(v);
    const forward = f.verts[(i + 1) % n] === end;
    const j = forward ? (i + 1) % n : (i + n - 1) % n;
    // It stands after the first of the two in the face; past the last corner, at the end
    const place = forward ? i + 1 : j + 1;
    for (const uv of f.uv.values()) uv.splice(place * 2, 0, ...[0, 1].map((k) => f32(at(uv, i * 2 + k) * (1 - t) + at(uv, j * 2 + k) * t)));
    bm.setFaceVerts(f, [...f.verts.slice(0, place), vert, ...f.verts.slice(place)]);
  }
  return { edge: made, vert };
}

function copyEdge(from: BMEdge, to: BMEdge): void {
  to.bm.copyTo(to, from);
  to.select = from.select;
  to.hide = from.hide;
}

/** bmesh.utils.face_split: cuts a face from one of its vertices to another, by way of points between them. The new face is given with its corner at the first vertex */
export function faceSplit(face: BMFace, a: BMVert, b: BMVert, points: Vec3[], useExisting: boolean, source: BMEdge | undefined): { face: BMFace; corner: number } {
  const fail = (what: string) => new BpyError('ValueError', `face_split(...): ${what}`);
  const { bm, verts } = face;
  const n = verts.length;
  const [from, to] = [verts.indexOf(a), verts.indexOf(b)];
  if (a === b) throw fail('vert arguments must differ');
  if (from < 0 || to < 0) throw fail('one of the verts passed is not found in the face');
  if (!points.length && ((from + 1) % n === to || (to + 1) % n === from)) throw fail('verts are adjacent in the face');
  if (!points.length && !useExisting && bm.edgeBetween(a, b)) throw unsupported('face_split(use_exist=False) between vertices that have an edge', 'Leave use_exist out: the edge there is used.');
  const uvs = new Map([...face.uv].map(([k, v]) => [k, [...v]]));
  const places = Float64Array.from(verts.flatMap((v) => v.co));
  const normal = bm.calcNormal(face);
  const made = points.map((p) => bm.newVert(p));
  const weights = points.map((p) => meanValue(places, sub(p, scale(normal, dot(sub(p, a.co), normal))), normal));
  const line = [a, ...made, b];
  line.slice(1).forEach((v, i) => {
    const before = line[i];
    if (!before || bm.edgeBetween(before, v)) return;
    // The edges beyond the first run against the cut, as Blender makes them
    const e = i > 0 ? bm.newEdge(v, before) : bm.newEdge(before, v);
    if (source) copyEdge(source, e);
  });
  // A side of the cut: the face's corners from one vertex round to the other, then the points back
  const side = (start: number, end: number, back: number[]) => {
    const old = Array.from({ length: ((end - start + n) % n) + 1 }, (_, i) => (start + i) % n);
    const first = old.indexOf(0);
    // It begins at the face's first corner where the side goes on from there, else as Blender's does
    const begin = first < 0 ? (start === 1 ? 0 : old.length - 1) : first === old.length - 1 ? first - 1 : first;
    const round = [...old.map((i) => ({ i, point: -1 })), ...back.map((point) => ({ i: -1, point }))];
    return [...round.slice(begin), ...round.slice(0, begin)];
  };
  const order = points.map((_, i) => i);
  const [kept, cut] = [side(from, to, order.toReversed()), side(to, from, order)];
  const vertsOf = (corners: typeof kept) => corners.flatMap(({ i, point }) => (point < 0 ? verts[i] : made[point]) ?? []);
  const give = (f: BMFace, corners: typeof kept) => {
    for (const [layer, uv] of uvs) f.uv.set(layer, corners.flatMap(({ i, point }) => [0, 1].map((k) => (point < 0 ? at(uv, i * 2 + k) : f32((weights[point] ?? new Float64Array()).reduce((sum, w, c) => sum + w * at(uv, c * 2 + k), 0))))));
  };
  const other = bm.newFace(vertsOf(cut), false);
  // Along the edges it takes over it stands where the face did
  other.age = face.age;
  other.smooth = face.smooth;
  other.materialIndex = face.materialIndex;
  other.normal = [...face.normal];
  for (const v of made) v.normal = [...face.normal];
  give(other, cut);
  bm.setFaceVerts(face, vertsOf(kept));
  give(face, kept);
  return { face: other, corner: other.verts.indexOf(a) };
}

const element = <T>(v: unknown, cls: new (...a: never[]) => T, what: string): T => {
  if (v instanceof cls) return v;
  throw new BpyError('TypeError', `${what}: expected a ${KINDS.find((k) => k.cls === cls)?.name}, not ${v === null || v === undefined ? 'NoneType' : typeof v}`);
};

/** A call of bmesh.utils: what it gives, a corner as its face and number */
export function runUtil(name: string, [first, ...a]: unknown[]): (BMEdge | BMVert | BMFace | { face: BMFace; corner: number })[] {
  if (name === 'edge_split') {
    const edge = element(first, BMEdge, 'edge_split(edge, vert, fac)');
    const made = edgeSplit(edge, element(a[0], BMVert, 'edge_split(edge, vert, fac)'), num(a[1], 'edge_split(edge, vert, fac)'));
    return [made.edge, made.vert];
  }
  const what = 'face_split(face, vert_a, vert_b)';
  const points = Array.isArray(a[2]) ? a[2].map((p) => vec3(p, 'face_split(…, coords)')) : [];
  const made = faceSplit(element(first, BMFace, what), element(a[0], BMVert, what), element(a[1], BMVert, what), points, bool(a[3], 'use_exist'), a[4] === null || a[4] === undefined ? undefined : element(a[4], BMEdge, what));
  return [made.face, made];
}
