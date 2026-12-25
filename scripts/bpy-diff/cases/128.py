# bmesh.ops.connect_verts: faces split between their given vertices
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


def joined(name, bm, pick, **options):
    dress(bm)
    bm.verts.index_update()
    made = bmesh.ops.connect_verts(bm, verts=[v for v in bm.verts if pick(v)], **options)["edges"]
    for e in made:
        e.smooth = False
    put(name, bm)


bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=5, y_segments=4, size=1.2)
for v in bm.verts:
    v.co.z = 0.3 * math.sin(3 * v.co.x) * math.cos(2 * v.co.y)
joined("checked", bm, lambda v: (v.index % 6 + v.index // 6) % 2 == 0)

bm = bmesh.new()
bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=1, radius2=0.7, depth=1.5)
joined("caps", bm, lambda v: v.index % 4 < 2)

bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
new = {bmesh.utils.edge_split(e, e.verts[0], 0.5)[1] for e in bm.edges[:]}
joined("middles", bm, lambda v: v in new)

# A notched face: with the check, no split that would leave it
outline = [(-1, -1), (1, -1), (1, 1), (0.4, 1), (0.4, -0.2), (-0.4, -0.2), (-0.4, 1), (-1, 1)]
for check in (False, True):
    bm = bmesh.new()
    bm.faces.new([bm.verts.new((x, y, 0)) for x, y in outline])
    joined("notched %s" % check, bm, lambda v: v.index in (0, 3, 5, 6), check_degenerate=check)

bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=4, y_segments=4, size=1)
bm.faces.ensure_lookup_table()
joined("but some", bm, lambda v: v.index % 2 == 0, faces_exclude=[f for f in bm.faces if f.index % 5 == 0])

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-128.glb")
