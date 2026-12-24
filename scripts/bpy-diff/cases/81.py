# Bevels at corners whose edges run almost or wholly straight on (a finely rounded outline), and straight in (profile 0)
# at corners unlike a box's
import math
import os
import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def put(name, bm, x):
    out.append([name, len(bm.verts), len(bm.edges), len(bm.faces), round(bm.calc_volume(), 4)])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    ob.location.x = x
    bpy.context.collection.objects.link(ob)


def slab(corner, outline, thickness=0.8):
    bm = bmesh.new()
    pts = [(cx + corner * math.cos(math.radians(s + 90 * i / outline)), cy + corner * math.sin(math.radians(s + 90 * i / outline)))
           for cx, cy, s in ((1, 2, 0), (-1, 2, 90), (-1, -2, 180), (1, -2, 270)) for i in range(outline + 1)]
    face = bm.faces.new([bm.verts.new((x, y, 0)) for x, y in pts])
    made = bmesh.ops.extrude_face_region(bm, geom=[face])["geom"]
    bmesh.ops.translate(bm, verts=[v for v in made if isinstance(v, bmesh.types.BMVert)], vec=(0, 0, thickness))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


for i, (outline, segments) in enumerate(((8, 3), (4, 2), (12, 4))):
    bm = slab(1, outline)
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.1, segments=segments, profile=0.5 * (i % 3 > 0), affect="EDGES")
    put("Slab %d %d" % (outline, segments), bm, i * 5)

# A box with a vertex in the middle of its edges: two of the three edges there run straight on
for i, (segments, profile) in enumerate(((2, 0), (3, 0), (4, 0), (2, 0.5), (3, 0.5), (4, 0.5))):
    bm = bmesh.new()
    bottom = [bm.verts.new(p) for p in ((-1, -1, 0), (0, -1, 0), (1, -1, 0), (1, 1, 0), (0, 1, 0), (-1, 1, 0))]
    face = bm.faces.new(bottom[::-1])
    made = bmesh.ops.extrude_face_region(bm, geom=[face])["geom"]
    bmesh.ops.translate(bm, verts=[v for v in made if isinstance(v, bmesh.types.BMVert)], vec=(0, 0, 1))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.2, segments=segments, profile=profile, affect="EDGES")
    put("Straight %d %g" % (segments, profile), bm, 20 + i * 3)

for i, segments in enumerate((2, 3, 4, 6, 8)):
    bm = bmesh.new()
    top = bm.verts.new((0.2, 0.1, 2))
    base = [bm.verts.new(p) for p in ((-1.5, -1, 0), (1.5, -1.2, 0), (0.4, 1.7, 0))]
    for k in range(3):
        bm.faces.new((base[k], base[(k + 1) % 3], top))
    bm.faces.new(base[::-1])
    bm.normal_update()
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.12, segments=segments, profile=0, affect="EDGES")
    put("Pointed %d" % segments, bm, 40 + i * 4)

bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "81.glb", export_format="GLB", export_extras=True)
