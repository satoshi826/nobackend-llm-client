# Modifiers and bmesh ops, checked against Blender: SIMPLE_DEFORM
import bpy, math, bmesh
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=2)
bpy.ops.object.modifier_add(type="SIMPLE_DEFORM")
bpy.ops.mesh.primitive_grid_add(x_subdivisions=8, y_subdivisions=2, size=2, location=(0,3,0))
m=bpy.context.object.modifiers.new("S","SIMPLE_DEFORM"); m.deform_method="BEND"; m.angle=1.2; m.deform_axis="Y"
bpy.ops.mesh.primitive_cylinder_add(vertices=8, location=(3,0,0))
m=bpy.context.object.modifiers.new("S","SIMPLE_DEFORM"); m.deform_method="TAPER"; m.factor=0.5
bpy.ops.mesh.primitive_cylinder_add(vertices=8, location=(6,0,0))
m=bpy.context.object.modifiers.new("S","SIMPLE_DEFORM"); m.deform_method="STRETCH"; m.factor=0.4; m.limits=(0.2,0.9)
bpy.ops.export_scene.gltf(filepath="/tmp/modcase_20.glb", export_apply=True)