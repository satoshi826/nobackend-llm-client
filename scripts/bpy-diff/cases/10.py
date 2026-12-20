# Modifiers and bmesh ops, checked against Blender: BOOLEAN
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=2)
c=bpy.context.object
bpy.ops.mesh.primitive_cube_add(size=1, location=(0.9,0.9,0.9))
d=bpy.context.object
m=c.modifiers.new("B","BOOLEAN"); m.object=d; m.operation="INTERSECT"
bpy.context.view_layer.objects.active=c
bpy.ops.object.modifier_apply(modifier="B")
bpy.data.objects.remove(d)
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_09.glb", export_apply=True)