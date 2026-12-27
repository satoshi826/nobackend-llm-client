# Text in a font of its own: characters that differ from the rest, boxes and what runs over them, lines along a curve,
# and texts turned into curves and meshes
import bpy, math, os

bpy.ops.wm.read_factory_settings(use_empty=True)
F = bpy.data.fonts.load(os.environ["FONT_FILE"])
again = bpy.data.fonts.load(os.environ["FONT_FILE"], check_existing=True)
assert again == F and len(bpy.data.fonts) == 1
scene = bpy.context.collection
mats = [bpy.data.materials.new(n) for n in ("Ink", "Red")]


def text(name, body, at, boxes=(), formats=None, **settings):
    c = bpy.data.curves.new(name, "FONT")
    c.font = c.font_bold = c.font_italic = c.font_bold_italic = F
    c.body = body
    for m in mats:
        c.materials.append(m)
    for k, v in settings.items():
        setattr(c, k, v)
    for i, own in (formats or {}).items():
        for k, v in own.items():
            setattr(c.body_format[i], k, v)
    o = bpy.data.objects.new(name, c)
    o.location = (*at, 0)
    scene.objects.link(o)
    bpy.context.view_layer.objects.active = o
    for i, (x, y, w, h) in enumerate(boxes):
        if i:
            bpy.ops.font.textbox_add()
        b = c.text_boxes[i]
        b.x, b.y, b.width, b.height = x, y, w, h
    return o


def path(name, points, cyclic=False, **settings):
    c = bpy.data.curves.new(name, "CURVE")
    c.dimensions = "3D"
    s = c.splines.new("POLY")
    s.points.add(len(points) - 1)
    for p, co in zip(s.points, points):
        p.co = (*co, 0, 1)
    s.use_cyclic_u = cyclic
    o = bpy.data.objects.new(name, c)
    for k, v in settings.items():
        setattr(o, k, v)
    scene.objects.link(o)
    return o


LONG = "The quick brown fox jumps over the lazy dog, twice-over"
text("Formats", "Plain Bold a lot", (0, 0), formats={0: dict(use_underline=True), 1: dict(use_underline=True, kerning=4), 2: dict(use_small_caps=True), 4: dict(material_index=1), 6: dict(use_bold=True, use_underline=True), 7: dict(use_small_caps=True, use_underline=True, material_index=1)})
text("Low", "gy Qj", (0, -2), formats={i: dict(use_underline=True) for i in range(5)}, underline_position=-0.1, underline_height=0.1, small_caps_scale=0.6, shear=0.3, size=1.5)
for i, a in enumerate(("LEFT", "CENTER", "RIGHT", "JUSTIFY", "FLUSH")):
    text("Wrapped " + a, LONG, (10 * i, -10), boxes=[(0.5, 0.2, 6, 0)], align_x=a, space_word=1.2, space_character=1.1)
for i, a in enumerate(("TOP", "TOP_BASELINE", "CENTER", "BOTTOM_BASELINE", "BOTTOM")):
    text("Boxed " + a, LONG, (10 * i, -20), boxes=[(0, 0, 6, 6)], align_y=a, size=0.8)
for i, a in enumerate(("NONE", "SCALE", "TRUNCATE")):
    text("Over " + a, "Quick\nbrown\nfox\njumps\nover" if a == "SCALE" else LONG, (12 * i, -30), boxes=[(0, 0, 5, 2.4), (6, 0, 4, 2.4)], overflow=a)
bend = path("Bend", [(0, 0), (3, 0), (5, 1.5), (5, 6)], location=(4, 4, 4), rotation_euler=(0, 0, 0.5), scale=(1.2, 2, 1))
ring = path("Ring", [(3 * math.cos(k / 4), 3 * math.sin(k / 4)) for k in range(25)], cyclic=True)
# Blender's exporter writes a text along a curve straight; as a mesh it is as one sees it
for i, a in enumerate(("LEFT", "CENTER", "RIGHT", "FLUSH")):
    text("Along " + a, "Along a way", (12 * i, -40), align_x=a, follow_curve=bend, offset_y=0.1, formats={k: dict(use_underline=True) for k in range(3)})
text("Round", "Round and round it goes, far too long", (0, -50), follow_curve=ring, extrude=0.05)
for o in ([o for o in bpy.data.objects if o.type == "FONT" and o.data.follow_curve] + [text("Raised", "Hj", (10, -50), extrude=0.1, bevel_depth=0.02, formats={0: dict(use_underline=True)}), text("Meshed", "R&j", (14, -50), formats={1: dict(material_index=1)}), text("Curved", "R&j", (18, -50), formats={1: dict(material_index=1)})]):
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    if o.name == "Meshed" or o.data.follow_curve:
        bpy.ops.object.convert(target="MESH")
    if o.name == "Curved":
        bpy.ops.object.convert(target="CURVE")
        o.data.splines[0].bezier_points[0].co.x -= 0.3
        o.data.extrude = 0.1
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-317.glb")
