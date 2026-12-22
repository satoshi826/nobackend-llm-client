# Copies keep every setting of what they copy; a copy of a selected object is selected; a mirrored object joins as it is
import bpy
bpy.ops.wm.read_factory_settings()
cube = bpy.data.objects["Cube"]
cube.rotation_mode = "AXIS_ANGLE"
cube.rotation_axis_angle = (0.7, 0, 0, 1)
cube.delta_location = (0, 0, 3)
cube.data["made_by"] = "script"
mat = cube.data.materials[0]
mat.surface_render_method = "BLENDED"
mat.node_tree.nodes["Principled BSDF"].inputs["Alpha"].default_value = 0.5
copy = cube.copy()
copy.data = cube.data.copy()
copy.data.materials[0] = mat.copy()
copy.location.x = 5
bpy.context.collection.objects.link(copy)
print(sorted(o.name for o in bpy.context.selected_objects))
for with_uv in (True, False):
    bpy.ops.mesh.primitive_cube_add(location=(0, 6 if with_uv else -6, 0))
    target = bpy.context.object
    bpy.ops.mesh.primitive_cone_add(location=(3, target.location.y, 0))
    mirrored = bpy.context.object
    mirrored.scale = (-1, 1, 2)
    if not with_uv:
        for o in (target, mirrored):
            o.data.uv_layers.remove(o.data.uv_layers[0])
    bpy.context.view_layer.update()
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.join()
bpy.ops.export_scene.gltf(filepath="/tmp/copies_39.glb", export_apply=True, export_extras=True)
