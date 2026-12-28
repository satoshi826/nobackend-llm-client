// The Boolean modifier on Manifold (manifold-3d, given to installBpy): the object's mesh and the operand's (or the
// union of a collection's), moved into the object's space, cut into triangles that remember their face; the result's
// triangles of one face join back into as few faces as they can. Each new face keeps its source face's
// material, shading and UVs (interpolated where the face was cut)
import { readingFace } from './bevel-uv';
import { carriedOf, carry, colorLayers, groupOf, isOfColors, isOfCorners, isOfVertices, restoreCarried, type Carried } from './carry';
import { isCarried, UvLayer } from './columns';
import { angle, at, cross, dot, length, normalize, polygonNormal, sub, type Vec3 } from './math';
import { MeshData, type EdgeMark } from './mesh';
import type { EvalContext, Settings } from './modifiers';
import { evalNotes } from './eval-notes';
import { lidsOf, openResult, type Cut } from './boolean-open';
import { facingOut } from './solid-parts';
import { triangulate } from './polyfill';
import { EdgeMap } from './rows';
import { TriTree } from './tri-tree';
import { BpyError, Collection, Obj, unsupported, type Material } from './scene';

/** What this uses of Manifold's module */
export interface ManifoldLib {
  Mesh: new (o: { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array; faceID?: Uint32Array; mergeFromVert?: Uint32Array; mergeToVert?: Uint32Array }) => ManifoldMesh;
  Manifold: { new (m: ManifoldMesh): Solid; union(solids: Solid[]): Solid };
}
interface ManifoldMesh {
  merge(): unknown;
  numTri: number;
  vertProperties: Float32Array;
  triVerts: Uint32Array;
  faceID: Uint32Array;
}
interface Solid {
  add(o: Solid): Solid;
  subtract(o: Solid): Solid;
  intersect(o: Solid): Solid;
  getMesh(): ManifoldMesh;
  status(): string;
  isEmpty(): boolean;
  volume(): number;
  decompose(): Solid[];
  delete(): void;
}

/** Whether a module is Manifold's, as far as what this uses of it goes */
export function isManifoldLib(m: unknown): m is ManifoldLib {
  return typeof m === 'object' && m !== null && 'Mesh' in m && typeof m.Mesh === 'function' && 'Manifold' in m && typeof m.Manifold === 'function';
}

const EMPTY: Cut = { numTri: 0, vertProperties: new Float32Array(), triVerts: new Uint32Array(), faceID: new Uint32Array() };

let lib: ManifoldLib | undefined;
export function setManifold(m: ManifoldLib): void {
  lib = m;
}

interface Source {
  me: MeshData;
  /** The first face ID of this mesh */
  base: number;
  /** The result's material index of each of this mesh's */
  materials: Map<number, number>;
}

export function boolean(me: MeshData, s: Settings, ctx: EvalContext, o: Obj, given: MeshData): MeshData {
  const operands: MeshData[] = [];
  // What only the operands have goes on in the result too, except for groups, which are the object's
  const own = carriedOf(given);
  const beside: Carried = { colors: [], groups: [], shapes: [], attributes: [] };
  const take = (m: MeshData): void => {
    const more = carriedOf(m);
    const names = new Map([...own.colors, ...own.attributes, ...given.attributes, ...beside.colors, ...beside.attributes].map((a) => [a.name, a]));
    const fresh = <T extends { name: string; type: string; domain: string }>(list: T[]): T[] => list.filter((a) => {
      const has = names.get(a.name);
      if (has && (has.type !== a.type || has.domain !== a.domain)) throw unsupported(`The Boolean modifier on two meshes whose attributes "${a.name}" are of different types or domains`, 'Give one of them another name.');
      return !has;
    });
    beside.colors.push(...fresh(more.colors));
    beside.attributes.push(...fresh([...more.attributes, ...m.attributes.filter((a) => a.domain === 'EDGE')]));
    const { me: carried } = carry(m);
    carried.slots = m.slots;
    operands.push(carried);
  };
  const target = s.get('operand_type') === 'COLLECTION' ? s.get('collection') : s.get('object');
  if (s.get('operand_type') === 'COLLECTION') {
    if (target instanceof Collection) for (const o of target.allObjects()) {
      const m = ctx.meshOf(o);
      if (m) take(m);
    }
  } else if (target instanceof Obj) {
    const m = ctx.meshOf(target);
    if (m) take(m);
  }
  const solver = s.str('solver');
  const white = new Set(solver === 'FLOAT' ? [...own.colors, ...beside.colors].flatMap(colorLayers) : []);
  const out = combined(me, operands, { operation: s.str('operation'), self: s.bool('use_self'), transfer: s.str('material_mode') === 'TRANSFER', simple: solver === 'MANIFOLD', exact: solver === 'EXACT', float: solver === 'FLOAT', white, slots: ctx.slotsOf(me) }, o ? ` on ${o.name}` : '');
  restoreCarried(out, { ...beside, attributes: beside.attributes.filter((a) => a.domain !== 'EDGE') });
  return out;
}

