# SUBSURF on a UV sphere (triangles at the poles)
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_uv_sphere_add(segments=8, ring_count=4)
bpy.ops.object.shade_smooth()
bpy.context.object.modifiers.new("S", "SUBSURF")
bpy.ops.export_scene.gltf(filepath="/tmp/subcase_3.glb", export_apply=True)
