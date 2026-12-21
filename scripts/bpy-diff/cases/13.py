# Modifiers and bmesh ops, checked against Blender: BEVEL
import bpy, math
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cylinder_add(vertices=16)
m=bpy.context.object.modifiers.new("B","BEVEL"); m.width=0.1; m.segments=3
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_12.glb", export_apply=True)