/**
 * How meshes are combined. self: the first mesh's parts are made one too, where they run through each other, as those of
 * the others always are. simple: vertices the meshes had go too where nothing bends at them. exact: as Blender's exact
 * solver, which gives a vertex of a later mesh what the one of its number has, counted from the first mesh on. float: as
 * its float solver, which gives the corners of a face that was cut nothing of a script's own where no mesh has a UV map
 * or colors of corners. white: the layers of colors, which are 1 where there is none to take, not 0. slots: the first
 * mesh's materials
 */
export interface Combination {
  operation: string;
  transfer: boolean;
  simple: boolean;
  self?: boolean;
  exact?: boolean;
  float?: boolean;
  white?: Set<string>;
  slots: (Material | null)[];
}

/** who: what a warning says after "the Boolean" */
export function combined(me: MeshData, operands: MeshData[], how: Combination, who = ''): MeshData {
  const L = lib;
  if (!L) throw unsupported('The Boolean modifier here', 'Manifold did not load: build the shape without a Boolean.');
  if (!operands.length) return me;
  const sources: Source[] = [];
  let base = 0;
  let inward = false;
  let open = false;
  const op = how.operation;
  const solid = (m: MeshData, other: boolean): Solid[] => {
    const cutter = other && op === 'DIFFERENCE';
    sources.push({ me: m, base, materials: new Map() });
    const tris: number[] = [];
    const ids: number[] = [];
    for (let f = 0; f < m.faceCount; f++) {
      const t = triangulate(m, f);
      for (const l of t) tris.push(at(m.loopVert, l));
      for (let i = 0; i < t.length / 3; i++) ids.push(base + f);
    }
    // Vertices at one place count as one: a text's front, back and sides meet without sharing any
    const [mergeFromVert, mergeToVert] = coincident(m);
    const same = new Map([...mergeFromVert].map((v, i) => [v, at(mergeToVert, i)]));
    // Lids over the openings make a solid of it, and are left out of the result
    const lids = lidsOf(m, tris, (v) => same.get(v) ?? v);
    lids.forEach((l, i) => l.tris.forEach((v, k) => {
      tris.push(v);
      if (k % 3 === 0) ids.push(base + m.faceCount + i);
    }));
    base += m.faceCount + lids.length;
    open ||= lids.length > 0;
    const places = [...m.co, ...lids.flatMap((l) => l.top)];
    const out = facingOut(places, tris, ids, (v) => same.get(v) ?? v, cutter && !lids.length);
    inward ||= out.dropped;
    if (out.dropped && !out.tris.length) return [];
    const mesh = new L.Mesh({ numProp: 3, vertProperties: Float32Array.from(places), triVerts: Uint32Array.from(out.tris), faceID: Uint32Array.from(out.ids), mergeFromVert, mergeToVert });
    mesh.merge();
    const failed = (why: string) => new BpyError('RuntimeError', `Boolean: a mesh cannot be cut (${why}): some of its edges have more than two faces, or two that face opposite ways. bmesh.ops.recalc_face_normals turns those.`);
    let r: Solid;
    try {
      r = new L.Manifold(mesh);
    } catch (e) {
      throw failed(e instanceof Error ? e.message : String(e));
    }
    if (r.status() !== 'NoError') throw failed(r.status());
    return [lids.length || (!other && !how.self) ? r : asOne(L, r)];
  };
  const [a] = solid(me, false);
  const others = operands.flatMap((m) => solid(m, true));
  // Not Blender's: a Boolean that leaves nothing or cuts nothing is most likely a cutter in the wrong place
  if (inward) evalNotes.add(`Warning: the Boolean${who} does not cut where the cutter's faces point inward. bmesh.ops.recalc_face_normals or reverse_faces turns them.`);
  if (!a) return me;
  const b = others.length > 1 ? L.Manifold.union(others) : others[0];
  const alike = (x: number, y: number) => Math.abs(x - y) <= 1e-6 * Math.max(x, 1e-12);
  const done: Solid[] = [];
  const by = (kind: string): Solid => {
    const r = !b ? a : kind === 'UNION' ? a.add(b) : kind === 'INTERSECT' ? a.intersect(b) : a.subtract(b);
    done.push(r);
    return r;
  };
  let [cut, idle]: [Cut, boolean] = [EMPTY, false];
  if (open && b) {
    const ownerOf = (id: number) => {
      const k = sources.findLastIndex((x) => id >= x.base);
      const f = id - (sources[k]?.base ?? 0);
      const src = sources[k]?.me;
      return src && f < src.faceCount ? { mesh: k && 1, normal: polygonNormal(src.faceVerts(f).map((v) => src.vert(v))) } : undefined;
    };
    let split = false;
    ({ cut, idle, split } = openResult(by('UNION').getMesh(), by('INTERSECT').getMesh(), op, ownerOf, [[new TriTree(me)], operands.map((m) => new TriTree(m))]));
    if (split) evalNotes.add(`Note: the Boolean${who} goes through an opening of a mesh, and what goes through is taken or left as a whole. Blender may choose otherwise: close the mesh.`);
  } else {
    const r = by(op);
    cut = r.getMesh();
    idle = alike(a.volume(), r.volume());
  }
  if (!cut.numTri) evalNotes.add(`Warning: the Boolean${who} leaves nothing.`);
  else if (!inward && op === 'DIFFERENCE' && idle) evalNotes.add(`Warning: the Boolean${who} cuts nothing: the cutter does not reach the mesh.`);
  const slots = joinSlots(sources, how.slots, how.transfer);
  const out = fromManifold(cut, sources, me, how);
  out.slots = slots;
  for (const x of new Set([a, b, ...done, ...others])) x?.delete();
  return out;
}

