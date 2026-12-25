// bpy.ops.mesh and bpy.ops.uv
import type { Session } from '../api';
import { addAttribute, attributesOf, CREASE_EDGE, CREASE_VERT } from '../attributes';
import { BMesh, BMFace, BMVert, deleteGeom, removeDoubles, SELECT_MODES, type BMElem, type SelectMode } from '../bmesh';
import { contextualCreate, loaded, write } from '../edit';
import { changeMode, flushMode } from '../select';
import { extrudeEdges, extrudeFaceRegion } from '../extrude';
import { add, f32, identity, invert, length, normalize, normalMatrix, scale, scaling, transformDir, translation, UP, type Mat4, type Vec3 } from '../math';
import { unsupported } from '../scene';
import { createCircle, createCone, createCube, createGrid, createIcosphere, createUvSphere, torusMesh, type Fill } from '../primitives';
import { subdivideEdges } from '../subdivide';
import { smartProject } from '../uv-smart';
import { sequence, vec3 } from '../values';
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
    const bm = loaded(me, s.blend.selectMode, s.blend.viewLayer.active?.activeShape);
    const result = run(bm, a, s) ?? FINISHED;
    if (result === FINISHED) write(me, bm);
    return result;
  };

const AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], UP];

/** Extrudes the selected elements, of which the vertices come first where they are what one selects, else the edges, which leaves the copies selected, and gives the vertices of those */
function extrudeSelected(bm: BMesh, a: OpArgs, modes: SelectMode[]): BMVert[] {
  const flip = a.bool('use_normal_flip', false);
  a.onlyDefault('use_dissolve_ortho_edges', false, 'Leave it off.');
  a.bool('mirror', false);
  const all = [...bm.verts.all, ...bm.edges.all, ...bm.faces.all];
  const edges = bm.edges.all.filter((e) => e.select);
  const verts = bm.verts.all.filter((v) => v.select);
  const alone = verts.filter((v) => !v.edges.some((e) => e.select));
  const faces = bm.faces.all.filter((f) => f.select);
  const region = (from: BMElem[]) => extrudeFaceRegion(bm, from, { normalFlip: flip }).geom;
  const geom = faces.length ? region([...(modes.includes('VERT') ? verts : alone), ...edges, ...faces]) : [...region(alone), ...extrudeEdges(bm, edges).filter((x) => !(x instanceof BMFace))];
  for (const x of all) x.select = false;
  for (const x of geom) x.select = true;
  return geom.filter((x) => x instanceof BMVert);
}

/** How far transform.translate moves the selected vertices of the edited mesh, in the mesh's own space */
function offsetOf(bm: BMesh, a: OpArgs, world: Mat4): Vec3 {
  const value = a.vec('value', [0, 0, 0]);
  const types = ['GLOBAL', 'LOCAL', 'NORMAL', 'GIMBAL', 'VIEW', 'CURSOR', 'PARENT'] as const;
  const asked = a.kw.orient_type !== undefined;
  const type = a.enum('orient_type', types, 'GLOBAL', ['GLOBAL', 'LOCAL', 'NORMAL']);
  const given = a.take('orient_matrix');
  // The axes given are those of a kind of orientation, and count where it is the one asked for
  const counts = asked === (a.kw.orient_matrix_type !== undefined);
  const axes = a.enum('orient_matrix_type', types, 'GLOBAL') === type && counts && given !== undefined ? sequence(given, 3, 'orient_matrix').map((r) => vec3(r, 'orient_matrix')) : undefined;
  for (const k of ['use_proportional_edit', 'snap', 'cursor_transform', 'texture_space', 'use_automerge_and_split']) a.onlyDefault(k, false, 'Leave it off.');
  // The rest say how the mouse and the view take part
  for (const k of a.remaining()) a.any(k);
  const back = invert(world);
  const along = ([x = UP, y = UP, z = UP]: Vec3[]): Vec3 => transformDir(back, add(add(scale(x, value[0]), scale(y, value[1])), scale(z, value[2])));
  if (axes) return along(axes);
  if (type === 'GLOBAL') return transformDir(back, value);
  if (type === 'LOCAL') return along(AXES.map((x) => normalize(transformDir(world, x))));
  const normal = normalize(transformDir(normalMatrix(world), bm.faces.all.filter((f) => f.select).map((f) => f.normal).reduce<Vec3>(add, [0, 0, 0])));
  if (value[0] || value[1] || !length(normal)) throw unsupported(`${a.op}(orient_type='NORMAL') other than along the normal of selected faces`, "Give the move in global axes: value=(x, y, z) with orient_type='GLOBAL'.");
  return along([UP, UP, normal]);
}

