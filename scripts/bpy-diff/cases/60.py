# Text and 2D curves: letters filled, extruded and beveled, laid out in lines, turned into meshes; outlines with holes
import math
import os
import random

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
R = random.Random(5)
# Blender is given the font whose letters bpy here has
inter = os.environ.get("INTER")
font = bpy.data.fonts.load(inter) if inter else None
gold = bpy.data.materials.new("Gold")


def text(name, body, **settings):
    cu = bpy.data.curves.new(name, "FONT")
    if font:
        cu.font = font
    cu.body = body
    for k, v in settings.items():
        setattr(cu, k, v)
    cu.materials.append(gold)
    ob = bpy.data.objects.new(name, cu)
    bpy.context.collection.objects.link(ob)
    return ob


signs = ["OPEN 24/7", "Café Ångström", "FAQ: 50% off!", "one\ntwo three\nfour", "{[(#@$)]}", "“Straße” – no. 8"]
for i in range(18):
    settings = {"resolution_u": R.choice((2, 3, 5)), "size": R.choice((0.4, 1, 1.7)), "align_x": R.choice(("LEFT", "CENTER", "RIGHT")), "align_y": R.choice(("TOP", "TOP_BASELINE", "CENTER", "BOTTOM", "BOTTOM_BASELINE"))}
    if i % 3:
        settings["extrude"] = 0.06
    if i % 3 == 2:
        settings.update(bevel_depth=0.005, bevel_resolution=i % 4)
    if i % 4 == 1:
        settings.update(space_character=R.choice((0.9, 1.3)), space_word=1.4, space_line=0.8, shear=0.2)
    if i == 7:
        settings.update(dimensions="3D")
    ob = text(f"Text {i:02}", signs[i % 6], **settings)
    ob.location = (0, 0, i * 3)
    ob.rotation_euler = (math.pi / 2 if i % 2 else 0, 0, 0)

bpy.ops.object.text_add(location=(12, 0, 0), size=0.7)
ob = bpy.context.object
if font:
    ob.data.font = font
ob.data.body = "TITLE 7"
ob.data.extrude = 0.05
ob.data.offset = 0.005
bpy.ops.object.convert(target="MESH")
ob.location.x -= ob.dimensions.x / 2
bpy.ops.object.shade_flat()

square = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
shapes = {
    "Plate": [square],
    "Frame": [square, [(0.6 * x, 0.6 * y) for x, y in square]],
    "Target": [[(r * math.cos(a * math.tau / 24), r * math.sin(a * math.tau / 24)) for a in range(24)] for r in (1.2, 0.8, 0.4)],
    "Star": [[(r * math.cos(k * math.pi / 5), r * math.sin(k * math.pi / 5)) for k, r in enumerate([1.3, 0.5] * 5)]],
    "Pair": [square, [(x + 3, y) for x, y in square[::-1]]],
}
for i, (name, outlines) in enumerate(shapes.items()):
    for j, settings in enumerate(({}, {"extrude": 0.2}, {"extrude": 0.1, "bevel_depth": 0.05, "bevel_resolution": 2}, {"fill_mode": "FRONT", "extrude": 0.1}, {"bevel_depth": 0.04})):
        cu = bpy.data.curves.new(name, "CURVE")
        cu.dimensions = "2D"
        cu.fill_mode = "BOTH"
        for k, v in settings.items():
            setattr(cu, k, v)
        for points in outlines:
            sp = cu.splines.new("POLY")
            sp.points.add(len(points) - 1)
            for p, (x, y) in zip(sp.points, points):
                p.co = (x, y, 0, 1)
            sp.use_cyclic_u = True
        ob = bpy.data.objects.new(f"{name} {j}", cu)
        ob.location = (j * 7, -10 - i * 4, 0)
        bpy.context.collection.objects.link(ob)

cu = bpy.data.curves.new("Leaf", "CURVE")
cu.dimensions = "2D"
cu.fill_mode = "BOTH"
cu.extrude = 0.1
cu.resolution_u = 6
sp = cu.splines.new("BEZIER")
sp.bezier_points.add(2)
for p, (x, y) in zip(sp.bezier_points, ((0, 0), (2, 0.4), (0.6, 1.5))):
    p.co = (x, y, 0)
    p.handle_left_type = p.handle_right_type = "AUTO"
sp.use_cyclic_u = True
ob = bpy.data.objects.new("Leaf", cu)
ob.location.y = 6
bpy.context.collection.objects.link(ob)

# Scale applied to the curves themselves
bent = bpy.data.curves.new("Bent", "CURVE")
bent.dimensions = "3D"
bent.bevel_depth = 0.1
sp = bent.splines.new("BEZIER")
sp.bezier_points.add(1)
for p, x in zip(sp.bezier_points, (0, 2)):
    p.co = (x, 0, x / 2)
    p.handle_left_type = p.handle_right_type = "FREE"
    p.handle_left = (x - 0.4, -0.5, x)
    p.handle_right = (x + 0.4, 0.5, 0)
for ob, scale in ((bpy.data.objects.new("Bent", bent), (1, 2, 1.5)), (text("Wide", "Wide", extrude=0.1), (1.5, 1, 1))):
    if not ob.users_collection:
        bpy.context.collection.objects.link(ob)
    ob.location = (0, 12, scale[1])
    ob.scale = scale
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
bpy.ops.export_scene.gltf(filepath=out + "text.glb", export_format="GLB", export_apply=True)
