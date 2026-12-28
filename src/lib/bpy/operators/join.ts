// bpy.ops.mesh: the operators of edit mode that take vertices, edges and faces out, join them and part them
import { weldVerts, type BMFace } from '../bmesh';
import { collapse, dissolveDegenerate } from '../degenerate';
import { dissolveEdges, dissolveFaces, dissolveVerts, splitEdges } from '../dissolve';
import { dissolveLimited, type Delimit } from '../dissolve-limit';
import { add, f32v, invert, scale, transformPoint, type Vec3 } from '../math';
import { unsupported } from '../scene';
import { finest, flushMode, selectOnly } from '../select';
import { chosen, edit, selection } from './mesh';
import type { OpFn } from './operator';

const middle = (places: Vec3[]): Vec3 => scale(places.reduce(add), 1 / places.length);

const dissolveChosenVerts: OpFn = edit((bm, a) => {
  for (const k of ['use_face_split', 'use_boundary_tear']) a.onlyDefault(k, false, 'Leave it out.');
  dissolveVerts(bm, chosen(bm.verts));
});
const dissolveChosenEdges = (withVerts: boolean): OpFn =>
  edit((bm, a) => {
    a.onlyDefault('use_face_split', false, 'Leave it out.');
    a.any('use_preserve_quads');
    const verts = a.bool('use_verts', withVerts);
    if (a.num('angle_threshold', Math.PI, 0, Math.PI) < 3.1415 && verts) throw unsupported(`${a.op}(angle_threshold=…)`, 'Leave it out, or pass use_verts=False and dissolve the vertices to go with bpy.ops.mesh.dissolve_verts.');
    dissolveEdges(bm, chosen(bm.edges), verts);
  });
const dissolveChosenFaces: OpFn = edit((bm, a) => {
  selectOnly(bm, [...chosen(bm.faces), ...dissolveFaces(bm, chosen(bm.faces), a.bool('use_verts', false))].filter((x) => x.alive));
});

export const JOIN_OPS: Record<string, OpFn> = {
  'mesh.merge': edit((bm, a, s, o) => {
    const type = a.enum('type', ['CENTER', 'CURSOR', 'COLLAPSE'], 'CENTER');
    a.onlyDefault('uvs', false, 'Leave it out.');
    const verts = chosen(bm.verts);
    const [first, ...rest] = verts;
    if (type === 'COLLAPSE') {
      collapse(bm, chosen(bm.edges));
    } else if (first) {
      first.co = f32v(type === 'CURSOR' ? transformPoint(invert(o.matrixWorld), s.blend.cursor) : middle(verts.map((v) => v.co)));
      bm.meanOfVerts(first, verts);
      weldVerts(bm, new Map(rest.map((v) => [v, first])), false);
    }
    selectOnly(bm, finest(bm) === 'VERT' ? verts.filter((v) => v.alive) : []);
  }),
  'mesh.dissolve_verts': dissolveChosenVerts,
  'mesh.dissolve_edges': dissolveChosenEdges(true),
  'mesh.dissolve_faces': dissolveChosenFaces,
  'mesh.dissolve_mode': (s, a) => {
    const [mode = 'VERT'] = s.blend.selectMode;
    const unused = { VERT: ['use_verts', 'angle_threshold', 'use_preserve_quads'], EDGE: ['use_boundary_tear'], FACE: ['angle_threshold', 'use_preserve_quads', 'use_face_split', 'use_boundary_tear'] };
    for (const k of unused[mode]) a.any(k);
    return { VERT: dissolveChosenVerts, EDGE: dissolveChosenEdges(false), FACE: dissolveChosenFaces }[mode](s, a);
  },
  'mesh.dissolve_limited': edit((bm, a) => {
    const delimit = a.kw.delimit === undefined ? new Set<Delimit>(['NORMAL']) : a.flags<Delimit>('delimit', ['NORMAL', 'MATERIAL', 'SEAM', 'SHARP', 'UV']);
    // Of faces that are selected, it leaves the border as it is
    const inside = (faces: BMFace[]): boolean => finest(bm) !== 'FACE' || faces.every((f) => f.select);
    const region = dissolveLimited(bm, chosen(bm.verts).filter((v) => inside(v.faces)), chosen(bm.edges).filter((e) => inside(bm.facesOfEdge(e))), a.num('angle_limit', Math.PI / 36, 0, Math.PI), a.bool('use_dissolve_boundaries', false), delimit);
    selectOnly(bm, [...selection(bm), ...region].filter((x) => x.alive));
  }, 'verts'),
  'mesh.dissolve_degenerate': edit((bm, a) => {
    dissolveDegenerate(bm, chosen(bm.edges), a.num('threshold', 1e-4, 1e-6, 50));
  }, 'edges'),
  'mesh.edge_split': edit((bm, a) => {
    const byVerts = a.enum('type', ['EDGE', 'VERT'], 'EDGE') === 'VERT';
    const cut = byVerts ? bm.edges.all.filter((e) => e.v1.select || e.v2.select) : chosen(bm.edges);
    splitEdges(bm, cut);
    if (byVerts) flushMode(bm);
  })
};