/** A solid whose parts run through each other as one. A hollow one stays as it is, whose inside is a part of its own */
function asOne(L: ManifoldLib, solid: Solid): Solid {
  const parts = solid.decompose();
  if (parts.length < 2 || parts.some((p) => p.volume() < 0)) {
    for (const p of parts) p.delete();
    return solid;
  }
  const one = L.Manifold.union(parts);
  for (const p of [solid, ...parts]) p.delete();
  return one;
}

/** The vertices at the place of an earlier one, and which that is */
function coincident(m: MeshData): [Uint32Array, Uint32Array] {
  const first = new Map<string, number>();
  const from: number[] = [];
  const to: number[] = [];
  for (let v = 0; v < m.vertCount; v++) {
    const place = m.vert(v).join();
    const same = first.get(place);
    if (same === undefined) first.set(place, v);
    else {
      from.push(v);
      to.push(same);
    }
  }
  return [Uint32Array.from(from), Uint32Array.from(to)];
}

/**
 * The result's material slots: the object's, then those only the operands have. A mesh without a slot counts as one
 * with an empty slot, so that a material appended after the Boolean goes to the slot after it. TRANSFER gives a face its
 * own material; INDEX looks for it among the object's own and else leaves the slot number, or the first slot when there
 * is no such
 */
function joinSlots([self, ...operands]: Source[], own: (Material | null)[], transfer: boolean): (Material | null)[] {
  const slotsOf = (x: Source) => (x.me.slots?.length ? x.me.slots : [null]);
  const given = operands.flatMap(slotsOf);
  const slots = [...(transfer ? new Set(own) : own)];
  if (!slots.length) slots.push(null);
  for (const m of given) if (!slots.includes(m) && !(transfer && m === null)) slots.push(m);
  const empty = slots.every((m) => m === null);
  if (transfer) own.forEach((m, i) => self?.materials.set(i, slots.indexOf(m)));
  for (const { me, materials } of operands) for (const i of new Set(me.materialIndex)) {
    const m = me.slots?.[i];
    if (empty) materials.set(i, 0);
    else if (transfer && m === null) throw unsupported("BooleanModifier.material_mode 'TRANSFER' with an empty material slot on the cutter", 'Give the slot a material.');
    else if (m && (transfer || own.includes(m))) materials.set(i, slots.indexOf(m));
    else if (m !== undefined && !transfer && i >= own.length) materials.set(i, 0);
  }
  return slots;
}

