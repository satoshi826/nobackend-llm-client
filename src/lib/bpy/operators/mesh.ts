// bpy.ops.mesh and bpy.ops.uv
import type { Session } from '../api';
import { BMesh, deleteGeom, removeDoubles } from '../bmesh';
import { closedLoops, copyUvs, fillLoops, fillVerts, joinFaces, loaded, write } from '../edit';
import { flushMode } from '../select';
import { identity, type Mat4 } from '../math';
import { createCircle, createCone, createCube, createGrid, createIcosphere, createUvSphere, torusMesh, type Fill } from '../primitives';
import { subdivideEdges } from '../subdivide';
import { smartProject } from '../uv-smart';
import { OpArgs } from './args';
import { addObject, CANCELLED, editedMesh, FINISHED, type OpFn } from './operator';

/** What mesh.delete takes of the selection, and how, for each type */
const DELETE = {
  VERT: ['verts', 'VERTS'],
  EDGE: ['edges', 'EDGES'],
  FACE: ['faces', 'FACES'],
  EDGE_FACE: ['edges', 'EDGES_FACES'],
  ONLY_FACE: ['faces', 'FACES_ONLY']
} as const;

/** An operator of edit mode: it works on a BMesh of the edited mesh, which is written back unless it did nothing */
const edit =
  (run: (bm: BMesh, a: OpArgs, s: Session) => string[] | void): OpFn =>
  (s, a) => {
    const me = editedMesh(s, a.op).data;
    const bm = loaded(me, s.blend.viewLayer.active?.activeShape);
    const result = run(bm, a, s) ?? FINISHED;
    if (result === FINISHED) write(me, bm);
    return result;
  };

