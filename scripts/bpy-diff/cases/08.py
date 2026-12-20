# Modifiers and bmesh ops, checked against Blender: BOOLEAN
import bpy
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=2)
c=bpy.context.object
bpy.ops.mesh.primitive_cylinder_add(radius=0.5, depth=3, vertices=16, location=(0.2,0,0))
cut=bpy.context.object
m=c.modifiers.new("B","BOOLEAN"); m.object=cut; m.operation="DIFFERENCE"
cut.hide_set(True)
bpy.context.view_layer.objects.active=c
bpy.ops.object.modifier_apply(modifier="B")
bpy.data.objects.remove(cut)
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_07.glb", export_apply=True)