# Modifiers and bmesh ops, checked against Blender: SOLIDIFY
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cylinder_add(vertices=10, end_fill_type="NOTHING")
m=bpy.context.object.modifiers.new("S","SOLIDIFY"); m.thickness=0.1; m.use_flip_normals=True
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_06.glb", export_apply=True)