export const MESH_OPS: Record<string, OpFn> = {
  'mesh.select_all': edit((bm, a) => {
    const action = a.enum('action', ['TOGGLE', 'SELECT', 'DESELECT', 'INVERT'], 'TOGGLE');
    const on = action === 'TOGGLE' ? !bm.verts.all.some((v) => v.select) : action === 'SELECT';
    for (const x of [...bm.verts.all, ...bm.edges.all, ...bm.faces.all]) x.select = action === 'INVERT' ? !x.select : on;
    if (action === 'INVERT') flushMode(bm);
  }),
  'mesh.delete': edit((bm, a) => {
    const type = a.enum('type', ['VERT', 'EDGE', 'FACE', 'EDGE_FACE', 'ONLY_FACE'], 'VERT');
    const [of, context] = DELETE[type];
    deleteGeom(bm, bm[of].all.filter((x) => x.select), context);
  }),
  'mesh.edge_face_add': edit((bm) => {
    const verts = bm.verts.all.filter((v) => v.select);
    const open = bm.edges.all.filter((e) => e.select && bm.facesOfEdge(e).length < 2);
    if (!open.length && verts.length === 2 && verts[0] && verts[1]) {
      bm.newEdge(verts[0], verts[1], false).select = true;
      return FINISHED;
    }
    const loops = open.length ? closedLoops(bm, open) : undefined;
    // A loop around faces that have no other vertices is not filled: they become one
    const around = loops?.some((l) => l.some((v) => v.faces.some((f) => f.verts.every((x) => l.includes(x)))));
    const joined = !loops || around ? joinFaces(bm, bm.faces.all.filter((f) => f.select)) : undefined;
    if (joined) {
      joined.select = true;
      return FINISHED;
    }
    const filled = loops && !around;
    const made = filled ? fillLoops(bm, loops, 0, false) : [fillVerts(bm, verts)].flatMap((f) => f ?? []);
    if (!made.length) return CANCELLED;
    for (const f of made) {
      f.select = true;
      const beside = new Set(bm.faceEdges(f).flatMap((e) => bm.facesOfEdge(e)).filter((g) => g !== f));
      // A filled loop looks as the first of the faces beside it; where there are none, it turns against its edges
      const [next] = filled ? bm.faces.all.filter((g) => beside.has(g)) : beside;
      if (next) {
        f.smooth = next.smooth;
        if (filled) f.materialIndex = next.materialIndex;
      } else if (open.length) {
        const [last, first, ...rest] = f.verts;
        if (first && last) bm.setFaceVerts(f, [first, last, ...rest.reverse()]);
      }
      copyUvs(bm, f);
    }
    return FINISHED;
  }),
  'mesh.subdivide': edit((bm, a) => {
    for (const k of ['smoothness', 'fractal']) a.onlyDefault(k, 0, 'Leave it out, and move the vertices afterwards.');
    a.onlyDefault('ngon', true, 'Leave it out.');
    a.enum('quadcorner', ['INNERVERT', 'PATH', 'STRAIGHT_CUT', 'FAN'], 'STRAIGHT_CUT', ['STRAIGHT_CUT']);
    for (const k of ['fractal_along_normal', 'seed']) a.any(k);
    for (const x of subdivideEdges(bm, bm.edges.all.filter((e) => e.select), a.int('number_cuts', 1, 1, 100), true).inner) x.select = true;
    flushMode(bm);
  }),
  'mesh.remove_doubles': edit((bm, a, s) => {
    a.bool('use_unselected', false);
    a.bool('use_sharp_edge_from_normals', false);
    const before = bm.verts.size;
    removeDoubles(bm, bm.verts.all.filter((v) => v.select), a.num('threshold', 0.0001));
    s.messages.push(`Info: Removed ${before - bm.verts.size} vertice(s)`);
  }),
  'uv.smart_project': (s, a) => {
    const me = editedMesh(s, a.op);
    const angleLimit = a.num('angle_limit', (66 * Math.PI) / 180, 0, Math.PI / 2);
    a.enum('margin_method', ['SCALED', 'ADD', 'FRACTION'], 'SCALED');
    a.enum('rotate_method', ['AXIS_ALIGNED', 'AXIS_ALIGNED_X', 'AXIS_ALIGNED_Y'], 'AXIS_ALIGNED_Y');
    const margin = a.num('island_margin', 0, 0, 1);
    a.num('area_weight', 0, 0, 1);
    a.bool('correct_aspect', true);
    a.bool('scale_to_bounds', false);
    smartProject(me.data, { angleLimit, margin });
    return FINISHED;
  },
  'mesh.primitive_cube_add': (s, a) => primitive(s, a, 'Cube', (bm, m) => createCube(bm, m, a.num('size', 2, 0), a.bool('calc_uvs', true))),
  'mesh.primitive_plane_add': (s, a) => primitive(s, a, 'Plane', (bm, m) => createGrid(bm, m, 1, 1, a.num('size', 2, 0) / 2, a.bool('calc_uvs', true))),
  'mesh.primitive_grid_add': (s, a) => primitive(s, a, 'Grid', (bm, m) => createGrid(bm, m, a.int('x_subdivisions', 10, 1) , a.int('y_subdivisions', 10, 1), a.num('size', 2, 0) / 2, a.bool('calc_uvs', true))),
  'mesh.primitive_circle_add': (s, a) => primitive(s, a, 'Circle', (bm, m) => createCircle(bm, m, a.int('vertices', 32, 3), a.num('radius', 1, 0), a.enum('fill_type', ['NOTHING', 'NGON', 'TRIFAN'], 'NOTHING'), a.bool('calc_uvs', true))),
  'mesh.primitive_cylinder_add': (s, a) =>
    primitive(s, a, 'Cylinder', (bm, m) => {
      const r = a.num('radius', 1, 0);
      return createCone(bm, m, a.int('vertices', 32, 3), r, r, a.num('depth', 2, 0), a.enum<Fill>('end_fill_type', ['NOTHING', 'NGON', 'TRIFAN'], 'NGON'), a.bool('calc_uvs', true));
    }),
  'mesh.primitive_cone_add': (s, a) =>
    primitive(s, a, 'Cone', (bm, m) => createCone(bm, m, a.int('vertices', 32, 3), a.num('radius1', 1, 0), a.num('radius2', 0, 0), a.num('depth', 2, 0), a.enum<Fill>('end_fill_type', ['NOTHING', 'NGON', 'TRIFAN'], 'NGON'), a.bool('calc_uvs', true))),
  'mesh.primitive_uv_sphere_add': (s, a) => primitive(s, a, 'Sphere', (bm, m) => createUvSphere(bm, m, a.int('segments', 32, 3), a.int('ring_count', 16, 3), a.num('radius', 1, 0), a.bool('calc_uvs', true))),
  'mesh.primitive_ico_sphere_add': (s, a) =>
    primitive(s, a, 'Icosphere', (bm, m) => {
      const calcUvs = a.bool('calc_uvs', true);
      return createIcosphere(bm, m, a.int('subdivisions', 2, 1, 10), a.num('radius', 1, 0), calcUvs);
    }),
  'mesh.primitive_torus_add': (s, a) => {
    const majorSeg = a.int('major_segments', 48, 3);
    const minorSeg = a.int('minor_segments', 12, 3);
    const mode = a.enum('mode', ['MAJOR_MINOR', 'EXT_INT'], 'MAJOR_MINOR');
    let major = a.num('major_radius', 1, 0);
    let minor = a.num('minor_radius', 0.25, 0);
    const absMajor = a.num('abso_major_radius', 1.25, 0);
    const absMinor = a.num('abso_minor_radius', 0.75, 0);
    if (mode === 'EXT_INT') {
      minor = (absMajor - absMinor) * 0.5;
      major = absMajor - minor;
    }
    a.bool('generate_uvs', true);
    const me = s.blend.newMesh('Torus');
    me.data = torusMesh(major, minor, majorSeg, minorSeg);
    // Blender names the object after its mesh here, whose name may be a numbered one
    return addObject(s, me.name, me, a);
  }
};

/** The primitive operators: the mesh built in a BMesh through the object's own space, then given to a new object */
function primitive(s: Session, a: OpArgs, name: string, build: (bm: BMesh, m: Mat4) => unknown): unknown {
  const bm = new BMesh();
  if (a.bool('calc_uvs', true)) bm.uvLayers.push('UVMap');
  build(bm, identity());
  const me = s.blend.newMesh(name);
  me.data = bm.toMesh();
  me.data.sharpFace = me.data.sharpFace.map(() => true);
  // A new primitive is all selected, as in Blender
  me.data.select = undefined;
  return addObject(s, name, me, a);
}