/** The result as faces */
function fromManifold(m: Cut, sources: Source[], self: MeshData, { simple, exact, float, white }: Combination): MeshData {
  const out = new MeshData();
  out.co = m.vertProperties;
  // The mesh's own UV maps, then those only the others have
  out.uvLayers = [...new Set([self, ...sources.map((x) => x.me)].flatMap((x) => x.uvLayers.map((l) => l.name)))].map((name) => new UvLayer(name));
  out.activeUv = self.activeUv;
  out.renderUv = self.renderUv;
  // The triangles of each source face, in the order they come
  const groups = new Map<number, number[]>();
  for (let t = 0; t < m.numTri; t++) {
    const id = at(m.faceID, t);
    const g = groups.get(id);
    if (g) g.push(t);
    else groups.set(id, [t]);
  }
  const tv = (t: number, i: number) => at(m.triVerts, t * 3 + i);
  const parts = [...groups].sort((x, y) => x[0] - y[0]).flatMap(([id, tris]) => {
    const src = sources.findLast((x) => id >= x.base);
    return src && id - src.base < src.me.faceCount ? [{ src, f: id - src.base, faces: joinTriangles(delaunay(tris.map((t) => [tv(t, 0), tv(t, 1), tv(t, 2)]), (v) => out.vert(v)), (a, b) => length(sub(out.vert(a), out.vert(b)))) }] : [];
  });
  // The sources' own vertices, by their place: the first of each source, the second of each, ...
  const place = (v: Vec3) => v.join();
  const own = new Map<string, number>();
  sources.forEach((x, k) => {
    for (let v = 0; v < x.me.vertCount; v++) own.set(place(x.me.vert(v)), v * sources.length + k);
  });
  const ownOf = Array.from({ length: out.vertCount }, (_, v) => own.get(place(out.vert(v))));
  dropStraight(out, parts.flatMap((x) => x.faces), (v) => !simple && ownOf[v] !== undefined);
  // A face starts at the first corner of its source that it has: one that was not cut is as it was
  for (const { src, f, faces } of parts) {
    const corners = src.me.faceVerts(f).map((v) => place(src.me.vert(v)));
    for (const face of faces) {
      const places = face.map((v) => place(out.vert(v)));
      const start = places.indexOf(corners.find((c) => places.includes(c)) ?? '');
      if (start > 0) face.push(...face.splice(0, start));
    }
  }
  // The sources' vertices come first, then the new ones as the faces meet them
  const used = [...new Set(parts.flatMap((x) => x.faces.flat()))];
  const order = [...used.filter((v) => ownOf[v] !== undefined).sort((a, b) => (ownOf[a] ?? 0) - (ownOf[b] ?? 0)), ...used.filter((v) => ownOf[v] === undefined)];
  const kept = new Map(order.map((v, i) => [v, i]));
  out.co = order.flatMap((v) => out.vert(v));
  const none = out.uvLayers.map((l) => (white?.has(l.name) ? [1, 1] : [0, 0]));
  const ofVertices = verticesOf(sources, out.uvLayers, order.map((v) => ownOf[v]), exact === true, none);
  const bare = float && out.uvLayers.every((l) => isCarried(l.name) && !isOfColors(l.name));
  const marks = new EdgeMap<EdgeMark>();
  const marksOf = new Map(sources.map((x) => [x, x.me.marked ? x.me.edgeMarks() : undefined]));
  for (const { src, f, faces } of parts) {
    const markAt = marksOn(src.me, f, marksOf.get(src));
    const uvAt = readingFace(src.me, f);
    const material = src.me.materialIndex[f] ?? 0;
    const corners = src.me.faceVerts(f).map((v) => place(src.me.vert(v)));
    for (const face of faces) {
      const vs = face.map((v) => kept.get(v) ?? 0);
      const isCut = bare && (vs.length !== corners.length || vs.some((v, i) => place(out.vert(v)) !== corners[i]));
      if (markAt) vs.forEach((v, i) => {
        const w = at(vs, (i + 1) % vs.length);
        const mark = markAt(out.vert(v), out.vert(w));
        if (mark) marks.set(v, w, mark);
      });
      out.addFace(vs, src.me.sharpFace[f], src.materials.get(material) ?? material);
      out.uvLayers.forEach((l, i) => {
        const own = ofVertices[i];
        if (own) {
          for (const v of vs) l.add(at(own, v * 2), at(own, v * 2 + 1));
          return;
        }
        const sl = isCut && isOfCorners(l.name) ? undefined : src.me.uvLayers.find((x) => x.name === l.name);
        for (const v of vs) l.add(...(sl ? uvAt(sl.uv, out.vert(v)) : (none[i] ?? [])));
      });
    }
  }
  out.calcEdges();
  out.markEdges((a, b) => marks.get(a, b));
  return out;
}

