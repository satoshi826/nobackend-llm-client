# A camera not exported is left out, its parent kept
import bpy, json
bpy.ops.object.empty_add(location=(1,0,0))
bpy.data.objects["Camera"].parent = bpy.data.objects["Cube"]
bpy.ops.export_scene.gltf(filepath="/tmp/editcase_3.gltf", export_format="GLTF_SEPARATE")
