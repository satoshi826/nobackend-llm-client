# Modifiers and bmesh ops, checked against Blender: SOLIDIFY
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_grid_add(x_subdivisions=4, y_subdivisions=3, size=2)
o=bpy.context.object; o.data.vertices[5].co.z=0.4
m=o.modifiers.new("S","SOLIDIFY"); m.thickness=0.15; m.offset=0.2; m.use_even_offset=True
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_05.glb", export_apply=True)