# Modifiers and bmesh ops, checked against Blender: DISPLACE
import bpy, math, bmesh
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6)
m=bpy.context.object.modifiers.new("D","DISPLACE"); m.strength=0.3; m.mid_level=0.2
bpy.ops.mesh.primitive_cube_add(location=(3,0,0))
m=bpy.context.object.modifiers.new("D","DISPLACE"); m.direction="Z"; m.strength=0.5
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_19.glb", export_apply=True)