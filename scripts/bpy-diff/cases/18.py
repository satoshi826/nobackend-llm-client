# Modifiers and bmesh ops, checked against Blender: WELD
import bpy, math, bmesh
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_grid_add(x_subdivisions=6, y_subdivisions=6, size=2)
o=bpy.context.object
for v in o.data.vertices: v.co.x = round(v.co.x*2)/2
m=o.modifiers.new("W","WELD"); m.merge_threshold=0.1
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_18.glb", export_apply=True)