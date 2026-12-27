# Subdivision Surface on open meshes at its defaults, as people use it for cloth, ground and curtains: the corners with
# boundary_smooth ALL, creased or not, of quads, triangles and n-gons, and every uv_smooth
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def mesh(name, points, faces, x, y):
    me = bpy.data.meshes.new(name)
    me.from_pydata(points, [], faces)
    obj = bpy.data.objects.new(name, me)
    scene.collection.objects.link(obj)
    obj.location = (x, y, 0)
    return obj


def subdivided(obj, **settings):
    m = obj.modifiers.new("Subdivision", "SUBSURF")
    for k, v in settings.items():
        setattr(m, k, v)


def grid(name, x, y, island=lambda i, j: 0, holes=()):
    """A wavy 4 x 4 cloth, unwrapped in islands, the seam along the lower half of its middle row slit"""
    points = [(i * 0.5 + 0.06 * math.sin(j * 2.1 + i), j * 0.5, 0.2 * math.sin(i * 1.7) * math.cos(j)) for j in range(5) for i in range(5)]
    cells = [(i, j) for j in range(4) for i in range(4) if (i, j) not in holes]
    obj = mesh(name, points, [(j * 5 + i, j * 5 + i + 1, (j + 1) * 5 + i + 1, (j + 1) * 5 + i) for i, j in cells], x, y)
    uv = obj.data.uv_layers.new(name="UVMap")
    for poly, (i, j) in zip(obj.data.polygons, cells):
        for loop in poly.loop_indices:
            v = obj.data.loops[loop].vertex_index
            co = obj.data.vertices[v].co
            at = [co.x * 0.2 + 0.03 * math.sin(3 * co.y) + island(i, j), co.y * 0.2 + 0.04 * math.sin(2.3 * co.x)]
            if name.startswith("slit") and j == 2 and v // 5 == 2 and v % 5 < 2:
                at[1] += 0.05
            uv.data[loop].uv = at
    return obj


# The defaults: a plane, and one with two levels of a higher quality
for i, settings in enumerate(({}, {"levels": 2}, {"levels": 3, "quality": 2}, {"levels": 2, "use_limit_surface": False})):
    subdivided(mesh(f"plane{i}", [(-1, -1, 0), (1.3, -0.8, 0.4), (1, 1.2, -0.3), (-1.2, 1, 0.6)], [(0, 1, 2, 3)], i * 3, 0), **settings)

# A triangle and a pentagon
subdivided(mesh("tri", [(-1, -1, 0), (1.5, -0.5, 0.3), (0, 1.4, -0.4)], [(0, 1, 2)], 0, 3), levels=2)
subdivided(mesh("pent", [(1, 0, 0), (0.3, 1.1, 0.4), (-1, 0.6, -0.2), (-0.8, -0.7, 0.3), (0.4, -1, -0.3)], [(0, 1, 2, 3, 4)], 3, 3), levels=2)

# Creased corners: by the vertex, by both edges, both, and one edge (which does nothing)
for i, (vertex, edges) in enumerate(((0.4, ()), (0.0, (0.4, 0.6)), (0.3, (0.2, 0.2)), (0.0, (0.8,)), (1.0, ()))):
    obj = mesh(f"crease{i}", [(-1, -1, 0), (1, -1, 0.3), (1, 1, 0), (-1, 1, 0.5)], [(0, 1, 2, 3)], i * 3, 6)
    if vertex:
        obj.data.attributes.new("crease_vert", "FLOAT", "POINT").data[0].value = vertex
    if edges:
        sharp = obj.data.attributes.new("crease_edge", "FLOAT", "EDGE").data
        at_corner = [e.index for e in obj.data.edges if 0 in e.vertices]
        for index, value in zip(at_corner, edges):
            sharp[index].value = value
    subdivided(obj, levels=2)

# Every uv_smooth: one island, three meeting, a concave one, a slit, a mesh with a corner cut out
MODES = ("NONE", "PRESERVE_CORNERS", "PRESERVE_CORNERS_AND_JUNCTIONS", "PRESERVE_CORNERS_JUNCTIONS_AND_CONCAVE", "PRESERVE_BOUNDARIES", "SMOOTH_ALL")
LAYOUTS = (
    ("one", {}),
    ("three", {"island": lambda i, j: 0 if j < 2 else (1 if i < 2 else 2)}),
    ("concave", {"island": lambda i, j: 2 * int(i >= 1 and j >= 1 and not (i == 3 and j == 3))}),
    ("slit", {}),
    ("cut", {"holes": ((2, 2), (3, 2), (2, 3), (3, 3))}),
)
for i, (name, layout) in enumerate(LAYOUTS):
    for j, mode in enumerate(MODES):
        subdivided(grid(f"{name}{j}", i * 3, 9 + j * 3, **layout), levels=2, uv_smooth=mode)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-186.glb", export_apply=True)