/** transform.edge_crease and vert_crease: adds to the crease of what is selected */
const crease =
  (name: string, domain: 'EDGE' | 'POINT'): OpFn =>
  (s, a) => {
    const me = editedMesh(s, a.op).data;
    const value = a.num('value', 0, -1, 1);
    // The rest say how the mouse takes part
    for (const k of a.remaining()) a.any(k);
    const find = () => attributesOf(me).find((x) => x.name === name);
    if (!find()) addAttribute(me, name, 'FLOAT', domain);
    const held = find();
    if (held?.type !== 'FLOAT' || held.domain !== domain) throw unsupported(`${a.op} on a mesh with an attribute ${name} of another kind`, `Remove it: mesh.attributes.remove(mesh.attributes['${name}']).`);
    const on = domain === 'EDGE' ? me.select?.edge : me.select?.vert;
    for (let i = 0; i < held.v.length; i++) if (on?.[i] ?? true) held.v[i] = f32(Math.min(1, Math.max(0, Number(held.v[i]) + value)));
    return FINISHED;
  };

export const MESH_OPS: Record<string, OpFn> = {
  'transform.edge_crease': crease(CREASE_EDGE, 'EDGE'),
  'transform.vert_crease': crease(CREASE_VERT, 'POINT'),
  'mesh.select_all': edit((bm, a) => {
    const action = a.enum('action', ['TOGGLE', 'SELECT', 'DESELECT', 'INVERT'], 'TOGGLE');
    const on = action === 'TOGGLE' ? !bm.verts.all.some((v) => v.select) : action === 'SELECT';
    for (const x of [...bm.verts.all, ...bm.edges.all, ...bm.faces.all]) x.select = action === 'INVERT' ? !x.select : on;
    if (action === 'INVERT') flushMode(bm);
  }),
  'mesh.select_mode': edit((bm, a, s) => {
    const type = a.enum('type', SELECT_MODES, 'VERT');
    a.onlyDefault('use_expand', false, 'Leave it off, and select what is wanted in the new mode.');
    a.enum('action', ['DISABLE', 'ENABLE', 'TOGGLE'], 'TOGGLE', ['ENABLE', 'TOGGLE']);
    const now = s.blend.selectMode;
    const to = a.bool('use_extend', false) ? SELECT_MODES.filter((m) => m === type || now.includes(m)) : [type];
    if (to.join() === now.join()) return CANCELLED;
    changeMode(bm, to);
    s.blend.selectMode = to;
    return FINISHED;
  }),
  'mesh.delete': edit((bm, a) => {
    const type = a.enum('type', ['VERT', 'EDGE', 'FACE', 'EDGE_FACE', 'ONLY_FACE'], 'VERT');
    const [of, context] = DELETE[type];
    deleteGeom(bm, bm[of].all.filter((x) => x.select), context);
  }),
  'mesh.edge_face_add': edit((bm) => {
    const chosen = <T extends BMElem>(of: readonly T[]) => of.filter((x) => x.select);
    const made = contextualCreate(bm, { verts: chosen(bm.verts.all), edges: chosen(bm.edges.all), faces: chosen(bm.faces.all) }, 0, false).filter((x) => !x.select);
    for (const x of made) x.select = true;
    return made.length ? FINISHED : CANCELLED;
  }),
  'mesh.extrude_region': edit((bm, a, s) => {
    extrudeSelected(bm, a, s.blend.selectMode);
  }),
  'mesh.extrude_region_move': edit((bm, a, s) => {
    const region = a.part('mesh.extrude_region');
    const move = a.part('transform.translate');
    const copies = extrudeSelected(bm, region, s.blend.selectMode);
    region.done();
    bm.normalUpdate();
    bm.transformVerts(translation(offsetOf(bm, move, s.blend.viewLayer.active?.matrixWorld ?? identity())), copies);
    move.done();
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
    a.onlyDefault('use_unselected', false, 'Select the vertices to merge with too.');
    a.onlyDefault('use_sharp_edge_from_normals', false, 'Leave it out.');
    const before = bm.verts.size;
    removeDoubles(bm, bm.verts.all.filter((v) => v.select), a.num('threshold', 0.0001));
    s.messages.push(`Info: Removed ${before - bm.verts.size} vertice(s)`);
  }),
  'uv.smart_project': (s, a) => {
    const me = editedMesh(s, a.op);
    const angleLimit = a.num('angle_limit', (66 * Math.PI) / 180, 0, Math.PI / 2);
    const other = [
      a.enum('margin_method', ['SCALED', 'ADD', 'FRACTION'], 'SCALED') !== 'SCALED' && 'margin_method',
      a.enum('rotate_method', ['AXIS_ALIGNED', 'AXIS_ALIGNED_X', 'AXIS_ALIGNED_Y'], 'AXIS_ALIGNED_Y') !== 'AXIS_ALIGNED_Y' && 'rotate_method',
      a.num('area_weight', 0, 0, 1) > 0 && 'area_weight',
      !a.bool('correct_aspect', true) && 'correct_aspect',
      a.bool('scale_to_bounds', false) && 'scale_to_bounds'
    ].filter(Boolean);
    // Not Blender's: the layout is our own, and has none of these
    if (other.length) s.messages.push(`Warning: uv.smart_project ignored ${other.join(', ')}: it lays the islands out in its own way.`);
    const margin = a.num('island_margin', 0, 0, 1);
    smartProject(me.data, { angleLimit, margin });
    return FINISHED;
  },
  'mesh.primitive_cube_add': (s, a) => primitive(s, a, 'Cube', (bm, m) => createCube(bm, m, a.num('size', 2, 0), a.bool('calc_uvs', true))),
  'mesh.primitive_plane_add': (s, a) => primitive(s, a, 'Plane', (bm, m) => createGrid(bm, m, 1, 1, a.num('size', 2, 0) / 2, a.bool('calc_uvs', true)), true),
  'mesh.primitive_grid_add': (s, a) => primitive(s, a, 'Grid', (bm, m) => createGrid(bm, m, a.int('x_subdivisions', 10, 1) , a.int('y_subdivisions', 10, 1), a.num('size', 2, 0) / 2, a.bool('calc_uvs', true)), true),
  'mesh.primitive_circle_add': (s, a) => primitive(s, a, 'Circle', (bm, m) => createCircle(bm, m, a.int('vertices', 32, 3), a.num('radius', 1, 0), a.enum('fill_type', ['NOTHING', 'NGON', 'TRIFAN'], 'NOTHING'), a.bool('calc_uvs', true)), true),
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
    const uvs = a.bool('generate_uvs', true);
    const me = s.blend.newMesh('Torus');
    me.data = torusMesh(major, minor, majorSeg, minorSeg);
    if (!uvs) me.data.uvLayers = [];
    // Blender names the object after its mesh here, whose name may be a numbered one
    return addObject(s, me.name, me, a);
  }
};

/** The primitive operators: the mesh built in a BMesh, then given to a new object. The scale goes into the mesh, but for a flat one, of which Blender does not scale either */
function primitive(s: Session, a: OpArgs, name: string, build: (bm: BMesh, m: Mat4) => unknown, flat = false): unknown {
  const bm = new BMesh();
  if (a.bool('calc_uvs', true)) bm.uvLayers.push('UVMap');
  const scale = a.vec('scale', [0, 0, 0]);
  const given = scale.some(Boolean);
  build(bm, given && !flat ? scaling(scale) : identity());
  if (given && flat && scale.some((x) => x !== 1)) s.messages.push(`Warning: ${a.op} takes no notice of scale, as in Blender: set the object's scale.`);
  const me = s.blend.newMesh(name);
  me.data = bm.toMesh();
  me.data.sharpFace.fill(1);
  // A new primitive is all selected, as in Blender
  me.data.select = undefined;
  return addObject(s, name, me, a);
}

