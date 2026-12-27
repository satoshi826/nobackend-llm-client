# Materials whose nodes go through groups, reroutes and what is muted, and those whose surface is no Principled BSDF
import bpy

M = bpy.data.materials
picture = bpy.data.images.new("Picture", 4, 4)
picture.pixels = [x / 64 for x in range(64)]
picture.pack()


def material(name):
    m = M.new(name)
    t = m.node_tree
    bpy.ops.mesh.primitive_plane_add(location=(len(M) * 3, 0, 0))
    bpy.context.object.name = name
    bpy.context.object.data.materials.append(m)
    return m, t, t.nodes["Principled BSDF"], t.nodes["Material Output"]


def group(name, gives, takes=()):
    g = bpy.data.node_groups.new(name, "ShaderNodeTree")
    for n, kind in gives:
        g.interface.new_socket(n, in_out="OUTPUT", socket_type=f"NodeSocket{kind}")
    for n, kind in takes:
        g.interface.new_socket(n, in_out="INPUT", socket_type=f"NodeSocket{kind}")
    return g, g.nodes.new("NodeGroupInput"), g.nodes.new("NodeGroupOutput")


def image(t):
    n = t.nodes.new("ShaderNodeTexImage")
    n.image = picture
    return n


def shows(t, g):
    n = t.nodes.new("ShaderNodeGroup")
    n.node_tree = g
    return n


# The whole surface in a group, with what it is given as values, as an image, and as a color from another node
inner, i, o = group("Surface", [("Shader", "Shader")], [("Color", "Color"), ("Rough", "Float"), ("Metal", "Float")])
p = inner.nodes.new("ShaderNodeBsdfPrincipled")
inner.links.new(i.outputs["Color"], p.inputs["Base Color"])
inner.links.new(i.outputs["Rough"], p.inputs["Roughness"])
p.inputs["Metallic"].default_value = 0.75
inner.links.new(p.outputs[0], o.inputs[0])
for name in ("in_values", "in_image", "in_color"):
    m, t, bsdf, out = material(name)
    t.nodes.remove(bsdf)
    n = shows(t, inner)
    n.inputs["Color"].default_value = (0.8, 0.2, 0.1, 1)
    n.inputs["Rough"].default_value = 0.3
    t.links.new(n.outputs[0], out.inputs[0])
    if name == "in_image":
        t.links.new(image(t).outputs[0], n.inputs["Color"])
    if name == "in_color":
        rgb = t.nodes.new("ShaderNodeRGB")
        rgb.outputs[0].default_value = (0.1, 0.5, 0.9, 1)
        t.links.new(rgb.outputs[0], n.inputs["Color"])

# One in another
outer, i, o = group("Outer", [("Shader", "Shader")], [("Tint", "Color")])
n = shows(outer, inner)
n.inputs["Rough"].default_value = 0.6
outer.links.new(i.outputs["Tint"], n.inputs["Color"])
outer.links.new(n.outputs[0], o.inputs[0])
m, t, bsdf, out = material("nested")
n = shows(t, outer)
n.inputs["Tint"].default_value = (0.2, 0.9, 0.3, 1)
t.links.new(n.outputs[0], out.inputs[0])

# What comes out of one: a picture, a color, a number, and a product with what it is given
gives, i, o = group("Gives", [("Picture", "Color"), ("Color", "Color"), ("Number", "Float"), ("Tinted", "Color"), ("Loose", "Color")], [("Tint", "Color")])
gives.links.new(image(gives).outputs[0], o.inputs["Picture"])
rgb = gives.nodes.new("ShaderNodeRGB")
rgb.outputs[0].default_value = (0.7, 0.6, 0.1, 1)
gives.links.new(rgb.outputs[0], o.inputs["Color"])
number = gives.nodes.new("ShaderNodeValue")
number.outputs[0].default_value = 0.15
gives.links.new(number.outputs[0], o.inputs["Number"])
mix = gives.nodes.new("ShaderNodeMix")
mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
mix.inputs[0].default_value = 1
gives.links.new(gives.nodes["Image Texture"].outputs[0], mix.inputs[6])
gives.links.new(i.outputs["Tint"], mix.inputs[7])
gives.links.new(mix.outputs[2], o.inputs["Tinted"])
o.inputs["Loose"].default_value = (0.3, 0.3, 0.9, 1)
for name in ("Picture", "Color", "Tinted", "Loose"):
    m, t, bsdf, out = material("out_" + name)
    n = shows(t, gives)
    n.inputs["Tint"].default_value = (0.5, 0.25, 1, 1)
    t.links.new(n.outputs[name], bsdf.inputs["Base Color"])
    t.links.new(n.outputs["Number"], bsdf.inputs["Roughness"])

