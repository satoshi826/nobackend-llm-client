# Modifiers on curves and texts: on a curve's own points and on its surface
import os

import bpy

place = 0


def shown(ob):
    global place
    bpy.context.collection.objects.link(ob)
    ob.location = (place % 10 * 5, place // 10 * 5, 0)
    place += 1
    return ob


def curve(kind, name):
    c = bpy.data.curves.new(name, "FONT" if kind == "text" else "CURVE")
    c.resolution_u = 3
    if kind == "text":
        c.body, c.extrude = "Lo", 0.1
        if "INTER" in os.environ:
            c.font = bpy.data.fonts.load(os.environ["INTER"], check_existing=True)
        return shown(bpy.data.objects.new(name, c))
    c.dimensions = "2D" if kind == "flat" else "3D"
    if kind == "flat":
        c.fill_solver = "CDT"
    if kind == "tube":
        c.bevel_depth, c.bevel_resolution, c.use_fill_caps = 0.12, 1, True
    if kind == "flat":
        c.fill_mode, c.extrude = "BOTH", 0.1
    if kind == "poly":
        s = c.splines.new("POLY")
        s.points.add(3)
        for i, p in enumerate(s.points):
            p.co = (i, i % 2, 0, 1)
        c.bevel_depth, c.bevel_resolution = 0.11, 0
    else:
        s = c.splines.new("BEZIER")
        s.bezier_points.add(2)
        s.use_cyclic_u = kind == "flat"
        for i, p in enumerate(s.bezier_points):
            y = i % 2 * 0.8
            p.co, p.handle_left, p.handle_right = (i, y, 0), (i - 0.3, y - 0.1, 0), (i + 0.3, y + 0.1, 0.1 * (kind != "flat"))
    return shown(bpy.data.objects.new(name, c))


def add(ob, kind, **settings):
    m = ob.modifiers.new(kind, kind)
    for k, v in settings.items():
        setattr(m, k, v)
    return m


def hook(ob, sp=False):
    e = shown(bpy.data.objects.new("Hook", None))
    bpy.context.view_layer.update()
    m = add(ob, "HOOK", object=e, use_apply_on_spline=sp)
    m.vertex_indices_set([1] if ob.name.startswith("poly") else [3, 4, 5])
    e.location.z += 1


def taper(ob, sp=False):
    add(ob, "SIMPLE_DEFORM", deform_method="TAPER", factor=0.8, deform_axis="X", use_apply_on_spline=sp)


def cast(ob, sp=False):
    add(ob, "CAST", factor=0.5, use_radius_as_size=False, size=1, use_apply_on_spline=sp)


def array(ob, sp=False):
    add(ob, "ARRAY", count=2)


def smooth(ob, sp=False):
    add(ob, "SMOOTH", use_apply_on_spline=sp)


# One of each on a tube, a filled curve and a text
bend = shown(bpy.data.objects.new("Path", bpy.data.curves.new("Path", "CURVE")))
bend.data.dimensions, bend.data.resolution_u = "3D", 8
s = bend.data.splines.new("BEZIER")
s.bezier_points.add(1)
for p, x, y in zip(s.bezier_points, (0, 4), (0, 2)):
    p.co, p.handle_left, p.handle_right = (x, y, 0), (x - 1, y, 0), (x + 1, y, 0)
bpy.ops.mesh.primitive_ico_sphere_add(radius=0.6, location=(-6, 0, 0))
ball = bpy.context.object
ONE = {
    "ARRAY": dict(count=3), "SOLIDIFY": dict(thickness=0.05), "SUBSURF": dict(levels=1), "TRIANGULATE": {}, "MIRROR": dict(use_axis=(False, True, False)),
    "DECIMATE": dict(decimate_type="DISSOLVE"), "EDGE_SPLIT": {}, "WELD": {}, "CAST": dict(factor=0.4), "CURVE": dict(object=bend),
    "SHRINKWRAP": dict(target=ball, offset=1.5), "SIMPLE_DEFORM": dict(deform_method="BEND", angle=1, deform_axis="Z"), "SMOOTH": dict(iterations=2), "WAVE": dict(time_offset=-20, height=0.3),
    "REMESH": dict(voxel_size=0.11, use_smooth_shade=True),
}
for kind in ("tube", "flat", "text"):
    for name, settings in ONE.items():
        add(curve(kind, f"{kind} {name}"), name, **settings)
    ob = curve(kind, f"{kind} HOOK")
    hook(ob)
    ob = curve(kind, f"{kind} off")
    array(ob)
    ob.modifiers[0].show_viewport = False

# A line turned into a vase, a wall and a row of them
for name, stack in {
    "vase": (("SCREW", dict(steps=12, axis="X")),), "wall": (("SCREW", dict(steps=1, angle=0, screw_offset=1, axis="Z")), ("SOLIDIFY", dict(thickness=0.1))),
    "smooth vase": (("SCREW", dict(steps=6, axis="X", use_merge_vertices=True)), ("SUBSURF", dict(levels=1))), "row": (("ARRAY", dict(count=3)), ("WELD", dict(merge_threshold=0.05)), ("SCREW", dict(steps=8, axis="X"))),
    "bent vase": (("SCREW", dict(steps=8, axis="X")), ("SIMPLE_DEFORM", dict(deform_method="BEND", angle=1, deform_axis="Z"))),
}.items():
    ob = curve("bare", name)
    for kind, settings in stack:
        add(ob, kind, **settings)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-311.glb", export_apply=True)
