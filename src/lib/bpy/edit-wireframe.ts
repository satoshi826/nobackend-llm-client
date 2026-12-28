// bmesh.ops.wireframe: the beams of the Wireframe modifier along the edges of some faces
import { deleteGeom, type BMesh, type BMFace } from './bmesh';
import { carry } from './carry';
import { UP } from './math';
import { wireframe } from './mod-wireframe';
import { evalContext } from './modifiers';
import { Obj } from './scene';
import { Settings } from './settings';

/** Adds the beams and gives their faces. With replace the vertices whose faces have all their corners on the given ones go */
export function wireframeFaces(bm: BMesh, faces: BMFace[], settings: Record<string, unknown>, replace: boolean): BMFace[] {
  const { me, restore } = carry(bm.toMesh());
  const normals = bm.verts.all.map((v) => v.normal);
  const given = faces.toSorted((a, b) => a.index - b.index);
  me.leaveFaces(given.map((f) => f.index));
  // The beams go by the normals that vertices and faces have at the time: those of the whole mesh, and old ones where it has moved since
  me.vertexNormals = () => normals;
  me.faceNormal = (f) => given[f]?.normal ?? UP;
  const slots = Array.from({ length: 1 + me.materialIndex.reduce((a, b) => Math.max(a, b), 0) }, () => null);
  const beams = restore(wireframe(me, new Settings(new Map(Object.entries({ ...settings, use_replace: true }))), { ...evalContext(new Obj(null)), slotsOf: () => slots }));
  const before = new Set(bm.faces.all);
  const marks = beams.edgeMarks();
  // Edges run as the faces that make them do
  beams.dropEdges();
  beams.select = beams.flags(false);
  bm.fromMesh(beams);
  bm.creased ||= settings.use_crease === true;
  const made = bm.faces.all.filter((f) => !before.has(f));
  for (const e of new Set(made.flatMap((f) => bm.faceEdges(f)))) e.crease = marks.get(e.v1.index, e.v2.index)?.crease ?? 0;
  if (replace) {
    const on = new Set(faces.flatMap((f) => f.verts));
    deleteGeom(bm, [...on].filter((v) => v.faces.every((f) => f.verts.every((c) => on.has(c)))), 'VERTS');
  }
  return made;
}