/**
 * For each layer that carries what vertices have, the numbers of the result's: a source's own vertex, given as its number
 * times the count of sources and its source, has its own, and one made by the cut what `none` says
 */
function verticesOf(sources: Source[], layers: UvLayer[], owns: (number | undefined)[], exact: boolean, none: number[][]): (number[] | undefined)[] {
  if (!layers.some((l) => isOfVertices(l.name))) return [];
  const first = sources.map((_, k) => sources.slice(0, k).reduce((n, x) => n + x.me.vertCount, 0));
  // A corner of each vertex of all the sources
  const corners = sources.flatMap(({ me }) => {
    const at0: number[] = Array.from({ length: me.vertCount }, () => -1);
    me.loopVert.forEach((v, l) => (at0[v] = l));
    return at0.map((l) => ({ me, l }));
  });
  return layers.map(({ name }, i) => {
    if (!isOfVertices(name)) return undefined;
    const group = groupOf(name) !== undefined;
    const uvs = new Map(sources.map(({ me }) => [me, me.uvLayers.find((l) => l.name === name)?.uv ?? []]));
    return owns.flatMap((own) => {
      const from = own === undefined ? undefined : corners[Math.floor(own / sources.length) + (exact ? 0 : at(first, own % sources.length))];
      const uv = from && uvs.get(from.me);
      const x = uv ? at(uv, from.l * 2) : 0;
      // A weight of 0 takes the vertex out of the group
      return uv && (x || !group) ? [x, at(uv, from.l * 2 + 1)] : (none[i] ?? []);
    });
  });
}

/** What a source face's edge says that a piece from one point to another is part of; nothing for a face without marked edges */
function marksOn(me: MeshData, f: number, marks?: EdgeMap<EdgeMark>): ((p: Vec3, q: Vec3) => EdgeMark | undefined) | undefined {
  if (!marks) return undefined;
  const vs = me.faceVerts(f);
  const sides = vs.flatMap((v, i) => {
    const w = at(vs, (i + 1) % vs.length);
    const mark = marks.get(v, w);
    const [a, along] = [me.vert(v), sub(me.vert(w), me.vert(v))];
    // Shares of the edge's length: how far along it a point is, and how far from it
    const [size, near] = [dot(along, along) || 1, 1e-5];
    const on = (p: Vec3) => {
      const [d, t] = [sub(p, a), dot(sub(p, a), along) / size];
      return t > -near && t < 1 + near && length(cross(d, along)) / size < near;
    };
    return mark ? [{ mark, on }] : [];
  });
  return sides.length ? (p, q) => sides.find(({ on }) => on(p) && on(q))?.mark : undefined;
}

/**
 * Takes out the vertices of a border or between two faces only where their edge runs almost straight on, as it does where it crosses
 * the cut of a source face into triangles
 */
function dropStraight(m: MeshData, faces: number[][], stays: (v: number) => boolean): void {
  const around = new Map<number, number[][]>();
  for (const f of faces) for (const v of f) {
    const list = around.get(v);
    if (list) list.push(f);
    else around.set(v, [f]);
  }
  for (const [v, [f, g, more]] of around) {
    if (!f || more || f === g || f.length < 4 || (g && g.length < 4) || stays(v)) continue;
    const i = f.indexOf(v);
    const [a, b] = [at(f, (i + f.length - 1) % f.length), at(f, (i + 1) % f.length)];
    if (dot(normalize(sub(m.vert(v), m.vert(a))), normalize(sub(m.vert(b), m.vert(v)))) <= 0.9999) continue;
    f.splice(i, 1);
    g?.splice(g.indexOf(v), 1);
  }
}

