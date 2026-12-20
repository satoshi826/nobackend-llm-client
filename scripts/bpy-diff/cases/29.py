# SUBSURF levels 1 and 2 on closed meshes, smooth and flat
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add()
bpy.context.object.modifiers.new("S", "SUBSURF").levels = 1
bpy.ops.mesh.primitive_cube_add(location=(3, 0, 0))
bpy.ops.object.shade_smooth()
bpy.context.object.modifiers.new("S", "SUBSURF").levels = 2
bpy.ops.mesh.primitive_cylinder_add(vertices=6, location=(6, 0, 0))
bpy.context.object.modifiers.new("S", "SUBSURF")
bpy.ops.export_scene.gltf(filepath="/tmp/subcase_1.glb", export_apply=True)
