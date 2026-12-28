# object.bake of Float Curve, RGB Curves and Vector Curves, and what a script reads and changes of their curves
# Pictures within 0.1 in the mean and 1 at most
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 1
said = []

S = [(0, 0), (0.25, 0.1), (0.75, 0.9), (1, 1)]
ZIG = [(0, 0), (0.3, 0.8), (0.6, 0.1), (1, 1)]


def draw(node, curve, points, handles="AUTO"):
    c = node.mapping.curves[curve]
    for x, y in points[1:-1]:
        c.points.new(x, y)
    for i, q in enumerate(points):
        p = c.points[i]
        p.location, p.handle_type, p.select = q, handles, False


def float_curve(n):
    draw(n, 0, ZIG)


def shares(n):
    draw(n, 0, S)
    n.inputs[0].default_value = 0.6


def rgb(n):
    draw(n, 0, ZIG, "VECTOR")
    draw(n, 1, [(0, 1), (1, 0)])
    draw(n, 2, [(0, 0.2), (0.5, 0.5), (1, 0.6)], "AUTO_CLAMPED")
    draw(n, 3, S)
    n.mapping.black_level, n.mapping.white_level, n.mapping.tone = (0.1, 0, 0), (1, 0.5, 1), "FILMLIKE"


def flat(n):
    n.mapping.extend, n.mapping.use_clip = "HORIZONTAL", False
    draw(n, 0, [(-0.2, 0.1), (0.4, 0.88), (0.7, 0.3)])
    draw(n, 1, [(0.2, 0.9), (0.6, 0.2)])


def vector(n):
    draw(n, 0, [(-1, -1), (0.2, 0.7), (1, 1)])
    draw(n, 1, [(-1, 1), (1, 0)])


for kind, setup in [("Float", float_curve), ("Float", shares), ("RGB", rgb), ("RGB", flat), ("Vector", vector)]:
    bpy.ops.mesh.primitive_plane_add(size=1, location=(len(scene.objects), 0, 0))
    ob = bpy.context.object
    ob.name = setup.__name__
    m = bpy.data.materials.new(setup.__name__)
    ob.data.materials.append(m)
    t = m.node_tree
    t.nodes.clear()
    out, glow, at = t.nodes.new("ShaderNodeOutputMaterial"), t.nodes.new("ShaderNodeEmission"), t.nodes.new("ShaderNodeTexCoord")
    node = t.nodes.new(f"ShaderNode{kind}Curve")
    setup(node)
    node.mapping.update()
    said.append([round(node.mapping.evaluate(c, x), 4) for c in node.mapping.curves for x in (-0.5, 0.1, 0.33, 0.8, 1.5)])
    source = at.outputs["UV"]
    if kind == "Float":
        parts = t.nodes.new("ShaderNodeSeparateXYZ")
        t.links.new(source, parts.inputs[0])
        source = parts.outputs[0]
    t.links.new(source, node.inputs[1])
    t.links.new(node.outputs[0], glow.inputs[0])
    t.links.new(glow.outputs[0], out.inputs[0])
    image = bpy.data.images.new("baked " + setup.__name__, 128, 32)
    target = t.nodes.new("ShaderNodeTexImage")
    target.image = image
    t.nodes.active = target
    scene.render.bake.margin = 0
    bpy.ops.object.bake(type="EMIT")
    image.pack()
    t.nodes.clear()
    p, out = t.nodes.new("ShaderNodeBsdfPrincipled"), t.nodes.new("ShaderNodeOutputMaterial")
    shown = t.nodes.new("ShaderNodeTexImage")
    shown.image = image
    t.links.new(shown.outputs[0], p.inputs["Base Color"])
    t.links.new(p.outputs[0], out.inputs[0])

# A new node's curves, and what changes them when
t = bpy.data.materials.new("Curves").node_tree
for kind in ("Float", "RGB", "Vector"):
    m = t.nodes.new(f"ShaderNode{kind}Curve").mapping
    said.append([len(m.curves), m.extend, m.tone, m.use_clip, m.clip_min_x, m.clip_min_y, m.clip_max_x, m.clip_max_y, list(m.black_level), list(m.white_level), [[list(p.location), p.handle_type, p.select] for p in m.curves[0].points]])


def state(m):
    return [[round(v, 4) for v in p.location] + [p.handle_type, p.select] for p in m.curves[0].points] + [round(m.evaluate(m.curves[0], 0.3), 4)]


m = t.nodes["Float Curve"].mapping
said.append(state(m))
m.curves[0].points.new(0.5, 0.9)
m.curves[0].points.new(position=0.5, value=0.2)
said.append(state(m))
m.initialize()
said.append(state(m))
m.update()
said.append(state(m))
m.curves[0].points[2].location = (1.4, -0.3)
m.curves[0].points[2].handle_type = "VECTOR"
m.update()
said.append(state(m))
m.curves[0].points.remove(m.curves[0].points[1])
m.clip_min_x, m.clip_max_x, m.clip_max_y, m.clip_min_y = 2, -1, 500, -3
said.append([m.clip_min_x, m.clip_min_y, m.clip_max_x, m.clip_max_y])
m.curves[0].points[0].location = (0.1, 0.4)
said.append(state(m))
m.use_clip = False
said.append(state(m))
m.extend = "HORIZONTAL"
said.append(state(m) + [m.evaluate(position=3, curve=m.curves[0])])
copied = t.nodes["Float Curve"].id_data.nodes["RGB Curves"].mapping
copied.curves[2].points.new(0.4, 0.1)
said.append([len(c.points) for c in copied.curves])
scene["said"] = [str(s) for s in said]
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-319.glb", export_extras=True)
