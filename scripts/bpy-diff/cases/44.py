# Color attributes: on vertices and corners, as floats and bytes; the materials that show them; and what carries them
import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def grid(name, n=3, corner_type="BYTE_COLOR"):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(x, y, x * y * 0.3) for x in range(n) for y in range(n)], [], [(x * n + y, x * n + n + y, x * n + n + 1 + y, x * n + 1 + y) for x in range(n - 1) for y in range(n - 1)])
    point = me.color_attributes.new(name="Point", type="FLOAT_COLOR", domain="POINT")
    for i, d in enumerate(point.data):
        d.color = (i * 7 % 9 / 9, i * 4 % 5 / 5, i / 9, 0.5 + i / 18)
    corner = me.color_attributes.new("Corner", corner_type, "CORNER")
    corner.data.foreach_set("color", [(k * 5 % 11) / 11 for k in range(len(corner.data) * 4)])
    return me


def add(me, material=None):
    obj = bpy.data.objects.new(me.name, me)
    bpy.context.collection.objects.link(obj)
    if material:
        me.materials.append(material)
    return obj


def shown(name, build):
    mat = bpy.data.materials.new(name)
    tree = mat.node_tree
    build(tree, tree.nodes["Principled BSDF"], tree.links.new)
    return mat


def attribute(tree, name, kind="ShaderNodeVertexColor"):
    node = tree.nodes.new(kind)
    setattr(node, "layer_name" if kind == "ShaderNodeVertexColor" else "attribute_name", name)
    return node


def multiplied(tree, link, color, by, factor=1.0):
    mix = tree.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs[0].default_value = factor
    link(color, mix.inputs[6])
    mix.inputs[7].default_value = by
    return mix.outputs[2]


def alpha(tree, bsdf, link):
    node = attribute(tree, "Point")
    link(node.outputs[0], bsdf.inputs["Base Color"])
    link(node.outputs["Alpha"], bsdf.inputs["Alpha"])


BUILDS = {
    "Named": lambda t, b, link: link(attribute(t, "Corner").outputs[0], b.inputs["Base Color"]),
    "Active": lambda t, b, link: link(attribute(t, "").outputs[0], b.inputs["Base Color"]),
    "ByAttribute": lambda t, b, link: link(attribute(t, "Point", "ShaderNodeAttribute").outputs[0], b.inputs["Base Color"]),
    "Absent": lambda t, b, link: link(attribute(t, "Nothing").outputs[0], b.inputs["Base Color"]),
    "Times": lambda t, b, link: link(multiplied(t, link, attribute(t, "Point").outputs[0], (0.5, 0.6, 0.7, 1)), b.inputs["Base Color"]),
    "TimesHalf": lambda t, b, link: link(multiplied(t, link, attribute(t, "Point").outputs[0], (0.5, 0.6, 0.7, 1), 0.5), b.inputs["Base Color"]),
    "Glow": lambda t, b, link: link(attribute(t, "Point").outputs[0], b.inputs["Emission Color"]),
    "Alpha": alpha,
    "Unused": lambda t, b, link: None,
}
for name, build in BUILDS.items():
    add(grid("Mesh " + name), shown(name, build))
add(grid("Bare"))
for mode, extra in (("MATERIAL", {}), ("MATERIAL", {"export_all_vertex_colors": False}), ("ACTIVE", {}), ("NAME", {"export_vertex_color_name": "Corner"}), ("NONE", {}), ("MATERIAL", {"export_active_vertex_color_when_no_material": False})):
    bpy.ops.export_scene.gltf(filepath=f"/tmp/colors_{mode}_{len(extra)}{''.join(extra)[-8:]}.glb", export_vertex_color=mode, **extra)

# What carries colors along: copies, joining, bmesh, transforms that turn faces round
bpy.ops.wm.read_factory_settings(use_empty=True)
mat = shown("Named", BUILDS["Named"])
flipped = add(grid("Flipped"), mat)
flipped.scale.x = -1
bpy.context.view_layer.objects.active = flipped
flipped.select_set(True)
bpy.ops.object.transform_apply(scale=True)
me = grid("Edited")
bm = bmesh.new()
bm.from_mesh(me)
bm.faces.ensure_lookup_table()
bmesh.ops.delete(bm, geom=[bm.faces[0]], context="FACES")
bmesh.ops.reverse_faces(bm, faces=list(bm.faces)[:1])
bm.to_mesh(me)
add(me, mat)
copied = grid("Copied").copy()
copied.color_attributes["Point"].data[2].color_srgb = (0.5, 0.25, 0.75, 1)
copied.color_attributes.active_color = copied.color_attributes["Corner"]
copied.color_attributes.render_color_index = 1
other = grid("Other")
other.color_attributes.active_color_index = 1
add(other, shown("OtherActive", BUILDS["Active"]))
bare = grid("BareActive")
bare.color_attributes.active_color_index = 1
add(bare)
add(copied, shown("Active", BUILDS["Active"]))
a = add(grid("A"), mat)
b = add(grid("B"), mat)
b.data.color_attributes.remove(b.data.color_attributes["Point"])
b.location.x = 5
bpy.ops.object.select_all(action="DESELECT")
a.select_set(True)
b.select_set(True)
bpy.context.view_layer.objects.active = a
bpy.ops.object.join()
bpy.ops.export_scene.gltf(filepath="/tmp/colors_carried.glb")
bpy.ops.export_scene.gltf(filepath="/tmp/colors_active.glb", export_vertex_color="ACTIVE")

# Through modifiers
STACKS = {
    "MIRROR": {}, "ARRAY": {"count": 3}, "SOLIDIFY": {"thickness": 0.2}, "TRIANGULATE": {}, "WELD": {"merge_threshold": 0.1},
    "DISPLACE": {"strength": 0.2}, "EDGE_SPLIT": {"split_angle": 0.1}, "SMOOTH": {"iterations": 3}, "SUBSURF": {"levels": 1, "use_limit_surface": False}, "SIMPLE_DEFORM": {"angle": 1},
}
for kind, settings in STACKS.items():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    obj = add(grid("Grid " + kind, corner_type="FLOAT_COLOR"), shown("Named", BUILDS["Named"]))
    mod = obj.modifiers.new("Mod", kind)
    for k, v in settings.items():
        setattr(mod, k, v)
    bpy.ops.export_scene.gltf(filepath=f"/tmp/colors_{kind}.glb", export_apply=True)

# Modifiers that cut new corners, on a solid of one color
for kind, settings in {"BEVEL": {"width": 0.2, "segments": 2}, "BOOLEAN": {}}.items():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_cube_add(calc_uvs=False)
    obj = bpy.context.object
    for name, domain in (("Corner", "CORNER"), ("Point", "POINT")):
        for d in obj.data.color_attributes.new(name, "FLOAT_COLOR", domain).data:
            d.color = (0.2, 0.4, 0.6, 1)
    if kind == "BOOLEAN":
        bpy.ops.mesh.primitive_cube_add(location=(1, 1, 1), calc_uvs=False)
        settings = {"object": bpy.context.object}
    mod = obj.modifiers.new("Mod", kind)
    for k, v in settings.items():
        setattr(mod, k, v)
    if kind == "BOOLEAN":
        bpy.context.object.hide_set(True)
    bpy.ops.export_scene.gltf(filepath=f"/tmp/colors_{kind}.glb", export_apply=True, use_visible=True)
