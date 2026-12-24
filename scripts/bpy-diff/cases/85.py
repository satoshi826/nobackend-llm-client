# What a script reads of a mesh: its triangles and normals as lists, the edges of its faces and corners; and what a
# BMesh tells of what meets where, with the vertex normals a script moves vertices along
import bpy, bmesh, os
from mathutils import Matrix

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def r(values):
    return [round(x, 4) + 0.0 for x in values]


me = bpy.data.meshes.new("Read")
me.from_pydata([(0, 0, 0), (2, 0, 0), (2, 2, 0), (1, 0.5, 0), (0, 2, 0.3), (0, 0, 1), (2, 0, 1.2)], [], [(0, 1, 2, 3, 4), (1, 0, 5, 6), (0, 4, 5)])
me.polygons[0].use_smooth = me.polygons[2].use_smooth = True
me.calc_loop_triangles()
for t in me.loop_triangles:
    out.append([t.index, t.polygon_index, t.material_index, t.use_smooth, *t.vertices, *t.loops, *r(t.normal), round(t.area, 4)])
    out.append([x for n in t.split_normals for x in r(n)])
for normals in (me.corner_normals, me.vertex_normals, me.polygon_normals):
    out.append([x for n in normals for x in r(n.vector)])
    flat = [0.0] * len(normals) * 3
    normals.foreach_get("vector", flat)
    out.append(r(flat))
out.append([i for p in me.polygons for key in p.edge_keys for i in key])
out.append([l.edge_index for l in me.loops])
for part, attr, width in ((me.vertices, "normal", 3), (me.polygons, "center", 3), (me.polygons, "area", 1), (me.loop_triangles, "vertices", 3), (me.loops, "edge_index", 1)):
    flat = [0.0] * len(part) * width
    part.foreach_get(attr, flat)
    out.append(r(flat))
ob = bpy.data.objects.new("Read", me)
bpy.context.collection.objects.link(ob)
ob.color = (1, 0.5, 0, 0.5)
out.append(r(ob.color))

bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
bmesh.ops.triangulate(bm, faces=bm.faces[:2])
bm.verts.ensure_lookup_table()
bm.verts[3].co = (0.2, 0.2, 0.2)
bm.normal_update()
for e in bm.edges:
    out.append(sorted(f.index for f in e.link_faces) + sorted(l.vert.index for l in e.link_loops) + [round(e.calc_face_angle(0), 4), round(e.calc_face_angle_signed(0), 4), e.is_convex, e.is_contiguous])
for v in bm.verts:
    out.append(sorted(f.index for f in v.link_faces) + r(v.normal) + [round(v.calc_shell_factor(), 4), v.is_manifold, v.is_boundary])
for f in bm.faces:
    out.append([l.link_loop_next.vert.index for l in f.loops] + [l.link_loop_radial_next.face.index for l in f.loops] + [round(l.calc_angle(), 4) for l in f.loops] + [round(f.calc_perimeter(), 4)] + r(f.calc_center_median_weighted()))
out.append([l.vert.index for t in bm.calc_loop_triangles() for l in t])

# Each vertex moves along its normal, though the ones before it have moved
bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1, matrix=Matrix.Translation((4, 0, 0)))
for v in bm.verts:
    v.co += v.normal * (0.4 if v.co.z > 0 else 0.1)
# A transform leaves the normals as they were
bm.transform(Matrix.Rotation(1, 4, "X"))
for v in bm.verts:
    v.co += v.normal * 0.1
moved = bpy.data.meshes.new("Moved")
bm.to_mesh(moved)
out.append([l.index for f in bm.faces for l in f.loops])
bpy.context.collection.objects.link(bpy.data.objects.new("Moved", moved))

bpy.context.scene["out"] = [str(x) for x in out]
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "85.glb", export_format="GLB", export_extras=True)
