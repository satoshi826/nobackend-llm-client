# Warp, Wave and Displace with a texture: it multiplies how far each vertex goes. The textures have no contrast, so they
# say the same everywhere, since their noise is not the same in the app
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def texture(name, intensity, kind="CLOUDS"):
    t = bpy.data.textures.new(name, kind)
    t.contrast = 0
    t.intensity = intensity
    return t


def plane(name, x, y):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=12, y_subdivisions=12, size=2, location=(x, y, 0))
    obj = bpy.context.object
    obj.name = name
    return obj


def empty(name, location):
    e = bpy.data.objects.new(name, None)
    scene.collection.objects.link(e)
    e.location = location
    return e


full, part, below = texture("full", 1.5), texture("part", 0.8, "VORONOI"), texture("below", 0.2)

for i, (tex, coords) in enumerate(((full, "LOCAL"), (part, "UV"), (below, "GLOBAL"))):
    obj = plane(f"warp{i}", i * 3, 0)
    m = obj.modifiers.new("Warp", "WARP")
    m.object_from = empty(f"from{i}", (i * 3, 0, 0))
    m.object_to = empty(f"to{i}", (i * 3 + 0.4, 0, 0.8))
    m.falloff_radius = 1.2
    m.texture = tex
    m.texture_coords = coords

for i, (tex, coords) in enumerate(((full, "OBJECT"), (part, "LOCAL"), (below, "UV"))):
    obj = plane(f"wave{i}", i * 3, 3)
    m = obj.modifiers.new("Wave", "WAVE")
    m.height = 0.4
    m.width = 0.8
    m.narrowness = 2
    m.speed = 0
    m.texture = tex
    m.texture_coords = coords
    if coords == "OBJECT":
        m.texture_coords_object = empty("coords", (1, 1, 1))
    if coords == "UV":
        m.uv_layer = "UVMap"

for i, coords in enumerate(("OBJECT", "UV")):
    obj = plane(f"displace{i}", i * 3, 6)
    m = obj.modifiers.new("Displace", "DISPLACE")
    m.texture = part
    m.texture_coords = coords
    m.texture_coords_object = empty(f"space{i}", (0.5, 0, 0))
    m.strength = 2
    m.mid_level = 0

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-183.glb", export_apply=True)
