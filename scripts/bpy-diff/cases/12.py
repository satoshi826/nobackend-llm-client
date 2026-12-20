# Modifiers and bmesh ops, checked against Blender: BEVEL
import bpy, math
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=2, location=(1,2,0), rotation=(0.3,0.2,0.1), scale=(1,0.5,2))
bpy.ops.object.transform_apply()
m=bpy.context.object.modifiers.new("B","BEVEL"); m.width=0.1; m.segments=2
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_11.glb", export_apply=True)