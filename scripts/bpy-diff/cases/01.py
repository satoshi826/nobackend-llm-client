# import_scene.gltf: a scene exported, imported into an empty one and exported again
import bpy, math
bpy.ops.wm.read_factory_settings()
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6, location=(2, 1, 0))
bpy.ops.object.shade_smooth()
m = bpy.data.materials.new("Glossy")
b = m.node_tree.nodes["Principled BSDF"]
b.inputs["Base Color"].default_value = (0.2, 0.4, 0.8, 1)
b.inputs["Metallic"].default_value = 0.7
b.inputs["Roughness"].default_value = 0.25
bpy.context.active_object.data.materials.append(m)
sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
sun.data.energy = 3
sun.rotation_euler = (0.5, 0.2, 0.1)
bpy.context.collection.objects.link(sun)
spot = bpy.data.objects.new("Spot", bpy.data.lights.new("Spot", "SPOT"))
spot.location = (0, -3, 2)
bpy.context.collection.objects.link(spot)
bpy.data.objects["Cube"].parent = bpy.data.objects["Sphere"]
bpy.ops.export_scene.gltf(filepath="/tmp/bpy_case_01_src.gltf", export_format="GLTF_SEPARATE", export_cameras=True, export_lights=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath="/tmp/bpy_case_01_src.gltf")
bpy.ops.export_scene.gltf(filepath="/tmp/bpy_case_01_out.glb", export_cameras=True, export_lights=True)