/**
 * The triangles of a flat face with several holes, their edges turned until the two angles across from each are together
 * no more than a half turn. The edges that stay between holes hold back a Bevel's width, the more the shorter and more
 * slanting they are. A face with one hole gets the edges Blender gives it as it is
 */
function delaunay(tris: number[][], co: (v: number) => Vec3): number[][] {
  const across = (p: number, a: number, b: number) => angle(sub(co(a), co(p)), sub(co(b), co(p)));
  // Which triangle has an edge in this direction
  const by = new Map<string, number>();
  const put = (f: number) => tris[f]?.forEach((a, i, t) => by.set(`${a} ${at(t, (i + 1) % 3)}`, f));
  tris.forEach((_, f) => put(f));
  const todo = [...by.keys()];
  // A turn never comes back but for rounding, which the limit ends
  for (let left = todo.length * 20; todo.length && left > 0; left--) {
    const [a = 0, b = 0] = (todo.pop() ?? '').split(' ').map(Number);
    const f = by.get(`${a} ${b}`), g = by.get(`${b} ${a}`);
    if (f === undefined || g === undefined) continue;
    const p = tris[f]?.find((v) => v !== a && v !== b) ?? 0, q = tris[g]?.find((v) => v !== a && v !== b) ?? 0;
    if (across(p, a, b) + across(q, a, b) <= Math.PI + 1e-4) continue;
    by.delete(`${a} ${b}`);
    by.delete(`${b} ${a}`);
    tris[f] = [p, a, q];
    tris[g] = [q, b, p];
    put(f);
    put(g);
    todo.push(`${p} ${a}`, `${a} ${q}`, `${q} ${b}`, `${b} ${p}`);
  }
  return tris;
}

/**
 * Triangles joined into as few faces as go without a vertex twice in one, over the longest edges first: a face with a
 * hole becomes two around it
 */
function joinTriangles(tris: number[][], length: (a: number, b: number) => number): number[][] {
  // The face each triangle has become part of
  const joined = tris.map((_, i) => i);
  const faceOf = (i: number): number => {
    let f = i;
    while (at(joined, f) !== f) f = at(joined, f);
    joined[i] = f;
    return f;
  };
  const loops: (number[] | undefined)[] = tris.map((t) => [...t]);
  const across = new EdgeMap<number>();
  const inner: { a: number; b: number; f: number; g: number; length: number }[] = [];
  tris.forEach((t, f) => {
    for (let i = 0; i < 3; i++) {
      const a = at(t, i), b = at(t, (i + 1) % 3);
      const g = across.get(a, b);
      if (g === undefined) across.set(a, b, f);
      else inner.push({ a, b, f, g, length: length(a, b) });
    }
  });
  for (const { a, b, f, g } of inner.sort((x, y) => y.length - x.length)) {
    const from = faceOf(f), to = faceOf(g);
    const A = loops[from], B = loops[to];
    if (from === to || !A || !B) continue;
    // The run of edges the two share, from its first corner in A to its last, which B has the other way round
    const cornerAt = (l: number[], i: number) => at(l, (i + 2 * l.length) % l.length);
    let [start, end, shared] = [A.indexOf(a), A.indexOf(b), 2];
    let [otherStart, otherEnd] = [B.indexOf(a), B.indexOf(b)];
    const least = Math.min(A.length, B.length);
    for (; shared < least && cornerAt(A, end + 1) === cornerAt(B, otherEnd - 1); shared++) {
      end = (end + 1) % A.length;
      otherEnd = (otherEnd - 1 + B.length) % B.length;
    }
    for (; shared < least && cornerAt(A, start - 1) === cornerAt(B, otherStart + 1); shared++) {
      start = (start - 1 + A.length) % A.length;
      otherStart = (otherStart + 1) % B.length;
    }
    const inB = new Set(B);
    if (A.reduce((n, v) => n + (inB.has(v) ? 1 : 0), 0) !== shared) continue;
    const part = (l: number[], first: number, last: number) => (first <= last ? l.slice(first, last) : [...l.slice(first), ...l.slice(0, last)]);
    loops[to] = [...part(A, end, start), ...part(B, otherStart, otherEnd)];
    loops[from] = undefined;
    joined[from] = to;
  }
  return loops.flatMap((l) => {
    if (!l) return [];
    const first = l.indexOf(l.reduce((x, y) => Math.min(x, y)));
    return [[...l.slice(first), ...l.slice(0, first)]];
  });
}
