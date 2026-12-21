# SUBSURF on open grids with corners kept, without the limit surface, and SIMPLE
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_grid_add(x_subdivisions=3, y_subdivisions=3)
m = bpy.context.object.modifiers.new("S", "SUBSURF"); m.levels = 2; m.boundary_smooth = "PRESERVE_CORNERS"
bpy.ops.mesh.primitive_grid_add(x_subdivisions=2, y_subdivisions=2, location=(3, 0, 0))
m = bpy.context.object.modifiers.new("S", "SUBSURF"); m.boundary_smooth = "PRESERVE_CORNERS"
bpy.ops.mesh.primitive_uv_sphere_add(segments=8, ring_count=4, location=(0, 3, 0))
m = bpy.context.object.modifiers.new("S", "SUBSURF"); m.use_limit_surface = False
bpy.ops.mesh.primitive_cube_add(location=(3, 3, 0))
m = bpy.context.object.modifiers.new("S", "SUBSURF"); m.subdivision_type = "SIMPLE"
bpy.ops.export_scene.gltf(filepath="/tmp/subcase_2.glb", export_apply=True)
