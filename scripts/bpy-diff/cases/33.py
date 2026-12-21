# SUBSURF on a small sphere
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12)
o = bpy.context.object
o.scale = (0.045, 0.035, 0.05)
bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
bpy.ops.object.shade_smooth()
o.modifiers.new("S", "SUBSURF")
bpy.ops.export_scene.gltf(filepath="/tmp/subcase_6.glb", export_apply=True)
