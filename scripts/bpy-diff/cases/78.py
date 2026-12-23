# bmesh.ops.bisect_plane through faces that are not convex: a comb and a star cut in several places at once, through
# corners and along sides, with UVs, both halves kept or one taken away and its holes filled
import math
import os

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = {}


def prism(outline, height):
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    low = [bm.verts.new((x, y, 0)) for x, y in outline]
    high = [bm.verts.new((x, y, height)) for x, y in outline]
    n = len(outline)
    bm.faces.new(high)
    bm.faces.new(low[::-1])
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((low[i], low[j], high[j], high[i]))
    for f in bm.faces:
        for l in f.loops:
            l[uv].uv = (l.vert.co.x * 0.1 + l.vert.co.z * 0.3, l.vert.co.y * 0.1)
    bm.normal_update()
    return bm


def cut(name, bm, co, no, **kw):
    r = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co, plane_no=no, **kw)
    edges = [g for g in r["geom_cut"] if isinstance(g, bmesh.types.BMEdge)]
    out[name] = [len(edges), len(r["geom_cut"]), len(bm.verts), len(bm.edges), len(bm.faces), sorted(len(f.verts) for f in bm.faces)]
    if kw:
        out[name].append(sorted(len(f.verts) for f in bmesh.ops.holes_fill(bm, edges=edges)["faces"]))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    o.location.x = 8 * len(bpy.data.objects)
    bpy.context.collection.objects.link(o)


comb = [(0, 0), (7, 0), (7, 3), (6, 3), (6, 1), (4, 1), (4, 2.5), (3, 2.5), (3, 1), (1, 1), (1, 3), (0, 3)]
star = [(math.cos(k * math.pi / 5) * (3 if k % 2 == 0 else 1.2), math.sin(k * math.pi / 5) * (3 if k % 2 == 0 else 1.2)) for k in range(10)]
cut("Teeth", prism(comb, 1), (0, 2, 0), (0, 1, 0))
cut("Teeth off", prism(comb, 1), (0, 2, 0), (0.1, 1, 0.2), clear_outer=True)
cut("Teeth left", prism(comb, 1), (0, 2, 0), (0.1, 1, 0), clear_inner=True)
cut("Along", prism(comb, 1), (0, 1, 0), (0, 1, 0), dist=1e-5, clear_outer=True)
cut("Top", prism(comb, 1), (0, 2.5, 0), (0, 1, 0), dist=1e-5)
cut("Star", prism(star, 0.5), (0, 0, 0), (0, 1, 0), dist=1e-5)
cut("Star slanted", prism(star, 0.5), (0.2, 1, 0), (0.3, 1, 0.4), clear_outer=True)
cut("Star side", prism(star, 0.5), (1.3, 0, 0), (1, 0, 0), clear_inner=True)

bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "78.glb", export_format="GLB", export_extras=True)
