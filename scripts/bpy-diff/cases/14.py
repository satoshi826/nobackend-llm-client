# Modifiers and bmesh ops, checked against Blender: BEVEL
import bpy, math
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cylinder_add(vertices=6)
m=bpy.context.object.modifiers.new("B","BEVEL"); m.width=0.05; m.segments=1; m.limit_method="NONE"
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_14.glb", export_apply=True)