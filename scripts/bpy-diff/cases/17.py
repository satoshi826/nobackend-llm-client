# Modifiers and bmesh ops, checked against Blender: TRIANGULATE
import bpy, math, bmesh
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=2)
o=bpy.context.object; o.data.vertices[0].co.x=-1.5
m=o.modifiers.new("T","TRIANGULATE")
bpy.ops.mesh.primitive_cylinder_add(vertices=7, location=(3,0,0))
m=bpy.context.object.modifiers.new("T","TRIANGULATE"); m.ngon_method="CLIP"; m.quad_method="FIXED"
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_17.glb", export_apply=True)