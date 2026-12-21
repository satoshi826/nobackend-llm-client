# Modifiers and bmesh ops, checked against Blender: SMOOTH
import bpy, math, bmesh
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6)
o=bpy.context.object; o.data.vertices[3].co.x += 0.5
m=o.modifiers.new("S","SMOOTH"); m.factor=0.7; m.iterations=3
bpy.ops.mesh.primitive_grid_add(x_subdivisions=4, y_subdivisions=4, location=(3,0,0))
g=bpy.context.object; g.data.vertices[7].co.z=1
m=g.modifiers.new("S","SMOOTH"); m.use_x=False
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_21.glb", export_apply=True)