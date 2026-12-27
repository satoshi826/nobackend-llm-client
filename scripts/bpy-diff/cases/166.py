# Array: by an offset object, fitted to a length or a curve, with caps, the ends merged, and the copies' UVs moved
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)


def arrayed(obj, **settings):
    m = obj.modifiers.new("Array", "ARRAY")
    for k, v in settings.items():
        setattr(m, k, v)
    return obj


def empty(name, location=(0, 0, 0), rotation=(0, 0, 0), scale=(1, 1, 1)):
    o = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(o)
    o.location, o.rotation_euler, o.scale = location, rotation, scale
    return o


def box(location, size=1.0, shift=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=size, location=location)
    o = bpy.context.object
    for v in o.data.vertices:
        v.co.x += shift[0]
        v.co.y += shift[1]
        v.co.z += shift[2]
    return o


def cone(name, location, radius):
    bpy.ops.mesh.primitive_cone_add(vertices=8, radius1=radius, depth=radius, location=location)
    o = bpy.context.object
    o.name = name
    o.data.materials.append(bpy.data.materials.new(name))
    return o


# Spiral stairs: each step turned and raised from the one before
step = box((0, 0, 0), 0.5, (1.0, 0, 0))
step.scale = (1, 0.6, 0.3)
arrayed(step, count=10, use_relative_offset=False, use_object_offset=True,
        offset_object=empty("turn", (0, 0, 0.2), (0, 0, math.radians(25))))

# A ring closed on itself: the ends merge, and the middle point all pieces share
bpy.ops.mesh.primitive_circle_add(vertices=4, radius=1, fill_type="TRIFAN", location=(5, 0, 0))
pie = bpy.context.object
for v in pie.data.vertices:
    v.co.x, v.co.y = max(v.co.x, 0), max(v.co.y, 0)
half = bpy.data.meshes.new("wedge")
half.from_pydata([(0, 0, 0), (2, 0, 0), (0, 2, 0)], [], [(0, 1, 2)])
pie.data = half
arrayed(pie, count=4, use_relative_offset=False, use_object_offset=True, use_merge_vertices=True,
        use_merge_vertices_cap=True, offset_object=empty("quarter", (5, 0, 0), (0, 0, math.pi / 2)))

# Shrinking and turning, with all three offsets at once
leaf = box((10, 0, 0), 0.6)
arrayed(leaf, count=5, use_constant_offset=True, constant_offset_displace=(0.1, 0, 0.2), relative_offset_displace=(0.8, 0, 0),
        use_object_offset=True, offset_object=empty("shrink", (10, 0.3, 0), (0.1, 0, 0.3), (0.85, 0.85, 0.85)))

# A fence as long as asked, with posts at its ends
post = cone("post", (50, 50, 0), 0.4)
tip = cone("tip", (60, 60, 0), 0.7)
rail = box((0, 6, 0), 1.0)
arrayed(rail, fit_type="FIT_LENGTH", fit_length=5.0, start_cap=post, end_cap=tip)
arrayed(box((0, 9, 0), 0.5), fit_type="FIT_LENGTH", fit_length=3.0, relative_offset_displace=(1.5, 0, 0),
        use_constant_offset=True, constant_offset_displace=(0.1, 0.2, 0))

# Chain links along curves of each kind
for k, kind in enumerate(("POLY", "BEZIER", "NURBS")):
    cu = bpy.data.curves.new(kind, "CURVE")
    cu.dimensions = "3D"
    s = cu.splines.new(kind)
    points = [(0, 0, 0), (2, 1, 0), (4, -1, 1), (6, 0, 0)]
    if kind == "BEZIER":
        s.bezier_points.add(len(points) - 1)
        for p, co in zip(s.bezier_points, points):
            p.co = co
            p.handle_left_type = p.handle_right_type = "AUTO"
    else:
        s.points.add(len(points) - 1)
        for p, co in zip(s.points, points):
            p.co = (*co, 1)
        s.use_endpoint_u = True
    s.use_cyclic_u = kind == "POLY"
    path = bpy.data.objects.new(kind, cu)
    bpy.context.collection.objects.link(path)
    path.location = (-10, k * 4, 0)
    path.scale = (1.5, 1, 1)
    bpy.context.view_layer.update()
    arrayed(box((14, 6 + 2 * k, 0), 0.5), fit_type="FIT_CURVE", curve=path, relative_offset_displace=(1.1, 0, 0))

# Caps that merge onto the ends, and UVs that move from copy to copy
cap = box((20, 20, 0), 1.0)
plank = box((0, 12, 0), 1.0)
for d in plank.data.uv_layers[0].data:
    d.uv = d.uv * 0.25
arrayed(plank, count=3, offset_u=0.3, offset_v=0.1, use_merge_vertices=True, start_cap=cap, end_cap=cap)

# Weights kept by the merged copies, and by a cap only for the groups the array has
def strip(name, location, groups):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)], [], [(0, 1, 2, 3)])
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location = location
    for i, g in enumerate(groups):
        o.vertex_groups.new(name=g).add([1, 3], 0.2 * (i + 1), "REPLACE")
    return o


bent = strip("bent", (0, 15, 0), ("a", "b"))
arrayed(bent, count=3, use_merge_vertices=True, start_cap=strip("end", (0, 30, 0), ("c", "b")))
me = bent.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
bpy.context.scene["weights"] = repr([sorted((g.group, round(g.weight, 4)) for g in v.groups) for v in me.vertices])

for o in (post, tip, cap, bpy.data.objects["end"]):
    bpy.data.objects.remove(o)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-166.glb", export_apply=True, export_extras=True)
