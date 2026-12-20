# Modifiers and bmesh ops, checked against Blender: ARRAY
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=1)
m=bpy.context.object.modifiers.new("A","ARRAY"); m.count=3; m.use_merge_vertices=True
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_04.glb", export_apply=True)