# Reroutes
m, t, bsdf, out = material("reroute")
a, b, c = (t.nodes.new("NodeReroute") for _ in range(3))
t.links.new(image(t).outputs[0], a.inputs[0])
t.links.new(a.outputs[0], b.inputs[0])
t.links.new(b.outputs[0], bsdf.inputs["Base Color"])
t.links.new(bsdf.outputs[0], c.inputs[0])
t.links.new(c.outputs[0], out.inputs[0])
number = t.nodes.new("ShaderNodeValue")
number.outputs[0].default_value = 0.35
d = t.nodes.new("NodeReroute")
t.links.new(number.outputs[0], d.inputs[0])
t.links.new(d.outputs[0], bsdf.inputs["Roughness"])

# A muted node passes on what comes in first; a muted link is none
for name in ("mute_mix", "mute_number", "mute_link", "mute_image", "mute_bsdf", "mute_group"):
    m, t, bsdf, out = material(name)
    bsdf.inputs["Base Color"].default_value = (0.9, 0.4, 0.2, 1)
    bsdf.inputs["Roughness"].default_value = 0.45
    if name == "mute_mix":
        mix = t.nodes.new("ShaderNodeMix")
        mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
        mix.inputs[0].default_value = 1
        mix.inputs[7].default_value = (0.1, 0.1, 0.1, 1)
        t.links.new(image(t).outputs[0], mix.inputs[6])
        t.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
        mix.mute = True
    if name == "mute_number":
        math = t.nodes.new("ShaderNodeMath")
        math.inputs[0].default_value = 0.2
        t.links.new(math.outputs[0], bsdf.inputs["Roughness"])
        math.mute = True
    if name == "mute_link":
        t.links.new(image(t).outputs[0], bsdf.inputs["Base Color"]).is_muted = True
    if name == "mute_image":
        n = image(t)
        t.links.new(n.outputs[0], bsdf.inputs["Base Color"])
        n.mute = True
    if name == "mute_bsdf":
        bsdf.mute = True
    if name == "mute_group":
        n = shows(t, gives)
        t.links.new(n.outputs["Tinted"], bsdf.inputs["Base Color"])
        n.inputs["Tint"].default_value = (0.5, 0.25, 1, 1)
        n.mute = True

# Surfaces of other shaders
for kind in ("BsdfGlossy", "BsdfDiffuse", "BsdfGlass", "Emission", "BsdfTransparent", "Background", "Holdout", "BsdfHairPrincipled", "SubsurfaceScattering", "BsdfSheen"):
    for side in (False, True):
        m, t, bsdf, out = material(f"{kind}_{side}")
        m.use_backface_culling = side
        t.links.new(t.nodes.new(f"ShaderNode{kind}").outputs[0], out.inputs[0])
def shader(t, kind, color=None):
    n = t.nodes.new(f"ShaderNode{kind}")
    if color:
        n.inputs[0].default_value = color
    return n


# Two shaders as one, in both orders
for join in ("MixShader", "AddShader"):
    for name, other in (("glossy", "BsdfGlossy"), ("emission", "Emission"), ("transparent", "BsdfTransparent"), ("principled", "BsdfPrincipled")):
        for first in (True, False):
            m, t, bsdf, out = material(f"{join}_{name}_{first}")
            bsdf.inputs[0].default_value = (0.2, 0.4, 0.6, 1)
            both = t.nodes.new(f"ShaderNode{join}")
            if join == "MixShader":
                both.inputs[0].default_value = 0.3
            shaders = [bsdf, shader(t, other, (0.9, 0.1, 0.3, 1))]
            for n, into in zip(shaders if first else shaders[::-1], both.inputs[-2:]):
                t.links.new(n.outputs[0], into)
            t.links.new(both.outputs[0], out.inputs[0])
m, t, bsdf, out = material("cut_by_image")
mix = shader(t, "MixShader")
t.links.new(image(t).outputs[1], mix.inputs[0])
t.links.new(shader(t, "BsdfTransparent").outputs[0], mix.inputs[1])
t.links.new(bsdf.outputs[0], mix.inputs[2])
t.links.new(mix.outputs[0], out.inputs[0])

