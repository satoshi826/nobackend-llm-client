# bmesh.ops.dissolve_limit: nearly flat faces joined and nearly straight corners taken out
import math

import bmesh
import bpy

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
mats = []
for i, c in enumerate([(0.8, 0.2, 0.1), (0.1, 0.5, 0.8), (0.2, 0.7, 0.2)]):
    m = bpy.data.materials.new("M%d" % i)
    m.diffuse_color = (*c, 1)
    mats.append(m)
count = 0


def put(name, bm):
    """The bmesh as an object of its own, in a row"""
    global count
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    o = bpy.data.objects.new(name, me)
    o.location = (4 * (count % 5), 4 * (count // 5), 0)
    bpy.context.scene.collection.objects.link(o)
    count += 1


def dress(bm):
    """UVs, materials and smooth faces, by place"""
    uv = bm.loops.layers.uv.verify()
    for f in bm.faces:
        at = f.calc_center_median()
        kind = math.floor(3.1 * at.x + 2.3 * at.y + 1.7 * at.z + 0.37)
        f.material_index = kind % 3
        f.smooth = kind % 2 == 0
        for c in f.loops:
            c[uv].uv = (c.vert.co.x * 0.3 + c.vert.co.z * 0.1, c.vert.co.y * 0.3 + kind * 0.01)


def dissolved(name, bm, degrees, looks=True, **options):
    if looks:
        dress(bm)
    bm.normal_update()
    options = {"verts": bm.verts, "edges": bm.edges, **options}
    made = bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(degrees), **options)["region"]
    for f in made:
        f.smooth = not f.smooth
    put(name, bm)


def grid(x, y, height=0.0):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=x, y_segments=y, size=1.5)
    for v in bm.verts:
        v.co.z = height * math.sin(2.3 * v.co.x + 0.4) * math.cos(1.7 * v.co.y)
    return bm


# A box cut by triangles: back to six faces
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
bmesh.ops.subdivide_edges(bm, edges=bm.edges, cuts=3, use_grid_fill=True)
bmesh.ops.triangulate(bm, faces=bm.faces)
dissolved("box", bm, 1)

# Flat, with a hole and a notch, and corners on its straight sides
bm = grid(7, 6)
gone = [f for f in bm.faces if abs(f.calc_center_median().x) < 0.3 and abs(f.calc_center_median().y) < 0.4 or f.calc_center_median().x > 1.1 and f.calc_center_median().y > 0.8]
bmesh.ops.delete(bm, geom=gone, context="FACES")
dissolved("hole", bm, 5)

# What ends at materials, seams, sharp edges, UVs, and faces wound the other way
for name, delimit in (("materials", {"NORMAL", "MATERIAL"}), ("seams", {"SEAM", "SHARP", "UV"}), ("windings", None)):
    bm = grid(6, 6)
    dress(bm)
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    for e in bm.edges:
        at = (e.verts[0].co + e.verts[1].co) / 2
        e.seam = abs(at.x) < 0.1
        e.smooth = abs(at.y - 0.5) > 0.1
    if delimit is None:
        bmesh.ops.reverse_faces(bm, faces=[bm.faces[i] for i in (7, 8, 14)])
    dissolved(name, bm, 5, False, **({"delimit": delimit} if delimit else {}))

# Bent surfaces, where the order of the joins shows
dissolved("hills", grid(12, 11, 0.35), 8)
dissolved("steep hills", grid(12, 11, 0.6), 15)
bm = bmesh.new()
bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1)
for i, v in enumerate(bm.verts):
    v.co *= 1 + 0.04 * math.sin(3.7 * i)
# As a modeled mesh comes: its edges at a vertex in the order of the edges
me = bpy.data.meshes.new("made")
bm.to_mesh(me)
bm.clear()
bm.from_mesh(me)
dissolved("lumpy ball", bm, 18)

# Every corner between two edges goes, and only some of the edges and vertices are given
dissolved("open", grid(5, 5, 0.3), 12, use_dissolve_boundaries=True)
bm = grid(8, 8, 0.05)
dissolved("some", bm, 5, verts=[v for v in bm.verts if v.co.x < 0.2], edges=[e for e in bm.edges if e.verts[0].co.y < 0.4])

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-132.glb")
