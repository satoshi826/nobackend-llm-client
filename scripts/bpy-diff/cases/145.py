# Baking the selected objects into the active one: where the rays start and how far they go, whose material is seen, what a miss leaves
import bpy

N = 24
out = []


def new():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.engine = "CYCLES"
    bpy.context.scene.cycles.samples = 1


def material(name, color=(0.2, 0.4, 0.6, 1), roughness=0.3):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value, b.inputs["Roughness"].default_value = color, roughness
    return m


def add(kind, name, mat=None, smooth=False, scale=(1, 1, 1), rotation=(0, 0, 0), **options):
    getattr(bpy.ops.mesh, f"primitive_{kind}_add")(**options)
    o = bpy.context.object
    o.name, o.scale, o.rotation_euler = name, scale, rotation
    if mat:
        o.data.materials.append(mat)
    for p in o.data.polygons:
        p.use_smooth = smooth
    return o


def bake(low, highs, type="NORMAL", linear=True, **options):
    m = low.data.materials[0]
    image = bpy.data.images.new(f"{type} {len(bpy.data.images)}", N, N)
    if linear:
        image.colorspace_settings.name = "Non-Color"
    node = m.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    m.node_tree.nodes.active = node
    for o in bpy.context.scene.objects:
        o.select_set(o is low or o in highs)
    bpy.context.view_layer.objects.active = low
    if type == "DIFFUSE":
        options["pass_filter"] = {"COLOR"}
    try:
        done = sorted(bpy.ops.object.bake(type=type, use_selected_to_active=True, margin=0, **options))
    except RuntimeError as e:
        return str(e).strip()
    p = image.pixels[:]
    return [done, [[round(x, 1) for x in p[(y * N + x) * 4:][:4]] for x, y in ((4, 4), (12, 12), (9, 14), (14, 9), (20, 13))]]


# A smooth ball on a flat square, in the space of the UVs and of the object; both turned, the square stretched
for space in ("TANGENT", "OBJECT"):
    for turned in (False, True):
        new()
        ball = add("ico_sphere", "Ball", material("High"), True, subdivisions=4, radius=0.8)
        low = add("plane", "Low", material("Low"))
        if turned:
            low.scale, low.rotation_euler, ball.rotation_euler = (1, 1.3, 1), (0.3, 0.2, 0.1), (0.5, 0, 0.2)
        out.append(repr([space, turned, bake(low, [ball], cage_extrusion=1, normal_space=space)]))

# How far out the rays start and how far they go, over a smooth cube and over a hull of a flat one
for smooth, hull in ((True, False), (False, False), (False, True)):
    for extrusion, reach in ((0, 0), (0.3, 0), (0.3, 0.35), (1, 1.2)):
        new()
        ball = add("ico_sphere", "Ball", material("High"), True, subdivisions=4, radius=1.2)
        low = add("cube", "Low", material("Low"), smooth, scale=(1, 1, 0.8))
        out.append(repr([smooth, hull, extrusion, reach, bake(low, [ball], "POSITION", cage_extrusion=extrusion, max_ray_distance=reach, use_cage=hull)]))

# The nearer of two, each with its own material; a miss leaves the picture as it was; one without a material is gray
for type in ("DIFFUSE", "ROUGHNESS", "EMIT"):
    new()
    a = add("plane", "A", material("Red", (0.8, 0.1, 0.1, 1), 0.7), size=1, location=(0, 0, 0.3))
    b = add("plane", "B", material("Green", (0.1, 0.8, 0.1, 1), 0.2), size=1.4, location=(0.2, 0, 0.1))
    low = add("plane", "Low", material("Low"))
    out.append(repr([type, bake(low, [a, b], type, False, cage_extrusion=0.5), bake(low, [a, b], type, False, cage_extrusion=0.2)]))
    a.data.materials.clear()
    out.append(repr([type, bake(low, [a], type, False, cage_extrusion=0.5)]))

# A mesh to start on; one with other faces, none at all, one that is not there
new()
wall = add("plane", "Wall", material("High"), size=6, location=(0, 0, 0.3))
low = add("plane", "Low", material("Low"))
add("plane", "Cage", size=4, location=(0, 0, 1))
add("cube", "Box")
for options in ({"use_cage": True, "cage_object": "Cage"}, {"use_cage": False, "cage_object": "Cage"}, {"use_cage": True, "cage_object": "Box"}, {"use_cage": True, "cage_object": "Nope"}, {"use_cage": True, "cage_object": "Cage", "max_ray_distance": 0.5}):
    out.append(repr(["cage", bake(low, [wall], "POSITION", **options)]))
bpy.context.scene.render.bake.cage_object = bpy.data.objects["Cage"]
bpy.context.scene.render.bake.use_cage = True
out.append(repr(["cage of the scene", bake(low, [wall], "POSITION")]))
bpy.context.scene.render.bake.use_cage = False

# What may be baked from
bpy.ops.object.empty_add()
empty = bpy.context.object
bpy.ops.curve.primitive_bezier_circle_add(radius=0.7)
ring = bpy.context.object
ring.data.bevel_depth = 0.2
out.append(repr(["nothing", bake(low, [])]))
out.append(repr(["an empty", bake(low, [empty])]))
out.append(repr(["a curve", bake(low, [ring], "DIFFUSE", cage_extrusion=0.5)]))
wall.hide_render = True
out.append(repr(["not rendered", bake(low, [wall], "POSITION", cage_extrusion=0.5)]))
low.hide_render = True
out.append(repr(["into one not rendered", bake(low, [wall], "POSITION", cage_extrusion=0.5)]))

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-145.glb", export_extras=True)
