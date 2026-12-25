# object.bake at its edges: NORMAL and POSITION into an sRGB image, what NORMAL leaves where no face is, Alpha below 1,
# corners of a margin, and tangents where faces of other ways share a vertex and its UVs
# Pictures within 0.5 in the mean and 2 at most
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 1
out = []


def flat(name, corners, faces, uvs):
    me = bpy.data.meshes.new(name)
    me.from_pydata(corners, [], faces)
    for loop, uv in zip(me.uv_layers.new(name="UVMap").data, uvs):
        loop.uv = uv
    o = bpy.data.objects.new(name, me)
    scene.collection.objects.link(o)
    o.location.x = 2 * len(scene.objects)
    return o


def square(name, x0=0.0, y0=0.0, x1=1.0, y1=1.0):
    return flat(name, [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)], [(0, 1, 2, 3)], [(x0, y0), (x1, y0), (x1, y1), (x0, y1)])


def baked(name, o, make=None, kind="NORMAL", space="sRGB", margin=0, **options):
    """The object baked, then with the image alone"""
    m = bpy.data.materials.new(name + " made")
    o.data.materials.append(m)
    nt = m.node_tree
    if make:
        make(nt, nt.nodes["Principled BSDF"])
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = bpy.data.images.new(name, 16, 16, alpha=options.pop("alpha", False))
    n.image.colorspace_settings.name = space
    nt.nodes.active = n
    for x in scene.objects:
        x.select_set(x == o)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.bake(type=kind, margin=margin, margin_type="EXTEND", **options)
    p = n.image.pixels[:]
    out.append(repr([name, *([round(v, 2) for v in p[4 * (16 * y + x):][:4]] for x, y in ((8, 8), (0, 0)))]))
    plain = bpy.data.materials.new(name)
    t = plain.node_tree.nodes.new("ShaderNodeTexImage")
    t.image = n.image
    plain.node_tree.links.new(t.outputs[0], plain.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
    o.data.materials[0] = plain


for space in ("sRGB", "Non-Color"):
    for kind in ("NORMAL", "POSITION", "ROUGHNESS"):
        baked(f"{kind} {space}", square(kind), kind=kind, space=space)
baked("NORMAL round a face", square("Part", 0.25, 0.25, 0.75, 0.75), space="Non-Color")
baked("NORMAL round a face and its margin", square("Part", 0.25, 0.25, 0.75, 0.75), space="Non-Color", margin=2)

COLOR = {"kind": "DIFFUSE", "pass_filter": {"COLOR"}}
for alpha in (0.7, 0.2, 0.0):
    def faded(nt, shader, alpha=alpha):
        shader.inputs["Base Color"].default_value = (0.8, 0.4, 0.2, 1)
        shader.inputs["Alpha"].default_value = alpha
    baked(f"color at alpha {alpha}", square("Faded"), faded, **COLOR)
    baked(f"color at alpha {alpha}, a margin", square("Faded", 0, 0, 0.75, 1), faded, margin=2, **COLOR)
    baked(f"color at alpha {alpha}, an image with alpha", square("Faded"), faded, alpha=True, **COLOR)
    baked(f"roughness at alpha {alpha}", square("Faded"), faded, "ROUGHNESS", "Non-Color")
baked("corners of a margin", square("Corner", 0, 0, 0.5, 0.5), margin=5, **COLOR)


def tangent(nt, shader):
    n = nt.nodes.new("ShaderNodeTangent")
    n.direction_type = "UV_MAP"
    v = nt.nodes.new("ShaderNodeVectorMath")
    v.operation = "MULTIPLY_ADD"
    v.inputs[1].default_value = v.inputs[2].default_value = (0.5, 0.5, 0.5)
    e = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(n.outputs[0], v.inputs[0])
    nt.links.new(v.outputs[0], e.inputs[0])
    nt.links.new(e.outputs[0], nt.nodes["Material Output"].inputs[0])


two = flat("Two", [(0, 0, 0), (1, 0, 0), (0, 1, 0), (-1, 0, 0), (-1, -1, 0)], [(0, 1, 2), (0, 3, 4)], [(0.5, 0.5), (1.5, 0.5), (0.5, 1.5), (0.5, 0.5), (0.5, -0.5), (1.5, -0.5)])
baked("tangents at a shared vertex", two, tangent, "EMIT", "Non-Color")
scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-141.glb", export_extras=True)
