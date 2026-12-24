import json
import math
import os

import bpy
import bmesh
from bmesh.utils import edge_split, face_split

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def r(v):
    return [round(x, 3) + 0.0 for x in v]


def finish(name, bm, x):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    o = bpy.data.objects.new(name, me)
    o.location.x = x
    bpy.context.collection.objects.link(o)
    out.append([name, [list(e.vertices) for e in me.edges], [list(p.vertices) for p in me.polygons], [r(d.uv) for d in me.uv_layers[0].data]])
    bm.free()


# A gable: each end wall gets a corner in the middle of its top, which goes up
bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=1, calc_uvs=True)
bmesh.ops.create_cube(bm, size=2, calc_uvs=True)
bm.edges.ensure_lookup_table()
bm.normal_update()
ridge = []
for e in [e for e in bm.edges if all(v.co.z > 0.9 for v in e.verts) and abs(e.verts[0].co.x - e.verts[1].co.x) < 0.01]:
    made, v = edge_split(e, e.verts[0], 0.5)
    out.append([r(v.co), r(v.normal), made.smooth, [x.is_valid for x in (made, v)]])
    ridge.append(v)
top = next(f for f in bm.faces if f.normal.z > 0.9 and all(v in f.verts for v in ridge))
new, corner = face_split(top, ridge[0], ridge[1])
out.append([corner.face == new, r(corner.vert.co), len(top.verts), len(new.verts), r(new.normal)])
for v in ridge:
    v.co.z += 0.7
finish("Gable", bm, 0)
# A cut by way of points
bm = bmesh.new()
bmesh.ops.create_circle(bm, cap_ends=True, segments=6, radius=1, calc_uvs=True)
bm.faces.ensure_lookup_table()
bm.normal_update()
f = bm.faces[0]
f.material_index, f.smooth = 1, True
g, corner = face_split(f, f.verts[1], f.verts[4], coords=((0.2, 0.3, 0), (-0.1, -0.2, 0.1)))
out.append([g.material_index, g.smooth, r(corner.vert.co)])
for t in (0.25, 1.0):
    e = corner.edge
    edge_split(e, e.verts[0], t)
finish("Hexagon", bm, 3)
bm = bmesh.new()
vs = [bm.verts.new(p) for p in ((0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0))]
f = bm.faces.new(vs)
w = bm.verts.new((3, 0, 0))
for what in (lambda: face_split(f, vs[0], vs[1]), lambda: face_split(f, vs[0], vs[0]), lambda: face_split(f, vs[0], w), lambda: edge_split(f.edges[0], vs[3], 0.5)):
    try:
        what()
    except Exception as e:
        out.append([type(e).__name__, str(e)])
bm.free()

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "104.glb", export_format="GLB", export_extras=True)
