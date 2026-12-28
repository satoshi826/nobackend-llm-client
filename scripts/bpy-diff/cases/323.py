# The Remesh modifier's modes other than Voxel
import bpy
from math import cos, pi, sin

bpy.ops.wm.read_factory_settings(use_empty=True)
SIDES = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]


def put(name, x, points, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata(points, [], faces)
    o = bpy.data.objects.new(name, me)
    o.location.x = x
    bpy.context.collection.objects.link(o)
    return o


def boxes(name, x, *all, drop=()):
    points, faces = [], []
    for bx, by, bz, a, b, c in all:
        n = len(points)
        points += [(bx + a * i, by + b * j, bz + c * k) for i in (-1, 1) for j in (-1, 1) for k in (-1, 1)]
        faces += [tuple(n + v for v in f) for i, f in enumerate(SIDES) if i not in drop]
    return put(name, x, points, faces)


def gem(name, x):
    n, rows = 9, 5
    points = [(0, 0, 0.7)] + [(0.7 * sin(pi * r / (rows + 1)) * cos(2 * pi * (i + 0.17 + 0.3 * r) / n), 0.6 * sin(pi * r / (rows + 1)) * sin(2 * pi * (i + 0.17 + 0.3 * r) / n), 0.7 * cos(pi * r / (rows + 1))) for r in range(1, rows + 1) for i in range(n)] + [(0, 0, -0.7)]
    at = lambda r, i: 1 + r * n + i % n
    faces = [(0, at(0, i), at(0, i + 1)) for i in range(n)] + [(at(rows - 1, i + 1), at(rows - 1, i), len(points) - 1) for i in range(n)]
    faces += [(at(r, i), at(r + 1, i), at(r + 1, i + 1), at(r, i + 1)) for r in range(rows - 1) for i in range(n)]
    return put(name, x, points, faces)


def remesh(o, mode, depth, **more):
    m = o.modifiers.new("", "REMESH")
    m.mode, m.octree_depth = mode, depth
    for k, v in more.items():
        setattr(m, k, v)
    # Where the four corners of a quad are not flat, its cut is not the matter here. With sharp edges three may be in a row
    if mode != "SHARP":
        o.modifiers.new("", "TRIANGULATE").quad_method = "FIXED"


for i, mode in enumerate(("BLOCKS", "SMOOTH", "SHARP")):
    remesh(gem(f"Gem {mode}", i * 2), mode, 3, scale=0.95, use_smooth_shade=mode == "SMOOTH")
crumbs = ((0, 0, 0, 0.6, 0.6, 0.6), (1, 0.3, 0.2, 0.23, 0.2, 0.25), (-0.9, 0, 0, 0.12, 0.12, 0.12))
remesh(boxes("All parts", 6.5, *crumbs), "BLOCKS", 5, use_remove_disconnected=False)
remesh(boxes("Large parts", 9.5, *crumbs), "BLOCKS", 5, threshold=0.1)
remesh(boxes("Crossing", 12.5, (0, 0, 0, 0.6, 0.6, 0.6), (0.4, 0.37, 0.3, 0.6, 0.5, 0.55)), "SMOOTH", 4)
remesh(boxes("Without a top", 15, (0, 0, 0, 0.6, 0.47, 0.4), drop=(5,)), "BLOCKS", 3)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-323.glb", export_apply=True)
