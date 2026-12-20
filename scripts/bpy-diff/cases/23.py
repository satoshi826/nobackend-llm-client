# A camera not exported: its child becomes a root
import bpy, json
bpy.ops.object.empty_add(location=(1,0,0))
bpy.data.objects["Empty"].parent = bpy.data.objects["Camera"]
bpy.ops.export_scene.gltf(filepath="/tmp/editcase_2.gltf", export_format="GLTF_SEPARATE")
