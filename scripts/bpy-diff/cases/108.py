# Bézier handles in space: a part between two vector handles is one step, and an automatic handle stays where it is worked out
import bpy, json, os

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
r = lambda v: [round(x, 4) for x in v]
KINDS = ("AUTO", "VECTOR", "ALIGNED", "FREE")

for i, kinds in enumerate(([("VECTOR", "VECTOR")], [("AUTO", "VECTOR"), ("VECTOR", "AUTO")], [("VECTOR", "VECTOR"), ("AUTO", "AUTO")])):
    for cyclic in (False, True):
        cu = bpy.data.curves.new(f"Rail {i} {cyclic}", "CURVE")
        cu.dimensions = "3D"
        cu.bevel_depth, cu.bevel_resolution, cu.use_fill_caps = 0.1, 2, True
        sp = cu.splines.new("BEZIER")
        sp.bezier_points.add(3)
        sp.use_cyclic_u = cyclic
        for k, p in enumerate(sp.bezier_points):
            p.co = [(0, 0, 0), (2, 0, 0), (2, 2, 1), (0, 2, 0.5)][k]
            p.handle_left_type, p.handle_right_type = kinds[k % len(kinds)]
        o = bpy.data.objects.new(cu.name, cu)
        o.location = (i * 4, 4 * cyclic, 0)
        bpy.context.collection.objects.link(o)

cu = bpy.data.curves.new("Handles", "CURVE")
sp = cu.splines.new("BEZIER")
sp.bezier_points.add(2)
for i, p in enumerate(sp.bezier_points):
    p.co = (i * 2, i % 2, 0)
b = sp.bezier_points[1]
for left in KINDS:
    for right in KINDS:
        b.handle_left_type, b.handle_right_type = left, right
        b.handle_right = (3, 3, 0)
        out.append([left, right, b.handle_left_type, b.handle_right_type, r(b.handle_left), r(b.handle_right)])
        b.handle_left = (1, 3, 1)
        out.append([b.handle_left_type, b.handle_right_type, r(b.handle_left), r(b.handle_right)])

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "108.glb", export_format="GLB", export_extras=True)
