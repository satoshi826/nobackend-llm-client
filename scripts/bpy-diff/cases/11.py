# Modifiers and bmesh ops, checked against Blender: BEVEL
import bpy, math
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=2)
m=bpy.context.object.modifiers.new("B","BEVEL"); m.width=0.2
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_10.glb", export_apply=True)