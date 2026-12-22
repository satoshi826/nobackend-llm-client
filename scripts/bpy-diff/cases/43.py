# The lighting modes of export_scene.gltf and import_scene.gltf: sun, point and spot, with exposure
import bpy


def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)


MODES = ("SPEC", "COMPAT", "RAW")
clear()
for kind in ("SUN", "POINT", "SPOT"):
    for exposure in (0, 1.5):
        light = bpy.data.lights.new(f"{kind} {exposure}", kind)
        light.energy = 3
        light.exposure = exposure
        bpy.context.collection.objects.link(bpy.data.objects.new(light.name, light))
for mode in MODES:
    bpy.ops.export_scene.gltf(filepath=f"/tmp/light_{mode}.glb", export_lights=True, export_import_convert_lighting_mode=mode)

# Read back by each mode, and written by another, so the energies read are compared
for mode in MODES:
    for read in MODES:
        clear()
        bpy.ops.import_scene.gltf(filepath=f"/tmp/light_{mode}.glb", export_import_convert_lighting_mode=read)
        bpy.ops.export_scene.gltf(filepath=f"/tmp/light_{mode}_{read}.glb", export_lights=True, export_import_convert_lighting_mode="RAW")
