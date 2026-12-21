# Modifiers checked against Blender: EDGE_SPLIT
import bpy, math
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6)
bpy.ops.object.shade_smooth()
bpy.context.object.modifiers.new("E", "EDGE_SPLIT").split_angle = 0.4
bpy.ops.mesh.primitive_cylinder_add(vertices=8, location=(3, 0, 0))
bpy.ops.object.shade_smooth()
o = bpy.context.object
o.data.edges[0].use_edge_sharp = True
m = o.modifiers.new("E", "EDGE_SPLIT"); m.use_edge_angle = False
bpy.ops.export_scene.gltf(filepath="/tmp/scrcase_1.glb", export_apply=True)
