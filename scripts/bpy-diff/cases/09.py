# Modifiers and bmesh ops, checked against Blender: BOOLEAN
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=2)
c=bpy.context.object
bpy.ops.mesh.primitive_uv_sphere_add(radius=1.2, segments=16, ring_count=8, location=(1,1,1))
s=bpy.context.object
m=c.modifiers.new("B","BOOLEAN"); m.object=s; m.operation="UNION"
bpy.data.objects.remove(s) if False else None
s.hide_viewport=False
bpy.ops.object.select_all(action="DESELECT"); c.select_set(True)
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_08b.glb", export_apply=True, use_selection=True)
bpy.data.objects.remove(s)
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_08.glb", export_apply=True)