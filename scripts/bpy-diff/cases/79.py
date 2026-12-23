# A bmesh face's normal is the one last computed: none on a new face, that of before where a script moved the vertices.
# What asks for it (recalc_face_normals, triangulate, reverse_faces) and what computes it, the faces made of single
# edges, and mesh.edge_face_add over loops, two edges and loose vertices
import math
import os

import bmesh
import bpy
from mathutils import Matrix, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = {}


def normals(bm):
    return sorted([round(x, 2) + 0 for x in f.normal] for f in bm.faces)


def polygon(points):
    bm = bmesh.new()
    bm.faces.new([bm.verts.new(p) for p in points])
    bm.verts.index_update()
    return bm


def keep(name, bm, x):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    o.location = (x, 0, 0)
    bpy.context.collection.objects.link(o)


square = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)]
arrow = [(0, 0, 0), (4, 0, 0), (4, 3, 0), (2, 1, 0), (0, 3, 0)]
comb = [(0, 0, 0), (6, 0, 0), (6, 2, 0), (4, 1, 0), (3, 2.5, 0), (2, 1, 0), (0, 2, 0)]

bm = polygon(square)
out["new"] = normals(bm)
bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
out["reversed"] = normals(bm)
for v in bm.verts:
    v.co = Vector((v.co.z, v.co.x, v.co.y))
out["moved"] = normals(bm)
bmesh.ops.translate(bm, vec=(0, 0, 1), verts=bm.verts[:1])
out["translated"] = normals(bm)

# A tetrahedron and a cube turned inside out, whose normals are still those of before
for name, make in (("tetrahedron", lambda bm: bmesh.ops.create_cone(bm, segments=3, radius1=1, radius2=0, depth=1, cap_ends=True)), ("cube", lambda bm: bmesh.ops.create_cube(bm, size=1))):
    for update in (True, False):
        bm = bmesh.new()
        make(bm)
        for v in bm.verts:
            v.co.x = -v.co.x
        if update:
            bm.normal_update()
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        out[name + str(update)] = [normals(bm), round(bm.calc_volume(signed=True), 3)]

for i, points in enumerate((arrow, comb)):
    for j, (quad, ngon) in enumerate((("BEAUTY", "BEAUTY"), ("FIXED", "EAR_CLIP"))):
        for k, update in enumerate((True, False)):
            for m, order in enumerate((points, points[::-1])):
                bm = polygon(order)
                if update:
                    bm.normal_update()
                bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method=quad, ngon_method=ngon)
                name = f"{i}{j}{k}{m}"
                out[name] = sorted(sorted(v.index for v in f.verts) for f in bm.faces)
                keep(name, bm, 7 * (8 * i + 4 * j + 2 * k + m))

# A wall raised from each side of a face, and turned around an axis
for i in range(4):
    bm = polygon(square)
    side = bm.edges[:][i]
    if i % 2:
        bmesh.ops.spin(bm, geom=[side], cent=(-1, -1, 0), axis=(0, 1, 0), angle=1, steps=2)
    else:
        r = bmesh.ops.extrude_face_region(bm, geom=[side])
        bmesh.ops.translate(bm, vec=(0, 0, 1), verts=[g for g in r["geom"] if isinstance(g, bmesh.types.BMVert)])
    out[f"side{i}"] = normals(bm)
    keep(f"Side{i}", bm, -3 - 3 * i)

# A loop that already has its face gets no other
bm = polygon(square)
out["loops"] = [len(bmesh.ops.edgeloop_fill(bm, edges=bm.edges[:])["faces"]), len(bm.faces)]
bm.free()


def fill(name, points, edges, faces, chosen, y):
    me = bpy.data.meshes.new(name)
    me.from_pydata(points, edges, faces)
    o = bpy.data.objects.new(name, me)
    o.location = (0, y, 0)
    bpy.context.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    for v in me.vertices:
        v.select = v.index in chosen
    for e in me.edges:
        e.select = all(i in chosen for i in e.vertices)
    for f in me.polygons:
        f.select = all(i in chosen for i in f.vertices)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.edge_face_add()
    bpy.ops.object.mode_set(mode="OBJECT")
    out[name] = [len(me.polygons), len(me.edges), [round(x, 2) + 0 for x in me.polygons[-1].normal]]


ring = [(math.cos(i), math.sin(i), 0.5) for i in range(6)]
fill("Ring", ring, [(i, (i + 1) % 6) for i in range(6)], [], range(6), 5)
fill("Points", ring, [], [], range(6), 8)
two = square + [(x + 3, y, z) for x, y, z in square]
fill("Bridge", two, [], [(0, 1, 2, 3), (4, 5, 6, 7)], (1, 2, 4, 7), 11)
fill("Under", two, [], [(3, 2, 1, 0), (7, 6, 5, 4)], (1, 2, 4, 7), 14)
fill("Corner", two, [], [(0, 1, 2, 3), (4, 5, 6, 7)], (1, 2, 4), 17)
fill("Again", square[:3], [], [(0, 1, 2)], (0, 1, 2), 20)

bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "79.glb", export_format="GLB", export_extras=True)
