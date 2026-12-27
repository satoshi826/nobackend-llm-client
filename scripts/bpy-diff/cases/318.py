# A flat curve whose outlines have different materials: each material is filled on its own
import bpy, math

bpy.ops.wm.read_factory_settings(use_empty=True)
mats = [bpy.data.materials.new(n) for n in ("A", "B", "C")]


def ring(c, x, r, m, n):
    s = c.splines.new("POLY")
    s.points.add(n - 1)
    s.use_cyclic_u = True
    s.material_index = m
    for i, p in enumerate(s.points):
        p.co = (x + r * math.cos(i * math.tau / n), r * math.sin(i * math.tau / n), 0, 1)


A, B, C, HOLE, INNER = (0, 1, 0, 5), (5, 1, 1, 6), (10, 1, 2, 7), (5, 0.5, 2, 4), (0, 0.5, 0, 6)
at = 0
for rings in ((A, B, C), (C, B, A), (B, A, HOLE, INNER), (HOLE, INNER, A, B)):
    for kw in ({}, dict(extrude=0.1), dict(extrude=0.1, bevel_depth=0.05), dict(fill_solver="SWEEP_LINE"), dict(fill_mode="FRONT", bevel_depth=0.05)):
        c = bpy.data.curves.new("Rings", "CURVE")
        c.dimensions = "2D"
        c.fill_mode = "BOTH"
        for m in mats:
            c.materials.append(m)
        for r in rings:
            ring(c, *r)
        for k, v in kw.items():
            setattr(c, k, v)
        o = bpy.data.objects.new("Rings", c)
        o.location.y = at = at + 3
        bpy.context.collection.objects.link(o)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-318.glb")
