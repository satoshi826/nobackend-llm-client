# A clouds texture on the Displace modifier. The values of the noise are our own, so it is compared without contrast,
# where the texture is the same everywhere, and by its settings and its range
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def failure(f):
    try:
        f()
    except Exception as e:
        return type(e).__name__
    return "none"


for i, (intensity, mid, strength, direction, coords) in enumerate([(1, 0.5, 0.4, "NORMAL", "LOCAL"), (1.4, 0.5, 0.4, "NORMAL", "LOCAL"), (0.7, 0.3, -0.5, "Z", "GLOBAL"), (2, 1, 0.3, "X", "LOCAL")]):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, location=(i * 3, 0, 0))
    o = bpy.context.object
    o.name = f"Ball{i}"
    t = bpy.data.textures.new("Clouds", type="CLOUDS")
    t.contrast = 0
    t.intensity = intensity
    m = o.modifiers.new("Displace", "DISPLACE")
    m.texture = t
    m.mid_level = mid
    m.strength = strength
    m.direction = direction
    m.texture_coords = coords
    o["texture"] = str([m.texture.name, t.type, t.users])

t = bpy.data.textures.new("Noise", "CLOUDS")
o["defaults"] = str([round(t.noise_scale, 4), t.noise_depth, t.noise_type, t.noise_basis, t.cloud_type, float(t.intensity)])
t.noise_scale = 0
t.noise_depth = 99
o["limits"] = str([round(t.noise_scale, 6), t.noise_depth])
t.noise_scale = 0.5
t.noise_depth = 2
at = [t.evaluate((x * 0.37, x * 0.11, x * 0.23)) for x in range(400)]
o["range"] = str([len(at[0]), all(v[0] == 0 for v in at), all(0 < v[3] < 1 for v in at), 0.45 < sum(v[3] for v in at) / 400 < 0.55, max(v[3] for v in at) - min(v[3] for v in at) > 0.4])
o["failures"] = str([failure(lambda: bpy.data.textures.new("A")), failure(lambda: bpy.data.textures.new("A", "NOPE")), failure(lambda: setattr(m, "texture", o))])
bpy.data.textures.remove(m.texture)
o["removed"] = str([m.texture is None, len(bpy.data.textures)])

bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "70.glb", export_format="GLB", export_apply=True, export_extras=True)
