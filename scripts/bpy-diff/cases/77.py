# Tubes: points in one place, unevenly spaced automatic handles, the faces of the caps
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = {}
A, B, C, D = (0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0.5)


def tube(name, points, kind="POLY", cyclic=False, resolution=4, **settings):
    c = bpy.data.curves.new(name, "CURVE")
    c.dimensions = "3D"
    c.bevel_depth = 0.1
    c.bevel_resolution = resolution
    c.use_fill_caps = True
    for k, v in settings.items():
        setattr(c, k, v)
    s = c.splines.new(kind)
    s.use_cyclic_u = cyclic
    if kind == "POLY":
        s.points.add(len(points) - 1)
        for i, (p, q) in enumerate(zip(s.points, points)):
            p.co = (*q, 1)
            p.radius = 1 + i / 4
    else:
        s.bezier_points.add(len(points) - 1)
        for p, q in zip(s.bezier_points, points):
            p.co = q
            p.handle_left_type = p.handle_right_type = "AUTO"
    o = bpy.data.objects.new(name, c)
    o.location.x = 2 * len(bpy.data.objects)
    bpy.context.collection.objects.link(o)
    bpy.context.view_layer.update()
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    # The caps by their corners: a round one can be cut into triangles in many ways that are as good
    caps = [p.vertices for p in me.polygons if len(p.vertices) == 3]
    out[name] = [len(me.vertices), len(caps), sorted({v for c in caps for v in c})]


tube("Twice", [A, B, B, C, D])
tube("Ends", [A, A, B, C, C], resolution=2)
tube("Closed", [A, B, C, D, A], cyclic=True, resolution=0)
tube("Near", [A, B, (1.0001, 0, 0), C], resolution=1)
tube("Uneven", [A, B, (1.1, 0, 0), C, D], "BEZIER")
tube("Pause", [A, B, B, C, D], "BEZIER")
tube("Down", [B, (1, 0, -1), (1.5, 0, -1.5)])
tube("Flat", [A, B, B, C, (0, 1, 0)], cyclic=True, dimensions="2D", bevel_depth=0, extrude=0.2)
bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "77.glb", export_format="GLB", export_extras=True)
