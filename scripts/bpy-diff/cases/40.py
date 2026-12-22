# mathutils: every type's methods, kdtree, bvhtree and geometry, their values kept as custom properties
import bpy, math
from mathutils import Vector, Matrix, Euler, Quaternion, Color, geometry
from mathutils.kdtree import KDTree
from mathutils.bvhtree import BVHTree
from mathutils.interpolate import poly_3d_calc
bpy.ops.wm.read_factory_settings(use_empty=True)
out = {}
def flat(v):
    if isinstance(v, Matrix):
        return [x for r in v for x in r]
    if hasattr(v, "__len__"):
        return [y for x in v for y in flat(x)]
    return [-999.0 if v is None else float(v)]
def keep(name, v):
    out[name] = [round(x, 4) + 0.0 for x in flat(v)]
def changed(o, name, *a):
    getattr(o, name)(*a)
    return o
a, b = Vector((0.3, -1.2, 0.7)), Vector((1.1, 0.4, -0.5))
for i, v in enumerate((a, b, Vector((0.1, 0.2, 3)), Vector((1, 0, 0)), Vector((0, 2, 0)), Vector((2, 2, 2)), Vector((2, 2, 1)), Vector((2, 1, 2)), Vector((1, -2, 2)), Vector((3, 4)))):
    keep(f"orthogonal{i}", v.orthogonal())
keep("angle_signed", [Vector((1, 0.2)).angle_signed(Vector(p)) for p in ((0, 1), (-1, 0.5), (0.3, -2))])
keep("slerp", [a.slerp(b, t) for t in (0, 0.3, 1)])
keep("make", [Vector.Range(3), Vector.Range(1, 9, 2), Vector.Linspace(0, 1, 4), Vector.Repeat((1, 2), 4)])
keep("resize", [changed(a.copy(), "resize_4d"), changed(a.copy(), "resize_2d")])
e = Euler((0.4, -0.9, 2.1))
for order in ("XYZ", "XZY", "YXZ", "YZX", "ZXY", "ZYX"):
    f = Euler((0.4, -0.9, 2.1), order)
    keep("euler" + order, [f.to_matrix(), f.to_quaternion(), e.to_matrix().to_euler(order), changed(f.copy(), "rotate", e), changed(f.copy(), "rotate_axis", "Y", 0.7)])
keep("compatible", changed(Euler((3.0, 0.1, -3.0)), "make_compatible", Euler((-3.0, 0, 3.1))))
q, r = Quaternion((0.7, 0.2, -0.4, 0.3)).normalized(), Quaternion((0, 0, 1), 1.2)
keep("quaternion", [q.conjugated(), q.cross(r), q + r, q - r, q @ r, q.slerp(r, 0.4), changed(q.copy(), "rotate", r), changed(q.copy(), "rotate", e), q.to_exponential_map(), q.rotation_difference(r)])
for axis in "XYZ":
    swing, twist = q.to_swing_twist(axis)
    keep("swing" + axis, [swing, twist])
c = Color((0.2, 0.5, 0.9))
keep("color", [c.hsv, c.h, c.s, c.v, c * 0.5, c + c, c - c * 0.1, c.from_scene_linear_to_srgb(), c.from_srgb_to_scene_linear()])
c.hsv = (0.1, 0.8, 0.6)
keep("hsv", [c.r, c.g, c.b])
c.s = 0.3
keep("hsv.s", [c.r, c.g, c.b])
m = Matrix.LocRotScale(a, e, (1, 2, 3))
keep("matrix", [m.to_translation(), m.adjugated(), m.normalized(), changed(m.to_3x3(), "rotate", r), Matrix.Shear("XY", 3, (0.2, 0.3)), Matrix.Shear("X", 2, 0.4), Matrix.OrthoProjection("XY", 3), Matrix.OrthoProjection("X", 2), Matrix.OrthoProjection(a, 4), m.is_identity, m.to_3x3().is_orthogonal_axis_vectors])
tri = [(0, 0, 0), (1, 0.1, 0.2), (0.2, 1, -0.1)]
g = geometry
p = (0.3, 0.2, 2)
keep("geometry", [g.normal(*tri), g.normal(tri + [(-1, 1, 0.3)]), g.normal(tri + [(-1, 1, 0.3), (-1, 0, 0)]), g.area_tri(*tri), g.volume_tetrahedron(*tri, p), g.distance_point_to_plane(p, tri[1], (0, 1, 2)),
    g.intersect_line_plane(p, tri[1], (0, 0, 0.5), (0, 0.2, 1)), g.intersect_line_line(p, tri[1], tri[0], tri[2]), g.intersect_line_line_2d((0, 0), (1, 1), (0, 1), (1, 0.2)), g.intersect_point_line(p, tri[1], tri[2]),
    g.intersect_line_sphere(p, tri[0], (0, 0, 0), 0.5), g.intersect_line_sphere(p, tri[0], (0, 0, 0), 0.5, False), g.intersect_ray_tri(*tri, (0, 0, -1), p), g.intersect_point_tri(p, *tri), g.closest_point_on_tri((3, 1, 2), *tri),
    g.intersect_point_tri_2d((0.3, 0.2), (0, 0), (1, 0), (0, 1)), g.intersect_point_tri_2d((3, 0.2), (0, 0), (1, 0), (0, 1)), g.barycentric_transform(p, *tri, (1, 0, 0), (3, 0, 0), (1, 1, 4)), g.interpolate_bezier((0, 0, 0), (1, 0, 0), (1, 1, 0), (2, 1, 1), 5)])
keep("poly", poly_3d_calc([Vector((0, 0, 0)), Vector((2, 0, 0)), Vector((2, 1, 0)), Vector((0, 1, 0))], Vector((0.5, 0.3, 0))))
kd = KDTree(200)
pts = [Vector((math.sin(i * 1.3) * 3, math.cos(i * 2.1) * 2, math.sin(i * 0.7))) for i in range(200)]
for i, v in enumerate(pts):
    kd.insert(v, i)
kd.balance()
keep("kdtree", [kd.find((0.2, 0.3, 0.1)), kd.find_n((1, 1, 0), 5), sorted(i for _, i, _ in kd.find_range((0, 0, 0), 1.1))])
bpy.ops.mesh.primitive_torus_add()
o = bpy.context.object
bvh = BVHTree.FromPolygons([v.co for v in o.data.vertices], [p.vertices for p in o.data.polygons])
keep("bvh", [bvh.ray_cast((1.03, 0.02, 3), (0, 0, -1)), bvh.ray_cast((0, 0.01, 3), (0, 0, -1)), bvh.find_nearest((1.15, 0.31, 0.06)), BVHTree.FromObject(o, bpy.context.evaluated_depsgraph_get()).ray_cast((3, 0.1, 0.03), (-1, 0, 0))])
for k, v in out.items():
    o[k] = v
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-40.glb", export_extras=True)
