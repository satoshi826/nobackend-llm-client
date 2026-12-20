# SUBSURF on open meshes: no limit surface, corners kept, a tube with no caps
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_grid_add(x_subdivisions=3, y_subdivisions=3)
m = bpy.context.object.modifiers.new("S", "SUBSURF"); m.levels = 2; m.use_limit_surface = False
bpy.ops.mesh.primitive_grid_add(x_subdivisions=3, y_subdivisions=3, location=(3, 0, 0))
m = bpy.context.object.modifiers.new("S", "SUBSURF"); m.levels = 2; m.boundary_smooth = "PRESERVE_CORNERS"
bpy.ops.mesh.primitive_cylinder_add(vertices=8, end_fill_type="NOTHING", location=(0, 3, 0))
m = bpy.context.object.modifiers.new("S", "SUBSURF"); m.levels = 2
bpy.ops.export_scene.gltf(filepath="/tmp/subcase_8.glb", export_apply=True)
