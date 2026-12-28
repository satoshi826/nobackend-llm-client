# bmesh.ops.connect_vert_pair and its operators of edit mode; a crossing outline and a tiny fan made of even triangles
import math

import bmesh
import bpy

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)


def link(name, bm, x):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    o.location.x = x
    bpy.context.collection.objects.link(o)
    return o


# Two vertices joined across a hilly grid, beside a face that is left out, and across a ball
def hills(n):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=n, y_segments=n, size=1)
    for v in bm.verts:
        v.co.z = 0.3 * math.sin(v.co.x * 2) * math.cos(v.co.y * 3)
    bm.normal_update()
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    return bm


bm = hills(5)
r = bmesh.ops.connect_vert_pair(bm, verts=[bm.verts[0], bm.verts[28]])
print(len(r['edges']), len(bm.verts), len(bm.faces))
link('Hills', bm, 0)

bm = hills(5)
r = bmesh.ops.connect_vert_pair(bm, verts=[bm.verts[1], bm.verts[33]], faces_exclude=[bm.faces[24]], verts_exclude=[bm.verts[7]])
print(len(r['edges']), len(bm.verts), len(bm.faces))
link('Excluded', bm, 3)

bm = bmesh.new()
bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1)
bm.normal_update()
bm.verts.ensure_lookup_table()
r = bmesh.ops.connect_vert_pair(bm, verts=[bm.verts[3], bm.verts[20]])
print(len(r['edges']), len(bm.verts), len(bm.faces))
link('Ball', bm, 6)

# In edit mode, by what is selected
for i, op in enumerate((bpy.ops.mesh.vert_connect, bpy.ops.mesh.vert_connect_path)):
    o = link('Edit' + str(i), hills(4), 9 + 3 * i)
    bpy.context.view_layer.objects.active = o
    for v in o.data.vertices:
        v.select = v.index in (0, 19)
    for x in [*o.data.edges, *o.data.polygons]:
        x.select = False
    bpy.ops.object.mode_set(mode='EDIT')
    print(op())
    bpy.ops.object.mode_set(mode='OBJECT')
    print(len(o.data.vertices), len(o.data.polygons), [v.index for v in o.data.vertices if v.select])

# A face whose outline crosses itself, and a small fan made even
bm = bmesh.new()
bm.faces.new([bm.verts.new((math.sin(math.tau * (i + 0.3) / 10), math.sin(2 * math.tau * (i + 0.3) / 10) * 0.8, 0)) for i in range(10)])
bm.normal_update()
bmesh.ops.triangulate(bm, faces=bm.faces[:], ngon_method='BEAUTY')
link('Eight', bm, 15)

bm = bmesh.new()
vs = [bm.verts.new((math.cos(i * 0.6 + 0.05 * (i % 3)) * 1e-3, math.sin(i * 0.6 + 0.05 * (i % 3)) * 0.8e-3, 0)) for i in range(10)]
for i in range(1, 9):
    bm.faces.new((vs[0], vs[i], vs[i + 1]))
bm.normal_update()
bmesh.ops.beautify_fill(bm, faces=bm.faces[:], edges=bm.edges[:], method='AREA')
link('Fan', bm, 18).scale = (1000, 1000, 1000)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-329.glb")
