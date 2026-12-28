// bpy.ops.mesh.primitive_*_add
import type { Session } from '../api';
import { BMesh } from '../bmesh';
import { f32, identity, invert, mul, scaling, type Mat4 } from '../math';
import type { MeshData } from '../mesh';
import { createCircle, createCone, createCube, createGrid, createIcosphere, createUvSphere, torusMesh, type Fill } from '../primitives';
import { Mesh } from '../scene';
import { OpArgs } from './args';
import { addObject, FINISHED, placed, type OpFn } from './operator';

/** Gives a new object the mesh, or adds it to the one the active object edits */
function addMesh(s: Session, a: OpArgs, data: MeshData, name: string): unknown {
  const { active } = s.blend.viewLayer;
  if (active?.mode === 'EDIT' && active.data instanceof Mesh && active.data.edit) {
    const { edit: bm } = active.data;
    data.transform(mul(invert(active.matrixWorld), placed(s, a)));
    // Its UVs go in the layer that is in use
    const [first] = data.uvLayers;
    if (first && bm.uvLayers.length) first.name = bm.uvLayers[active.data.data.activeUv] ?? first.name;
    else if (first) active.data.data.activeUv = 0;
    for (const x of [...bm.verts.all, ...bm.edges.all, ...bm.faces.all]) x.select = false;
    bm.fromMesh(data);
    a.bool('enter_editmode', false);
    return FINISHED;
  }
  const me = s.blend.newMesh(name);
  me.data = data;
  return addObject(s, name, me, a);
}

/** The primitive operators: the mesh built in a BMesh. The scale goes into the mesh, but for a flat one, of which Blender does not scale either */
function primitive(s: Session, a: OpArgs, name: string, build: (bm: BMesh, m: Mat4) => unknown, flat = false): unknown {
  const bm = new BMesh();
  if (a.bool('calc_uvs', true)) bm.uvLayers.push('UVMap');
  const scale = a.vec('scale', [0, 0, 0]);
  const given = scale.some(Boolean);
  build(bm, given && !flat ? scaling(scale) : identity());
  if (given && flat && scale.some((x) => x !== 1)) s.messages.push(`Warning: ${a.op} takes no notice of scale, as in Blender: set the object's scale.`);
  const data = bm.toMesh();
  data.sharpFace.fill(1);
  // A new primitive is all selected, as in Blender
  data.select = undefined;
  return addMesh(s, a, data, name);
}

export const PRIMITIVE_OPS: Record<string, OpFn> = {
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
    const segments = (name: string, d: number) => a.int(name, d, 3, 256);
    const radius = (name: string, d: number) => f32(a.num(name, d, 0, 10000));
    let [major, minor] = [radius('major_radius', 1), radius('minor_radius', 0.25)];
    // The radii of the outer and the inner edge, in place of those of the ring and its section
    const [outer, inner] = [radius('abso_major_rad', 1.25), radius('abso_minor_rad', 0.75)];
    if (a.enum('mode', ['MAJOR_MINOR', 'EXT_INT'], 'MAJOR_MINOR') === 'EXT_INT') [major, minor] = [f32((outer + inner) / 2), f32(Math.max(0, outer - inner) / 2)];
    const data = torusMesh(major, minor, segments('major_segments', 48), segments('minor_segments', 12), a.bool('generate_uvs', true));
    // Unlike the other primitives, its object is called what its mesh is
    return addMesh(s, a, data, s.blend.uniqueName('meshes', 'Torus'));
  }
};
