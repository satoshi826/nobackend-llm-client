# What is drawn along a curve: extruded, moved aside, half of it, along another curve, by a taper and between two factors
import os

import bpy

place = 0


def link(ob):
    global place
    bpy.context.collection.objects.link(ob)
    ob.location = (place % 12 * 4, place // 12 * 4, 0)
    place += 1
    return ob


def line(c, kind, points, cyclic=False):
    s = c.splines.new(kind)
    if kind == "BEZIER":
        s.bezier_points.add(len(points) - 1)
        for p, (x, y, z) in zip(s.bezier_points, points):
            p.co, p.handle_left, p.handle_right = (x, y, z), (x - 0.3, y - 0.2, z), (x + 0.3, y + 0.2, z)
    else:
        s.points.add(len(points) - 1)
        for i, (p, co) in enumerate(zip(s.points, points)):
            p.co, p.radius = (*co, 1), 1 + i * 0.2
    s.use_cyclic_u = cyclic


def profile(name, *splines):
    c = bpy.data.curves.new(name, "CURVE")
    c.dimensions = "2D"
    for points, cyclic in splines:
        line(c, "POLY", [(x, y, 0) for x, y in points], cyclic)
    return link(bpy.data.objects.new(name, c))


molding = profile("Molding", (((-0.03, 0), (0.03, 0), (0.03, 0.1)), False))
ring = profile("Ring", (((-0.1, -0.1), (0.1, -0.1), (0.15, 0.1), (-0.1, 0.1)), True))
rails = profile("Rails", (((-0.3, 0), (-0.2, 0), (-0.2, 0.1)), False), (((0.2, 0), (0.3, 0), (0.3, 0.1), (0.2, 0.1)), True))
taper = profile("Taper", (((0, 0.4), (1, 1.2), (2, 0.8)), False))

WAYS = {
    "ribbon": dict(extrude=0.1), "ribbon aside": dict(extrude=0.1, offset=0.15), "aside": dict(offset=0.15), "tube aside": dict(bevel_depth=0.1, offset=0.15),
    "full": dict(extrude=0.1, bevel_depth=0.05, bevel_resolution=1), "half": dict(extrude=0.1, bevel_depth=0.05, bevel_resolution=1, fill="HALF"), "front": dict(extrude=0.1, bevel_depth=0.05, fill="FRONT"),
    "back": dict(extrude=0.1, bevel_depth=0.05, fill="BACK"), "half tube": dict(bevel_depth=0.1, bevel_resolution=2, fill="HALF"), "front of a tube": dict(bevel_depth=0.1, bevel_resolution=2, fill="FRONT"),
    "back of a tube": dict(bevel_depth=0.1, bevel_resolution=2, fill="BACK"), "capped": dict(extrude=0.1, bevel_depth=0.05, use_fill_caps=True), "half, capped": dict(extrude=0.1, bevel_depth=0.05, use_fill_caps=True, fill="HALF"),
    "molding": dict(bevel_object=molding), "molding aside": dict(bevel_object=molding, offset=0.15), "capped ring": dict(bevel_object=ring, use_fill_caps=True), "rails": dict(bevel_object=rails),
    "tapered": dict(extrude=0.1, bevel_depth=0.05, taper_object=taper), "tapered more": dict(extrude=0.1, taper_object=taper, taper_radius_mode="MULTIPLY"), "tapered molding": dict(bevel_object=molding, taper_object=taper),
    "filled molding": dict(bevel_object=molding, fill="HALF"), "filled ring": dict(bevel_object=ring, fill="HALF"), "filled rails": dict(bevel_object=rails, fill="FRONT"), "filled, tapered": dict(extrude=0.1, bevel_depth=0.05, taper_object=taper, fill="HALF"),
    "part": dict(extrude=0.1, bevel_factor_start=0.2, bevel_factor_end=0.7), "part, tapered": dict(extrude=0.1, bevel_depth=0.05, bevel_factor_start=0.3, bevel_factor_end=0.9, taper_object=taper, use_map_taper=True),
    "part of a molding": dict(bevel_object=molding, bevel_factor_start=0.1, bevel_factor_end=0.6, bevel_factor_mapping_start="SPLINE", bevel_factor_mapping_end="SEGMENTS"),
}
SIDES = {"HALF": "BOTH", "FULL": "NONE"}
for dims in ("3D", "2D"):
    for kind, cyclic in (("POLY", False), ("POLY", True), ("BEZIER", False), ("BEZIER", True)):
        for name, ways in WAYS.items():
            c = bpy.data.curves.new(f"{dims} {kind} {cyclic} {name}", "CURVE")
            c.dimensions, c.resolution_u, c.bevel_resolution = dims, 3, 0
            if dims == "2D":
                c.fill_solver = "SWEEP_LINE" if "cap" in name else "CDT"
            line(c, kind, ((0, 0, 0), (1, 0, 0), (1, 1, 0.3 if dims == "3D" else 0)), cyclic)
            for k, v in ways.items():
                if k == "fill":
                    c.fill_mode = SIDES.get(v, v) if dims == "2D" else v
                else:
                    setattr(c, k, v)
            if "bevel_object" in ways:
                c.bevel_mode = "OBJECT"
            link(bpy.data.objects.new(c.name, c))
for name, ways in WAYS.items():
    if "part" in name or "fill" in ways:
        continue
    t = bpy.data.curves.new(f"text {name}", "FONT")
    t.body, t.size, t.resolution_u, t.bevel_resolution = "Lo", 3, 2, 0
    if "INTER" in os.environ:
        t.font = bpy.data.fonts.load(os.environ["INTER"], check_existing=True)
    for k, v in ways.items():
        setattr(t, k, v)
    if "bevel_object" in ways:
        t.bevel_mode = "OBJECT"
    link(bpy.data.objects.new(t.name, t))

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-313.glb", export_apply=True)
