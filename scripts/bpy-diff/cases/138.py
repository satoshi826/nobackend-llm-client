# object.bake: which image each slot's material is baked into, by the active node and its selection; several slots and
# objects in one image, its clearing and margin, and which UV map it goes by
# Pictures within 0.1 in the mean and 1 at most
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 1
out = []
made = []


def image(name, w=32, h=32, fill=None):
    i = bpy.data.images.new(name, w, h)
    if fill:
        i.pixels = [v for p in range(w * h) for v in fill]
    made.append(i)
    return i


def quads(name, places):
    """Squares side by side, each with a slot of its own; places: where each one's UVs begin and end, in the unit square"""
    me = bpy.data.meshes.new(name)
    corners = ((0, 0), (1, 0), (1, 1), (0, 1))
    me.from_pydata([(i + x, y, 0) for i in range(len(places)) for x, y in corners], [], [range(4 * i, 4 * i + 4) for i in range(len(places))])
    uv = me.uv_layers.new(name="First").data
    for i, (x0, y0, x1, y1) in enumerate(places):
        me.polygons[i].material_index = i
        for k, (x, y) in enumerate(corners):
            uv[4 * i + k].uv = (x1 if x else x0, y1 if y else y0)
    o = bpy.data.objects.new(name, me)
    scene.collection.objects.link(o)
    o.location.y = 2 * len(scene.objects)
    return o


def paint(name, color, *images):
    m = bpy.data.materials.new(name)
    m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*color, 1)
    for i in images:
        m.node_tree.nodes.new("ShaderNodeTexImage").image = i
    return m


def textures(m):
    return [n for n in m.node_tree.nodes if n.type == "TEX_IMAGE"]


def bake(name, *objects, **options):
    """What the operator gives, and a pixel of each quarter of the last two images made"""
    for o in scene.objects:
        o.select_set(o in objects)
    bpy.context.view_layer.objects.active = objects[0]
    try:
        gave = sorted(bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, margin_type="EXTEND", **options))
    except RuntimeError as e:
        gave = str(e)
    quarter = lambda i, x, y: [round(v, 2) for v in i.pixels[4 * (int(y * i.size[1]) * i.size[0] + int(x * i.size[0])):][:4]]
    out.append(repr([name, gave, [(i.name, i.is_dirty, [quarter(i, x, y) for x in (0.25, 0.75) for y in (0.25, 0.75)]) for i in made[-2:]]]))


HALVES = [(0, 0, 0.5, 1), (0.5, 0, 1, 1)]
RED, GREEN, BLUE, GREY = (0.8, 0.1, 0.05), (0.1, 0.6, 0.2), (0.1, 0.2, 0.7), (0.4, 0.4, 0.4)

# The active node's image, when it is selected; when another kind of node or none is active, that of an image node that is
a, b = image("A"), image("B")
o = quads("Choice", [(0, 0, 1, 1)])
m = paint("Choice", RED, a, b)
o.data.materials.append(m)
nodes = m.node_tree.nodes
first, second = textures(m)
shader = nodes["Principled BSDF"]
for active in (first, second, shader, None):
    for chosen in ((), (first,), (second,), (first, second)):
        nodes.active = active
        for n in nodes:
            n.select = n in chosen
        for i in (a, b):
            i.pixels = [0, 0, 0, 1] * 1024
        bake(f"{active and active.name}, {[n.name for n in chosen]}", o)
nodes.active = second
out.append(repr([nodes.active.name, [n.select for n in nodes]]))

# Slots with images of their own, with one image, and one without
c, d = image("C"), image("D", 32, 16)
o = quads("Slots", HALVES)
for m in (paint("Left", RED, c), paint("Right", GREEN, d)):
    o.data.materials.append(m)
bake("two images", o, margin=0)
o = quads("Slots without", [(0, 0, 0.5, 0.5), (0.5, 0, 1, 0.5), (0, 0.5, 0.5, 1), (0.5, 0.5, 1, 1)])
e = image("E")
for m in (paint("One", RED, e), None, paint("No image", GREEN), paint("Another", BLUE, e)):
    o.data.materials.append(m)
bake("some slots", o, margin=0)

# Two objects in one image, at once and one after the other; what was there stays without use_clear
f = image("F")
both = paint("Both", GREY, f)
one, two = quads("One", [(0, 0, 0.5, 1)]), quads("Two", [(0.5, 0, 1, 1)])
for o in (one, two):
    o.data.materials.append(both)
bake("two objects", one, two, margin=0)
both.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*RED, 1)
bake("one more, over it", one, margin=0, use_clear=False)
bake("one more, cleared", one, margin=0, use_clear=True)
g = image("G", fill=(0.2, 0.4, 0.6, 1))
apart = quads("Apart", [(0.25, 0, 0.75, 1)])
apart.data.materials.append(paint("Apart", GREEN, g))
bake("in what was drawn", apart, margin=2, use_clear=False)
scene.render.bake.use_clear = False
scene.render.bake.margin = 0
bake("by the scene's settings", apart)
scene.render.bake.use_clear = True

# How far the margin goes
for far in (0, 1, 3, 8, 100):
    h = image(f"Margin {far}")
    o = quads(h.name, [(0, 0, 0.25, 1)])
    o.data.materials.append(paint(h.name, BLUE, h))
    bake(h.name, o, margin=far)

# The UV map that is active, not the one renders show; or the one named
i, j = image("By the active one"), image("By the one named")
for target, options in ((i, {}), (j, {"uv_layer": "First"})):
    o = quads(target.name, [(0, 0, 0.5, 0.5)])
    second = o.data.uv_layers.new(name="Second")
    for loop, uv in zip(second.data, ((0.5, 0.5), (1, 0.5), (1, 1), (0.5, 1))):
        loop.uv = uv
    o.data.uv_layers.active = second
    o.data.uv_layers["First"].active_render = True
    m = paint(target.name, GREY, target)
    nt = m.node_tree
    checks = nt.nodes.new("ShaderNodeTexChecker")
    checks.inputs["Scale"].default_value = 4
    nt.links.new(nt.nodes.new("ShaderNodeTexCoord").outputs["UV"], checks.inputs["Vector"])
    nt.links.new(checks.outputs["Color"], nt.nodes["Principled BSDF"].inputs["Base Color"])
    o.data.materials.append(m)
    bake(target.name, o, margin=0, **options)
    out.append(repr([(l.name, l.active, l.active_render) for l in o.data.uv_layers] + [o.data.uv_layers.active_index]))

# The images themselves, on planes
for n, i in enumerate(made):
    o = quads("Shows " + i.name, [(0, 0, 1, 1)])
    o.location = (5 + 2 * n, 0, 0)
    m = paint("Shows " + i.name, GREY, i)
    m.node_tree.links.new(textures(m)[0].outputs["Color"], m.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
    o.data.materials.append(m)
scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-138.glb", export_extras=True)
