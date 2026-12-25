# bmesh.ops.dissolve_verts and dissolve_edges where vertices are left on two edges: which go, and the marks of the edge left
import math

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
count = 0
out = []


def put(name, bm):
    global count
    bm.verts.index_update()
    out.append((name, len(bm.verts), len(bm.edges), len(bm.faces), sum(e.seam for e in bm.edges), sum(not e.smooth for e in bm.edges)))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    o.location = (3 * (count % 6), 3 * (count // 6), 0)
    bpy.context.collection.objects.link(o)
    count += 1


# A corner between edges whose ends have an edge of their own, alone and with a face beside it
for beside in (None, (2, 5, 0), (2, 1, 0, 5), (2, 1, 0)):
    bm = bmesh.new()
    v = [bm.verts.new(p) for p in ((0, 0, 0), (1, 0, 0), (2, 0.2, 0), (2, 1, 0), (0, 1, 0), (1, -1, 0))]
    bm.edges.new((v[0], v[2]))
    bm.faces.new(v[:5])
    if beside:
        bm.faces.new([v[i] for i in beside])
    bm.edges.get((v[0], v[1])).seam = True
    bm.edges.get((v[1], v[2])).smooth = False
    bmesh.ops.dissolve_verts(bm, verts=[v[1]])
    put(f"Corner {beside}", bm)

# A hub, some of its spokes dissolved
for spokes, gone in ((3, (0,)), (4, (0, 1)), (4, (0, 2)), (5, (0, 1, 2)), (5, (0, 1, 3))):
    bm = bmesh.new()
    hub = bm.verts.new((0, 0, 0.3))
    rim = [bm.verts.new((r * math.cos(math.pi * i / spokes), r * math.sin(math.pi * i / spokes), 0)) for i in range(2 * spokes) for r in (1 if i % 2 else 1.3,)]
    for i in range(spokes):
        bm.faces.new([hub, rim[2 * i], rim[2 * i + 1], rim[(2 * i + 2) % len(rim)]])
    for i, e in enumerate(hub.link_edges):
        e.seam = i % 2 == 0
    bmesh.ops.dissolve_edges(bm, edges=[bm.edges.get((hub, rim[2 * i])) for i in gone], use_verts=True)
    put(f"Hub {spokes} {gone}", bm)

bpy.context.scene["out"] = [repr(x) for x in out]
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-133.glb", export_extras=True)
