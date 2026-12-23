# What new lights and cameras start with, made by their operators and through bpy.data, left as they are and in the file
import os

import bpy

out = []
cameras = [bpy.data.cameras["Camera"], bpy.data.cameras.new("New")]
bpy.ops.object.camera_add(location=(0, 0, 5))
cameras.append(bpy.context.object.data)
out += [[c.lens, c.ortho_scale, c.clip_start, c.clip_end, c.sensor_width] for c in cameras]
bpy.context.object.data.type = "ORTHO"
for i, kind in enumerate(("POINT", "SUN", "SPOT", "AREA")):
    new = bpy.data.lights.new(kind, kind)
    bpy.context.collection.objects.link(bpy.data.objects.new(f"New {kind}", new))
    bpy.ops.object.light_add(type=kind, location=(i, 0, 3))
    added = bpy.context.object.data
    bpy.ops.object.light_add(type=kind, radius=2, location=(i, 1, 3))
    wide = bpy.context.object.data
    for data in (new, added, wide):
        out.append([data.energy, data.shadow_soft_size, *(getattr(data, k, None) for k in ("angle", "spot_size", "spot_blend", "size", "size_y"))])

bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "75.glb", export_format="GLB", export_cameras=True, export_lights=True, export_extras=True)
