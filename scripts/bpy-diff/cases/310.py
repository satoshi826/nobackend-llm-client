# object.bake of materials whose nodes go through groups, reroutes and what is muted
# Pictures within 0.1 in the mean and 1 at most
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 1


def group(name, gives, takes):
    g = bpy.data.node_groups.new(name, "ShaderNodeTree")
    for n, kind in gives:
        g.interface.new_socket(n, in_out="OUTPUT", socket_type=f"NodeSocket{kind}")
    for n, kind in takes:
        g.interface.new_socket(n, in_out="INPUT", socket_type=f"NodeSocket{kind}")
    return g, g.nodes.new("NodeGroupInput"), g.nodes.new("NodeGroupOutput")


def shows(t, g):
    n = t.nodes.new("ShaderNodeGroup")
    n.node_tree = g
    return n


def tiled(me, across, up):
    """UVs that fill the image, one square or two triangles to a tile: every pixel's middle lies in one face, and none is partly covered"""
    uv = me.uv_layers.active.data
    for f in me.polygons:
        n = f.index if len(f.vertices) == 4 else f.index // 2
        square = ((0, 0), (1, 0), (1, 1), (0, 1))
        corners = square if len(f.vertices) == 4 else (square[0], square[1], square[3]) if f.index % 2 == 0 else (square[2], square[3], square[1])
        for loop, (x, y) in zip(f.loop_indices, corners):
            uv[loop].uv = ((n % across + x) / across, (n // across + y) / up)


def add(t, kind, **values):
    n = t.nodes.new("ShaderNode" + kind)
    for k, v in values.items():
        n.inputs[k].default_value = v
    return n


# Rings about a place it is given, between two colors
rings, i, o = group("Rings", [("Color", "Color"), ("Amount", "Float"), ("Tint", "Color")], [("Vector", "Vector"), ("Size", "Float"), ("Tint", "Color")])
wave = add(rings, "TexWave")
wave.wave_type = "RINGS"
ramp = add(rings, "ValToRGB")
ramp.color_ramp.elements[0].color = (0.1, 0.2, 0.5, 1)
rings.links.new(i.outputs["Vector"], wave.inputs["Vector"])
rings.links.new(i.outputs["Size"], wave.inputs["Scale"])
rings.links.new(wave.outputs["Fac"], ramp.inputs[0])
via = rings.nodes.new("NodeReroute")
rings.links.new(ramp.outputs[0], via.inputs[0])
tinted = add(rings, "MixRGB", Fac=1)
tinted.blend_type = "MULTIPLY"
rings.links.new(via.outputs[0], tinted.inputs[1])
rings.links.new(i.outputs["Tint"], tinted.inputs[2])
rings.links.new(tinted.outputs[0], o.inputs["Color"])
rings.links.new(wave.outputs["Fac"], o.inputs["Amount"])
rings.links.new(i.outputs["Tint"], o.inputs["Tint"])
# The whole surface, with a group in it
whole, i, o = group("Whole", [("Shader", "Shader")], [("Tint", "Color"), ("Grey", "Float")])
inner, p = shows(whole, rings), add(whole, "BsdfPrincipled")
inner.inputs["Size"].default_value = 1.5
whole.links.new(add(whole, "TexCoord").outputs["Object"], inner.inputs["Vector"])
whole.links.new(i.outputs["Tint"], inner.inputs["Tint"])
whole.links.new(inner.outputs["Color"], p.inputs["Base Color"])
whole.links.new(i.outputs["Grey"], p.inputs["Emission Color"])
whole.links.new(inner.outputs["Amount"], p.inputs["Emission Strength"])
whole.links.new(p.outputs[0], o.inputs[0])


def in_whole(t, out):
    n = shows(t, whole)
    n.inputs["Tint"].default_value = (0.9, 0.7, 0.3, 1)
    # A vector given to a number, which stays one
    t.links.new(add(t, "TexCoord").outputs["Generated"], n.inputs["Grey"])
    t.links.new(n.outputs[0], out.inputs[0])


def in_color(t, out):
    n, p = shows(t, rings), add(t, "BsdfPrincipled")
    n.inputs["Tint"].default_value = (0.4, 0.9, 0.8, 1)
    n.inputs["Size"].default_value = 3
    grey = add(t, "Math")
    grey.operation = "MULTIPLY"
    grey.inputs[1].default_value = 0.5
    t.links.new(n.outputs["Color"], grey.inputs[0])
    t.links.new(add(t, "TexCoord").outputs["Generated"], n.inputs["Vector"])
    t.links.new(n.outputs["Color"], p.inputs["Base Color"])
    t.links.new(grey.outputs[0], p.inputs["Emission Color"])
    p.inputs["Emission Strength"].default_value = 1
    t.links.new(p.outputs[0], out.inputs[0])


def muted(t, out):
    n, p, hue = shows(t, rings), add(t, "BsdfPrincipled"), add(t, "HueSaturation", Saturation=0)
    noise = add(t, "TexGradient")
    t.links.new(add(t, "TexCoord").outputs["Generated"], noise.inputs[0])
    t.links.new(noise.outputs[0], n.inputs["Tint"])
    t.links.new(n.outputs["Color"], hue.inputs["Color"])
    t.links.new(hue.outputs[0], p.inputs["Base Color"])
    n.mute = hue.mute = True
    p.inputs["Emission Color"].default_value = (0.2, 0.6, 0.4, 1)
    p.inputs["Emission Strength"].default_value = 1
    t.links.new(noise.outputs[0], p.inputs["Emission Color"]).is_muted = True
    via = t.nodes.new("NodeReroute")
    t.links.new(p.outputs[0], via.inputs[0])
    t.links.new(via.outputs[0], out.inputs[0])


for k, (name, make) in enumerate({"whole": in_whole, "color": in_color, "muted": muted}.items()):
    for bake in ("DIFFUSE", "EMIT"):
        bpy.ops.mesh.primitive_cube_add(location=(k * 3, 3 * (bake == "EMIT"), 0))
        ob = bpy.context.object
        tiled(ob.data, 3, 2)
        ob.name = f"{name} {bake}"
        m = bpy.data.materials.new(ob.name)
        ob.data.materials.append(m)
        t = m.node_tree
        t.nodes.clear()
        out = t.nodes.new("ShaderNodeOutputMaterial")
        make(t, out)
        image = bpy.data.images.new(ob.name, 48, 32)
        into = t.nodes.new("ShaderNodeTexImage")
        into.image = image
        t.nodes.active = into
        bpy.ops.object.bake(type=bake, margin=0, **({"pass_filter": {"COLOR"}} if bake == "DIFFUSE" else {}))
        t.nodes.clear()
        out, p, into = t.nodes.new("ShaderNodeOutputMaterial"), t.nodes.new("ShaderNodeBsdfPrincipled"), t.nodes.new("ShaderNodeTexImage")
        into.image = image
        t.links.new(into.outputs[0], p.inputs["Base Color"])
        t.links.new(p.outputs[0], out.inputs[0])

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-310.glb")
