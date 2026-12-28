# Textures that give Blender's own values: height images, gradients with color ramps, waves; textures as masks of weights, and falloffs along drawn curves
import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def sheet(name, x, y=0, n=12):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=n, y_subdivisions=n, size=2, location=(x, y, 0))
    o = bpy.context.object
    o.name = name
    return o


def texture(name, kind, **settings):
    t = bpy.data.textures.new(name, kind)
    for k, v in settings.items():
        setattr(t, k, v)
    return t


def displace(o, t, **settings):
    m = o.modifiers.new("Displace", "DISPLACE")
    m.texture = t
    m.strength = 0.5
    for k, v in settings.items():
        setattr(m, k, v)
    return m


height = bpy.data.images.new("Height", 16, 16)
height.pixels = [c for y in range(16) for x in range(16) for c in ((x * y % 11) / 11, (x % 5) / 5, y / 16, 1)]
height.pack()
displace(sheet("Terrain", 0), texture("Height", "IMAGE", image=height), texture_coords="UV")
displace(sheet("Tiles", 3), texture("Tiles", "IMAGE", image=height, repeat_x=2, repeat_y=3, use_mirror_x=True, use_interpolation=False, contrast=1.5))
displace(sheet("Stamp", 6), texture("Stamp", "IMAGE", image=height, extension="CLIP", crop_min_x=0.2, saturation=0.5, factor_red=0.4), direction="RGB_TO_XYZ")
hills = texture("Hills", "BLEND", progression="SPHERICAL", use_color_ramp=True)
hills.color_ramp.interpolation = "EASE"
hills.color_ramp.elements[1].position = 0.6
hills.color_ramp.elements.new(0.3).color = (0.8, 0.1, 0.3, 1)
displace(sheet("Hill", 9), hills)
displace(sheet("Steps", 12), texture("Steps", "BLEND", progression="EASING", use_flip_axis="VERTICAL", intensity=1.3, contrast=3, use_clamp=True))
displace(sheet("Rings", 0, 3), texture("Rings", "WOOD", wood_type="RINGS", noise_basis_2="SAW"))
displace(sheet("Bands", 3, 3), texture("Bands", "MARBLE", marble_type="SHARP", turbulence=0.0001))
displace(sheet("Magic", 6, 3), texture("Magic", "MAGIC", noise_depth=3, turbulence=4), direction="RGB_TO_XYZ")

# A mask, and what goes by the weights
masked = sheet("Masked", 9, 3)
group = masked.vertex_groups.new(name="Weight")
group.add(range(len(masked.data.vertices)), 0.9, "REPLACE")
edit = masked.modifiers.new("Edit", "VERTEX_WEIGHT_EDIT")
edit.vertex_group = "Weight"
edit.falloff_type = "CURVE"
edit.map_curve.curves[0].points[0].location = (0, 0.2)
edit.map_curve.curves[0].points.new(0.9, 0.05)
edit.map_curve.update()
edit.mask_texture = bpy.data.textures["Height"]
edit.mask_tex_use_channel = "RED"
edit.mask_tex_mapping = "UV"
displace(masked, None, vertex_group="Weight")

# Falloffs drawn by hand
hook = bpy.data.objects.new("Handle", None)
scene.collection.objects.link(hook)
hook.location = (12, 3, 0)
bpy.context.view_layer.update()
pulled = sheet("Pulled", 12, 3)
m = pulled.modifiers.new("Hook", "HOOK")
m.object = hook
m.vertex_indices_set(range(len(pulled.data.vertices)))
m.falloff_type = "CURVE"
m.falloff_radius = 1.1
points = m.falloff_curve.curves[0].points
points[1].location = (1, 0.4)
points.new(0.5, 1)
points[1].handle_type = "VECTOR"
m.falloff_curve.update()
hook.location.z = 1
# The same triangles in both, whichever way a bent face is cut
for o in scene.objects:
    if o.type == "MESH":
        o.modifiers.new("Triangulate", "TRIANGULATE").quad_method = "FIXED"
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-325.glb", export_apply=True)