# Two outputs, of which the second is made the one in use. (Blender's exporter takes the last, whichever it is)
m, t, bsdf, out = material("outputs")
second = shader(t, "BsdfPrincipled", (0.1, 0.9, 0.4, 1))
also = t.nodes.new("ShaderNodeOutputMaterial")
t.links.new(second.outputs[0], also.inputs[0])
said = [also.is_active_output, out.is_active_output]
also.is_active_output = True
bpy.context.object["said"] = [int(x) for x in said + [also.is_active_output, out.is_active_output]]

# What a group is given in another kind of number, and what a reroute that nothing leads to leaves
kinds, i, o = group("Kinds", [("Color", "Color"), ("Number", "Float")], [("Number", "Float"), ("Color", "Color")])
kinds.links.new(i.outputs["Number"], o.inputs["Color"])
kinds.links.new(i.outputs["Color"], o.inputs["Number"])
m, t, bsdf, out = material("kinds")
n = shows(t, kinds)
n.inputs["Number"].default_value = 0.35
n.inputs["Color"].default_value = (0.9, 0.3, 0.1, 1)
t.links.new(n.outputs["Color"], bsdf.inputs["Base Color"])
t.links.new(n.outputs["Number"], bsdf.inputs["Roughness"])
m, t, bsdf, out = material("bare")
bsdf.inputs["Base Color"].default_value = (0.9, 0.3, 0.1, 1)
t.links.new(t.nodes.new("NodeReroute").outputs[0], bsdf.inputs["Base Color"])
# A group with two outputs
two, i, o = group("Two", [("Color", "Color")])
o.inputs[0].default_value = (0.9, 0.1, 0.1, 1)
o2 = two.nodes.new("NodeGroupOutput")
o2.inputs[0].default_value = (0.1, 0.1, 0.9, 1)
said = [o.is_active_output, o2.is_active_output]
o2.is_active_output = True
m, t, bsdf, out = material("two_outputs")
bpy.context.object["said"] = [int(x) for x in said + [o.is_active_output, o2.is_active_output]]
t.links.new(shows(t, two).outputs[0], bsdf.inputs["Base Color"])
# A muted group with what comes in linked, and nodes whose first input is no way through
m, t, bsdf, out = material("mute_given")
n = shows(t, gives)
t.links.new(image(t).outputs[0], n.inputs["Tint"])
t.links.new(n.outputs["Color"], bsdf.inputs["Base Color"])
n.mute = True
m, t, bsdf, out = material("mute_second")
mix = shader(t, "Mix")
mix.data_type = "RGBA"
t.links.new(image(t).outputs[0], mix.inputs[7])
t.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
mix.mute = True
m, t, bsdf, out = material("mute_hue")
hue = shader(t, "HueSaturation")
t.links.new(image(t).outputs[0], hue.inputs["Color"])
t.links.new(hue.outputs[0], bsdf.inputs["Base Color"])
hue.mute = True
# A normal map in a group, and a Mapping node behind a reroute
bumps, i, o = group("Bumps", [("Normal", "Vector")], [("Color", "Color"), ("Strength", "Float")])
nmap = bumps.nodes.new("ShaderNodeNormalMap")
bumps.links.new(i.outputs["Color"], nmap.inputs["Color"])
bumps.links.new(i.outputs["Strength"], nmap.inputs["Strength"])
bumps.links.new(nmap.outputs[0], o.inputs[0])
m, t, bsdf, out = material("bumps")
n = shows(t, bumps)
n.inputs["Strength"].default_value = 0.4
picked, mapping, via = image(t), shader(t, "Mapping"), t.nodes.new("NodeReroute")
mapping.inputs["Scale"].default_value = (2, 3, 1)
t.links.new(shader(t, "TexCoord").outputs["UV"], mapping.inputs[0])
t.links.new(mapping.outputs[0], via.inputs[0])
t.links.new(via.outputs[0], picked.inputs[0])
t.links.new(picked.outputs[0], n.inputs["Color"])
t.links.new(n.outputs[0], bsdf.inputs["Normal"])
# A color or an image as the surface
for name in ("RGB", "TexImage", "ShaderToRGB"):
    m, t, bsdf, out = material("as_surface_" + name)
    n = image(t) if name == "TexImage" else shader(t, name)
    if name == "RGB":
        n.outputs[0].default_value = (0.3, 0.7, 0.2, 1)
    if name == "ShaderToRGB":
        t.links.new(bsdf.outputs[0], n.inputs[0])
    t.links.new(n.outputs[0], out.inputs[0])
m, t, bsdf, out = material("nothing")
t.links.clear()
m, t, bsdf, out = material("no_nodes")
t.nodes.clear()

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-309.glb", export_extras=True)
