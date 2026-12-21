# bmesh.ops.bisect_plane: cuts across a cube (grooves), then a sphere cleared on one side
import bpy, bmesh
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add()
o = bpy.context.object
bm = bmesh.new(); bm.from_mesh(o.data)
for x in (-0.5, 0.0, 0.5):
    geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(x, 0, 0), plane_no=(1, 0, 0))
bm.to_mesh(o.data); bm.free()
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6, location=(3, 0, 0))
o = bpy.context.object
bm = bmesh.new(); bm.from_mesh(o.data)
bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, 0.3), plane_no=(0, 0.2, 1), clear_inner=True)
bm.to_mesh(o.data); bm.free()
bpy.ops.export_scene.gltf(filepath="/tmp/bisect_35.glb")
