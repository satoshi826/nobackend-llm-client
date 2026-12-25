# bmesh.ops.symmetrize: models cut at a plane and mirrored, whole and in part
import math

import bmesh
import bpy
from mathutils import Euler, Vector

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


def everything(bm):
    return bm.verts[:] + bm.edges[:] + bm.faces[:]


def turned(bm, *angles):
    bmesh.ops.rotate(bm, verts=bm.verts[:], cent=(0, 0, 0), matrix=Euler(angles).to_matrix())


for d in ("X", "-X", "Y", "-Y", "Z", "-Z"):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=7, radius=1)
    turned(bm, 0.4, 0.3, 0.2)
    dress(bm)
    bmesh.ops.symmetrize(bm, input=everything(bm), direction=d, dist=1e-4)
    put("sphere " + d, bm)

# Edges on the plane, with a distance and without one
for dist in (1e-4, 0):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=8, radius1=1, radius2=0.6, depth=2)
    dress(bm)
    bmesh.ops.symmetrize(bm, input=everything(bm), direction="X", dist=dist)
    put("cone %g" % dist, bm)

# Bent, with vertices that only nearly lie on the plane
bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=8, y_segments=5, size=1.4)
for v in bm.verts:
    v.co += Vector((0.03 * math.sin(5 * v.co.y), 0, 0.4 * math.sin(2 * v.co.x + v.co.y)))
dress(bm)
bmesh.ops.symmetrize(bm, input=everything(bm), direction="-X", dist=0.05)
put("sheet", bm)

# A face the plane runs through three times
bm = bmesh.new()
outline = [(-1, -1), (1, -1), (1, -0.6), (-0.4, -0.6), (-0.4, -0.2), (0.7, -0.2), (0.7, 0.2), (-0.4, 0.2), (-0.4, 0.6), (1.2, 0.6), (1.2, 1), (-1, 1)]
face = bm.faces.new([bm.verts.new((x, y, 0)) for x, y in outline])
low = bmesh.ops.extrude_face_region(bm, geom=[face])["geom"]
bmesh.ops.translate(bm, vec=(0, 0, 0.5), verts=[v for v in low if isinstance(v, bmesh.types.BMVert)])
bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
dress(bm)
bmesh.ops.symmetrize(bm, input=everything(bm), direction="X", dist=1e-4)
put("comb", bm)

# Only the faces of the upper half, with their edges and vertices; and only faces, which are mirrored as they are
for whole in (True, False):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1)
    turned(bm, 0.1, 0.5, 0.3)
    dress(bm)
    some = [f for f in bm.faces if f.calc_center_median().z > 0.1]
    if whole:
        some += list({v for f in some for v in f.verts}) + list({e for f in some for e in f.edges})
    bmesh.ops.symmetrize(bm, input=some, direction="X", dist=1e-4)
    put("part %s" % whole, bm)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-129.glb")
