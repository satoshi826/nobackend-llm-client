# export_scene.gltf with GLTF_SEPARATE, modifiers applied, cameras and lights
import bpy
bpy.ops.wm.read_factory_settings()
bpy.data.objects["Cube"].modifiers.new("Array", "ARRAY").count = 3
bpy.ops.export_scene.gltf(filepath="/tmp/embedded_38.gltf", export_format="GLTF_SEPARATE", export_apply=True, export_cameras=True, export_lights=True)
