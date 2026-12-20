# Modifiers and bmesh ops, checked against Blender: MIRROR
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6, location=(0.3,0,0)); bpy.ops.object.transform_apply(location=True)
m=bpy.context.object.modifiers.new("M","MIRROR"); m.use_axis=(True,True,False); m.merge_threshold=0.05
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_02.glb", export_apply=True)