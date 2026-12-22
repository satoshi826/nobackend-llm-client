# Closed tubes: cyclic splines with a round bevel, flat and not, with radii and tilts
import bpy, os, math
from math import sin, cos, tau
out = os.environ.get("OUT", "/tmp/")
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

def tube(name, kind, pts, x, radii=None, tilts=None, **settings):
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth, cu.bevel_resolution, cu.use_fill_caps = 0.1, 2, True
    for k, v in settings.items():
        setattr(cu, k, v)
    sp = cu.splines.new(kind)
    if kind == "POLY":
        sp.points.add(len(pts) - 1)
        for p, co in zip(sp.points, pts):
            p.co = (*co, 1)
    else:
        sp.bezier_points.add(len(pts) - 1)
        for p, co in zip(sp.bezier_points, pts):
            p.co = co
            p.handle_left_type = p.handle_right_type = "AUTO"
        sp.resolution_u = 5
    ps = sp.points if kind == "POLY" else sp.bezier_points
    for i, p in enumerate(ps):
        if radii:
            p.radius = radii[i % len(radii)]
        if tilts:
            p.tilt = tilts[i % len(tilts)]
    sp.use_cyclic_u = True
    o = bpy.data.objects.new(name, cu)
    o.location.x = x
    scene.collection.objects.link(o)

flat = [(cos(i / 12 * tau), sin(i / 12 * tau), 0) for i in range(12)]
upright = [(cos(i / 9 * tau), 0, sin(i / 9 * tau)) for i in range(9)]
knot = [(sin(t) + 2 * sin(2 * t), cos(t) - 2 * cos(2 * t), -sin(3 * t)) for t in (i / 40 * tau for i in range(40))]
bent = [(0, 0, 0), (2, 0, 0.3), (2, 2, 1), (0, 1.5, -0.4)]
for y, kind in enumerate(("POLY", "BEZIER")):
    for i, (name, pts) in enumerate((("Flat", flat), ("Upright", upright), ("Knot", knot), ("Bent", bent))):
        tube(f"{name} {kind}", kind, pts, i * 6, radii=(1, 0.6, 1.3) if name == "Bent" else None, tilts=(0, 0.4) if name == "Knot" else None)
tube("Triangle", "POLY", [(0, 0, 0), (1, 0, 0), (0, 1, 0)], -6, use_fill_caps=False)
bpy.ops.export_scene.gltf(filepath=out + "closed.glb")
