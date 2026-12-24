"""mathutils to the last bit: vectors, quaternions and matrices rounded where Blender rounds them, special directions,
a matrix that mirrors and one that shears, and matrices turned into each other. Each value is written in hexadecimal"""
import bpy, math, os, random
from mathutils import Euler, Matrix, Quaternion, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
random.seed(11)
out = []


def flat(x):
    return [x] if isinstance(x, (int, float)) else [z for y in x for z in flat(y)]


def exact(name, *values):
    out.append(name + " " + " ".join(float(v).hex() for v in flat(values)))


def near(name, *values):
    out.append(name + " " + " ".join(f"{v + 0.0:.5f}".replace("-0.00000", "0.00000") for v in flat(values)))


def some(size, n=3):
    return [random.uniform(-size, size) for _ in range(n)]


for i in range(6):
    a, b, t = Vector(some(3)), Vector(some(3)), random.uniform(-1.5, 1.5)
    q, e = Quaternion(some(1, 4)), Euler(some(3))
    m = Matrix([some(3, 4) for _ in range(4)])
    n = q.normalized()
    exact("vector", a * t, a / t, a.dot(b), a.length, a.length_squared, a.xy.length, a.normalized(), a.cross(b), a.lerp(b, t), a.project(b), a.reflect(b), a.orthogonal())
    exact("quaternion", n, q.magnitude, q.inverted(), q @ n, n @ a, q @ a, q.to_matrix(), n.to_matrix().to_quaternion())
    exact("euler", e.to_matrix(), e.to_quaternion(), *(Euler(e, o).to_quaternion() for o in ("XZY", "YXZ", "YZX", "ZXY", "ZYX")), *(Euler(e, o).to_matrix() for o in ("XZY", "YXZ", "YZX", "ZXY", "ZYX")))
    exact("matrix", m @ m.transposed(), m @ a, m.to_3x3() @ a, a @ m.to_3x3(), m * t, Matrix.Rotation(t, 3, "X"), Matrix.Rotation(t * 9, 2), Matrix.Rotation(t, 4, a))
    exact("track", a.to_track_quat("Z", "Y"), Quaternion(a, t))
    near("angles", a.angle(b), a.rotation_difference(b), n.angle, q.axis, q.to_euler(), n.slerp(Quaternion(b, t), 0.3), m.normalized())

axes = [Vector(v) for v in ((1, 0, 0), (0, 1, 0), (0, 0, 1), (-1, 0, 0), (0, -1, 0), (0, 0, -1), (1, 1, 0), (1, 2, 3))]
for v in axes:
    near("opposite", v.rotation_difference(-v), v.rotation_difference(v * 2))
    near("track", *(v.to_track_quat(track, up) for track, up in (("Z", "Y"), ("-Z", "Y"), ("X", "Z"), ("-X", "Y"), ("Y", "Z"), ("-Y", "X"))))
near("small", Vector((1e-30, 0, 0)).normalized(), Vector((1e-4, 0, 0)).to_track_quat("Z", "Y"))
for q in (Quaternion(), Quaternion((-1, 0, 0, 0)), Quaternion((1, 1e-3, 2e-3, 0)), Quaternion((0, 0, 0), 1), Quaternion((0, 0, 0, 0)).normalized()):
    near("still", q, q.axis, q.angle)
near("unnormalized", Quaternion((1, 2, 0.3, 0.4)).slerp(Quaternion(), 0.3), Quaternion((1, 2, 0.3, 0.4)).to_euler())

mirrored = Matrix(((1, 0.5, 0.2, 3), (-0.3, 2, 0.1, 1), (0.4, 0.1, -1.5, 2), (0, 0, 0, 1)))
placed = Matrix.LocRotScale((1, 2, 3), Euler((0.3, 0.4, 0.5)), (1, 2, 3))
near("mirrored", *mirrored.decompose(), mirrored.to_quaternion(), (-1 * Matrix.Identity(3)).to_quaternion())
near("between", placed.lerp(Matrix.LocRotScale((3, 2, 1), Euler((1.3, -0.4, 2.5)), (3, 1, 2)), 0.3), mirrored.to_3x3().lerp(placed.to_3x3(), 0.4), mirrored.lerp(placed, 0))
try:
    Matrix.Rotation(1, 3)
except ValueError as error:
    out.append(str(error))

# A row of cones that look along the turned directions
for i, v in enumerate(axes):
    bpy.ops.mesh.primitive_cone_add(vertices=8, radius1=0.2, depth=0.6, location=(i, 0, 0), rotation=v.to_track_quat("Z", "Y").to_euler())

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "91.glb", export_format="GLB", export_extras=True)
