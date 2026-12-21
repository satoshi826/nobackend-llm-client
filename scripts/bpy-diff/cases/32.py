# SUBSURF on a mesh moved through bmesh, its quads no longer flat
import bpy, bmesh, math
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8)
o = bpy.context.object
bpy.ops.object.shade_smooth()
bm = bmesh.new(); bm.from_mesh(o.data)
for v in bm.verts:
    n = v.co.normalized()
    v.co += n * (math.sin(v.co.x * 5) * math.cos(v.co.z * 4)) * 0.1
bm.to_mesh(o.data); bm.free()
o.modifiers.new("S", "SUBSURF")
bpy.ops.export_scene.gltf(filepath="/tmp/subcase_5.glb", export_apply=True)
