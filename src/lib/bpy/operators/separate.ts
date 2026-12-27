// bpy.ops.mesh.separate: parts of a mesh go to objects of their own
import type { Session } from '../api';
import { BMesh, BMEdge, BMFace, BMVert, deleteGeom, type BMElem } from '../bmesh';
import { BpyError, Mesh, type Obj } from '../scene';
import type { OpArgs } from './args';
import { copyObjects } from './duplicate';
import { everything, selection } from './mesh';
import { CANCELLED, editedMeshes, FINISHED } from './operator';

interface Part {
  verts: BMVert[];
  edges: BMEdge[];
  faces: BMFace[];
}
const partOf = (geom: BMElem[]): Part => ({ verts: geom.filter((x) => x instanceof BMVert), edges: geom.filter((x) => x instanceof BMEdge), faces: geom.filter((x) => x instanceof BMFace) });

/** Moves elements of an object's mesh, in the order given, to a new object beside it, as it is but for that */
function takeAway(s: Session, o: Obj, me: Mesh, bm: BMesh, { verts, edges, faces }: Part): Mesh {
  const own = new BMesh();
  own.fromMesh(bm.toMesh());
  const same = <T extends BMElem>(all: readonly T[], part: T[]) => part.flatMap((x) => all[x.index] ?? []);
  const [vs, es, fs] = [same(own.verts.all, verts), same(own.edges.all, edges), same(own.faces.all, faces)];
  const [ofVerts, ofEdges, ofFaces] = [new Set(vs), new Set(es), new Set(fs)];
  for (const f of own.faces.all) if (!ofFaces.has(f)) own.killFace(f);
  for (const e of own.edges.all) if (!ofEdges.has(e)) own.killLooseEdge(e);
  for (const v of own.verts.all) if (!ofVerts.has(v)) own.killVert(v);
  own.verts.arrange(vs);
  own.edges.arrange(es);
  own.faces.arrange(fs);
  for (const x of [...vs, ...es, ...fs]) x.select = false;
  deleteGeom(bm, faces, 'FACES');
  for (const e of edges) if (e.alive && !bm.facesOfEdge(e).length) bm.killLooseEdge(e);
  for (const v of verts) if (v.alive && !v.edges.length) bm.killVert(v);
  const part = s.blend.newMesh(me.name);
  part.materials = [...me.materials];
  const { activeUv, renderUv, activeColor, renderColor, activeGroup } = me.data;
  part.data = Object.assign(own.toMesh(), { activeUv, renderUv, activeColor, renderColor, activeGroup });
  s.blend.nameKeys(part);
  for (const c of copyObjects(s.blend, [o], true).values()) {
    c.data = part;
    c.mode = 'OBJECT';
    s.blend.viewLayer.selected.add(c);
  }
  return part;
}

/** What hangs together, in the order of the first vertex of each, and in each as it is met going on from the vertex met last */
function pieces(bm: BMesh): Part[] {
  const seen = new Set<BMVert>();
  return bm.verts.all.flatMap((start) => {
    if (seen.has(start)) return [];
    const [verts, edges, faces] = [new Set([start]), new Set<BMEdge>(), new Set<BMFace>()];
    const next = [start];
    for (let v = next.pop(); v; v = next.pop()) for (const e of v.edges) {
      if (edges.has(e)) continue;
      edges.add(e);
      for (const { face } of bm.loopsOfEdge(e)) faces.add(face);
      const w = e.other(v);
      if (!verts.has(w)) next.push(w);
      verts.add(w);
    }
    for (const v of verts) seen.add(v);
    return [{ verts: [...verts], edges: [...edges], faces: [...faces] }];
  });
}

/** The faces of each material, with what they are made of, in the order of the first of each */
function byMaterial(bm: BMesh): Map<number, BMFace[]> {
  const of = new Map<number, BMFace[]>();
  for (const f of bm.faces.all) of.set(f.materialIndex, [...(of.get(f.materialIndex) ?? []), f]);
  return of;
}
function whole(bm: BMesh, faces: BMFace[]): Part {
  const [verts, edges] = [new Set(faces.flatMap((f) => f.verts)), new Set(faces.flatMap((f) => bm.faceEdges(f)))];
  return { verts: bm.verts.all.filter((v) => verts.has(v)), edges: bm.edges.all.filter((e) => edges.has(e)), faces };
}

function separate(s: Session, { o, me, bm }: { o: Obj; me: Mesh; bm: BMesh }, type: 'SELECTED' | 'MATERIAL' | 'LOOSE'): boolean {
  if (type === 'SELECTED') {
    const geom = selection(bm);
    if (!geom.length) return false;
    takeAway(s, o, me, bm, partOf(geom));
    return true;
  }
  if (type === 'LOOSE') {
    const [, ...more] = pieces(bm);
    for (const part of more) takeAway(s, o, me, bm, part);
    return more.length > 0;
  }
  const groups = [...byMaterial(bm)];
  const last = groups.pop();
  if (!last || !groups.length) return false;
  for (const [i, faces] of groups) {
    const part = takeAway(s, o, me, bm, whole(bm, faces));
    part.materials = part.materials.slice(i, i + 1);
    part.data.materialIndex.fill(0);
  }
  me.materials = me.materials.slice(last[0], last[0] + 1);
  for (const f of last[1]) f.materialIndex = 0;
  return true;
}

/** Whether it made any object. What stays is not selected any more */
function separated(s: Session, of: { o: Obj; me: Mesh; bm: BMesh }, type: 'SELECTED' | 'MATERIAL' | 'LOOSE'): boolean {
  const done = separate(s, of, type);
  if (done) for (const x of everything(of.bm)) x.select = false;
  return done;
}

export function separateOp(s: Session, a: OpArgs): string[] {
  const type = a.enum('type', ['SELECTED', 'MATERIAL', 'LOOSE'], 'SELECTED');
  if (s.blend.mode === 'EDIT') {
    const edited = editedMeshes(s, a.op);
    if (type === 'SELECTED' && !edited.some(({ bm }) => bm.verts.all.some((v) => v.select))) throw new BpyError('RuntimeError', 'Error: Nothing selected');
    const done = edited.filter((e) => separated(s, e, type));
    return done.length ? FINISHED : CANCELLED;
  }
  if (type === 'SELECTED') throw new BpyError('RuntimeError', 'Error: Selection not supported in object mode');
  const done = s.blend.selectedObjects().filter((o) => {
    const { data: me } = o;
    if (!(me instanceof Mesh)) return false;
    const bm = new BMesh();
    bm.fromMesh(me.data);
    if (!separated(s, { o, me, bm }, type)) return false;
    const { activeUv, renderUv, activeColor, renderColor, activeGroup, groups } = me.data;
    me.data = Object.assign(bm.toMesh(), { activeUv, renderUv, activeColor, renderColor, activeGroup });
    me.data.groups.forEach((g, i) => Object.assign(g, { id: groups[i]?.id ?? g.id, name: groups[i]?.name ?? g.name }));
    return true;
  });
  return done.length ? FINISHED : CANCELLED;
}
