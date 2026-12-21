# Modifiers and bmesh ops, checked against Blender: ARRAY
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=1)
m=bpy.context.object.modifiers.new("A","ARRAY"); m.count=4; m.relative_offset_displace=(1,0.5,0); m.use_constant_offset=True; m.constant_offset_displace=(0,0,0.25)
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_03.glb", export_apply=True)