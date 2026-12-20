# Modifiers and bmesh ops, checked against Blender: MIRROR
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_plane_add(size=2, location=(1,0,0)); bpy.ops.object.transform_apply(location=True)
o=bpy.context.object; o.data.vertices[0].co.x=0.0004
o.modifiers.new("M","MIRROR")
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_01.glb", export_apply=True)