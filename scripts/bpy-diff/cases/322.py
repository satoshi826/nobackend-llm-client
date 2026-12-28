# Booleans of meshes that are not closed and of cutters whose parts run through each other, and Shrinkwrap's own subdivision
import bpy
from math import cos, pi, sin

bpy.ops.wm.read_factory_settings(use_empty=True)


def put(name, points, faces, at=(0, 0, 0)):
    me = bpy.data.meshes.new(name)
    me.from_pydata(points, [], faces)
    o = bpy.data.objects.new(name, me)
    o.location = at
    bpy.context.collection.objects.link(o)
    return o


SIDES = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]


def boxes(name, *all, drop=(), at=(0, 0, 0)):
    points, faces = [], []
    for x, y, z, a, b, c in all:
        n = len(points)
        points += [(x + a * i, y + b * j, z + c * k) for i in (-1, 1) for j in (-1, 1) for k in (-1, 1)]
        faces += [tuple(n + v for v in f) for i, f in enumerate(SIDES) if i not in drop]
    return put(name, points, faces, at)


def dome(name, n, m, at):
    points = [(0, 0, 1)] + [(sin(pi / 2 * j / m) * cos(2 * pi * i / n), sin(pi / 2 * j / m) * sin(2 * pi * i / n), cos(pi / 2 * j / m)) for j in range(1, m + 1) for i in range(n)]
    ring = lambda j, i: 1 + j * n + i % n
    return put(name, points, [(0, ring(0, i), ring(0, i + 1)) for i in range(n)] + [(ring(j, i), ring(j + 1, i), ring(j + 1, i + 1), ring(j, i + 1)) for j in range(m - 1) for i in range(n)], at)


def cut(o, by, how="DIFFERENCE", **more):
    m = o.modifiers.new("", "BOOLEAN")
    m.object, m.operation, m.solver = by, how, "EXACT"
    for k, v in more.items():
        setattr(m, k, v)
    by.hide_render = by.hide_viewport = True


for i, how in enumerate(("DIFFERENCE", "INTERSECT", "UNION")):
    y = i * 4
    sheet = put(f"Sheet {how}", [(-1, -1, 0), (1, -1, 0), (1, 1, 0), (-1, 1, 0)], [(0, 1, 2, 3)], (0, y, 0))
    cut(sheet, boxes(f"Window {how}", (0.3, 0.2, 0.1, 0.4, 0.3, 0.5), at=(0, y, 0)), how)
    room = boxes(f"Room {how}", (0, 0, 0, 1.2, 1, 0.7), drop=(5,), at=(4, y, 0))
    cut(room, boxes(f"Door {how}", (1.2, 0.2, -0.1, 0.3, 0.3, 0.4), at=(4, y, 0)), how, use_hole_tolerant=False)
    bowl = dome(f"Dome {how}", 9, 4, (8, y, 0))
    cut(bowl, boxes(f"Hatch {how}", (0.1, 0.1, 1, 0.3, 0.35, 0.4), at=(8, y, 0)), how)
cut(boxes("Wall", (0, 0, 0, 1, 0.2, 1), at=(0, 12, 0)), boxes("Cross", (0, 0.02, 0, 0.6, 0.4, 0.1), (0.05, 0, 0.1, 0.1, 0.5, 0.7), at=(0, 12, 0)), use_self=True)
cut(boxes("Pillars", (0, 0, 0, 0.4, 0.5, 1), (0.3, 0.2, 0.1, 0.5, 0.4, 0.3), at=(4, 12, 0)), boxes("Drill", (0.1, 0.05, 0.9, 0.2, 0.15, 0.4), at=(4, 12, 0)), use_self=True)

around = dome("Around", 16, 6, (8, 12, -0.5))
around.scale = (2, 1.7, 2)
within = boxes("Within", (0, 0, 0, 0.5, 0.4, 0.3), at=(8, 12, 0.5))
wrap = within.modifiers.new("", "SHRINKWRAP")
wrap.target, wrap.wrap_method, wrap.subsurf_levels = around, "PROJECT", 2
within.modifiers.new("", "TRIANGULATE").quad_method = "FIXED"
around.hide_render = around.hide_viewport = True
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-322.glb", export_apply=True)
