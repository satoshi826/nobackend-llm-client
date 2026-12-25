# The Curve modifier: rails and pipes bent along curves, on every axis, with the curve's stretch and bounds clamp, its
# radius and tilt, closed curves, a vertex group, and objects that are moved, turned and scaled
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def curve(name, points, kind="BEZIER", cyclic=False, resolution=8, **settings):
    data = bpy.data.curves.new(name, "CURVE")
    data.dimensions = "3D"
    data.resolution_u = resolution
    spline = data.splines.new(kind)
    if kind == "BEZIER":
        spline.bezier_points.add(len(points) - 1)
        for p, co in zip(spline.bezier_points, points):
            p.co = co
            p.handle_left_type = p.handle_right_type = "AUTO"
    else:
        spline.points.add(len(points) - 1)
        for p, co in zip(spline.points, points):
            p.co = (*co, 1)
    spline.use_cyclic_u = cyclic
    if kind == "NURBS":
        spline.order_u = 3
        spline.use_endpoint_u = True
    for k, v in settings.items():
        setattr(data, k, v)
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    return obj


def beam(name, path, location=(0, 0, 0), size=(3.0, 0.2, 0.3), axis=0, cuts=12, **settings):
    """A box cut across, long along one axis"""
    verts, faces = [], []
    for i in range(cuts + 1):
        along = size[0] * i / cuts
        for y, z in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            p = (along, y * size[1] / 2, z * size[2] / 2)
            verts.append(tuple(p[(k - axis) % 3] for k in range(3)))
    for i in range(cuts):
        for k in range(4):
            a, b = i * 4 + k, i * 4 + (k + 1) % 4
            faces.append((a, b, b + 4, a + 4))
    faces += [(3, 2, 1, 0), tuple(cuts * 4 + k for k in range(4))]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    obj.location = location
    m = obj.modifiers.new("Curve", "CURVE")
    m.object = path
    for k, v in settings.items():
        setattr(m, k, v)
    return obj


wave = [(0, 0, 0), (1, 1, 0), (2.2, 0.2, 0.5), (3.5, 0.8, 0.2)]
beam("rail", curve("wave", wave))

for i, deform in enumerate(("NEG_X", "POS_Y", "NEG_Y", "POS_Z", "NEG_Z")):
    at = (0, 3 * (i + 1), 0)
    path = curve("path" + deform, wave)
    path.location = at
    beam("beam" + deform, path, at, axis="XYZ".index(deform[-1]), deform_axis=deform)

# Over the whole length of the curve, from the mesh's own end, and both
for i, (stretch, bounds) in enumerate(((True, False), (False, True), (True, True))):
    path = curve(f"fit{i}", wave, use_stretch=stretch, use_deform_bounds=bounds)
    path.location = (6, 3 * i, 0)
    beam(f"fitted{i}", path, (6, 3 * i, 0), size=(1.0, 0.2, 0.2) if stretch else (3.0, 0.2, 0.3))

# The radius and tilt of the points, with and without the radius
for i, use in enumerate((True, False)):
    path = curve(f"swell{i}", wave, use_radius=use, use_stretch=True, use_deform_bounds=True)
    for p, radius, tilt in zip(path.data.splines[0].bezier_points, (1, 2.5, 0.5, 1), (0, math.pi / 3, math.pi / 2, math.pi)):
        p.radius = radius
        p.tilt = tilt
    path.location = (12, 3 * i, 0)
    beam(f"swollen{i}", path, (12, 3 * i, 0))

# A closed curve goes round again
ring = curve("ring", [(2, 0, 0), (0, 2, 0.4), (-2, 0, 0), (0, -2, -0.4)], cyclic=True)
ring.location = (18, 0, 0)
beam("chain", ring, (16, -1, 0), size=(16.0, 0.2, 0.2), cuts=64)
loop = curve("loop", [(2, 0, 0), (0, 2, 0.4), (-2, 0, 0), (0, -2, -0.4)], kind="POLY", cyclic=True, use_stretch=True, use_deform_bounds=True)
loop.location = (18, 6, 0)
beam("band", loop, (18, 6, 0), cuts=32, deform_axis="NEG_X")

# Straight up, NURBS, and the objects moved, turned and scaled
up = curve("up", [(0, 0, 0), (0, 0, 1.5), (0.5, 0, 2.5), (0.5, 1, 3)], kind="NURBS")
up.location = (24, 0, 0)
beam("stalk", up, (24, 0, 0), axis=2, deform_axis="POS_Z")
turned = curve("turned", wave)
turned.location = (24, 5, 1)
turned.rotation_euler = (0.3, -0.2, 0.7)
turned.scale = (1.5, 1.5, 1.5)
o = beam("askew", turned, (25, 4, 0.5))
o.rotation_euler = (0.1, 0.2, -0.3)
o.scale = (1.2, 0.8, 1)

# A vertex group: the near end stays, the far end follows the curve
for i, invert in enumerate((False, True)):
    path = curve(f"held{i}", wave, use_deform_bounds=True)
    path.location = (30, 4 * i, 0)
    o = beam(f"tail{i}", path, (30, 4 * i, 0.5))
    group = o.vertex_groups.new(name="bend")
    for v in o.data.vertices:
        if v.co.x > 0.6:
            group.add([v.index], min(1.0, (v.co.x - 0.6) / 1.5), "REPLACE")
    o.modifiers["Curve"].vertex_group = "bend"
    o.modifiers["Curve"].invert_vertex_group = invert

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-160.glb", export_apply=True)
