# The operators that add a curve, and NURBS splines: open and closed, reaching their ends or not, with a Bézier curve's
# knots, of each order, with points that weigh more or less, and with radius and tilt along them
import bpy, math, os

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def tell(o):
    out.append([o.name, o.data.name, *[round(x, 4) for x in (*o.location, *o.scale)], o.data.dimensions, o.data.resolution_u])
    for s in o.data.splines:
        out.append([s.type, s.use_cyclic_u, s.use_endpoint_u, s.use_bezier_u, s.resolution_u] + ([s.order_u] if s.type == "NURBS" else []))
        out.append([round(x, 4) + 0.0 for p in s.points for x in (*p.co, p.weight, p.radius)])
        out.append([x for p in s.bezier_points for x in (p.handle_left_type, p.handle_right_type, *[round(v, 4) + 0.0 for v in (*p.handle_left, *p.co, *p.handle_right)])])


for i, op in enumerate(("bezier_curve", "bezier_circle", "nurbs_curve", "nurbs_circle", "nurbs_path")):
    add = getattr(bpy.ops.curve, f"primitive_{op}_add")
    add(radius=0.8, location=(i * 4, 0, 0), rotation=(0.3 * i, 0, 0.2), scale=(1, 2, 1))
    o = bpy.context.object
    o.data.bevel_depth = 0.1
    o.data.bevel_resolution = 1
    o.data.use_fill_caps = True
    tell(o)
    add(location=(i * 4, 3, 0))
    tell(bpy.context.object)

# A closed spline filled in 2D
bpy.ops.curve.primitive_nurbs_circle_add(location=(0, 6, 0))
disc = bpy.context.object
disc.data.dimensions = "2D"
disc.data.fill_mode = "BOTH"
disc.data.extrude = 0.2

k = 0
for n in (2, 3, 4, 6, 9):
    for order in (2, 3, 4, 6):
        for closed, ends, knots in ((0, 0, 0), (0, 1, 0), (0, 0, 1), (0, 1, 1), (1, 0, 0), (1, 1, 0), (1, 0, 1), (1, 1, 1)):
            if n < 3 and closed:
                continue
            c = bpy.data.curves.new("Spline", "CURVE")
            c.dimensions = "3D"
            c.bevel_depth = 0.05
            c.bevel_resolution = 0
            s = c.splines.new("NURBS")
            s.points.add(n - 1)
            for i, p in enumerate(s.points):
                p.co = (i * 0.4, 0.5 * math.sin(i * 2 + k), 0.4 * math.cos(i * 3 + k), 1 if k % 3 else 0.4 + 0.3 * (i % 3))
                p.radius = 1 + 0.5 * (i % 2)
                p.tilt = 0.2 * i if k % 2 else 0
            s.order_u = order
            s.use_cyclic_u, s.use_endpoint_u, s.use_bezier_u, s.resolution_u = bool(closed), bool(ends), bool(knots), 2 + k % 3
            o = bpy.data.objects.new(f"n{n} o{order} {closed}{ends}{knots}", c)
            o.location = (k % 16 * 4, 10 + k // 16 * 3, 0)
            bpy.context.collection.objects.link(o)
            k += 1

# An order set before there are points for it, and points that weigh nothing
c = bpy.data.curves.new("Early", "CURVE")
c.dimensions = "3D"
s = c.splines.new("NURBS")
s.order_u = 5
s.points.add(4)
for i, p in enumerate(s.points):
    p.co = (i, i * i * 0.3, 0, 1)
out.append(s.order_u)
s.type = "POLY"
out.append([s.type, len(s.points)])
s.type = "NURBS"
c.bevel_depth = 0.05
bpy.context.collection.objects.link(bpy.data.objects.new("Early", c))

bpy.context.scene["out"] = [str(x) for x in out]
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "86.glb", export_format="GLB", export_extras=True)
