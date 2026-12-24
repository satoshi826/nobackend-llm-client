# Single elements in loops: read, set and written through their vectors, seen after edits, gone when removed
import json
import os

import bmesh
import bpy
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
out = {}


def near(xs):
    return [round(x, 4) + 0.0 for x in xs]


def tried(name, f):
    try:
        out[name] = f()
    except Exception as e:
        out[name] = type(e).__name__


bpy.ops.mesh.primitive_grid_add(x_subdivisions=11, y_subdivisions=7)
o = bpy.context.object
me = o.data
uv = me.uv_layers.active
for v in me.vertices:
    v.co.z = 0.4 * v.co.x ** 2 - 0.3 * v.co.y * v.co.x
# Each normal is of the surface as moved so far
for v in me.vertices:
    v.co += v.normal * (0.05 + 0.01 * (v.index % 3))
out["moved"] = [near(me.vertices[i].co) for i in (0, 7, 40, -1)]
out["normals"] = [near(me.vertices[i].normal) for i in range(0, 60, 9)] + [near(p.normal) for p in me.polygons[3:6]]
for p in me.polygons:
    p.use_smooth = p.center.z > 0.1
    p.material_index = p.index % 2
    for li in p.loop_indices:
        c = me.vertices[me.loops[li].vertex_index].co
        uv.data[li].uv = (0.5 + c.x * 0.4, 0.5 + c.z * 0.3)
uv.data[5].uv.x += 0.125
out["uv"] = [near(uv.data[i].uv) for i in (0, 5, 77)]
out["faces"] = [[list(p.vertices), p.use_smooth, p.material_index, round(p.area, 4), near(p.center)] for p in list(me.polygons)[::17]]
out["edges"] = [list(e.vertices) for e in me.edges[:4]]


def same():
    a, b = me.vertices[1], me.vertices[1]
    return [a == b, a == me.loops[1], len({a, b, me.vertices[2]}), a != None]  # noqa: E711


def indices():
    p, e = me.polygons[0], me.edges[0]
    was = list(p.vertices), list(e.vertices)
    p.vertices[0], e.vertices[1] = 5, 6
    now = list(p.vertices), list(e.vertices)
    p.vertices, e.vertices = was
    return [was, now, list(p.vertices), list(e.vertices)]


def short():
    me.vertices[0].co = (1, 2)


def text():
    me.polygons[0].material_index = "a"


def whole():
    me.polygons[0].material_index = 1.0


tried("same", same)
tried("indices", indices)
for name, f in (("short", short), ("text", text), ("whole", whole), ("past", lambda: me.vertices[len(me.vertices)]), ("float index", lambda: me.vertices[1.0]), ("steps", lambda: me.vertices[::2]), ("name", lambda: me.vertices["a"])):
    tried(name, f)

bm = bmesh.new()
bm.from_mesh(me)
bm.verts.ensure_lookup_table()
layer = bm.loops.layers.uv.verify()
for f in bm.faces:
    for l in f.loops:
        l[layer].uv *= 0.5
        l[layer].uv.y += l.vert.co.x * 0.1
reach = {}
for v in bm.verts:
    reach[v] = sum((e.other_vert(v).co - v.co).length for e in v.link_edges) + len(v.link_faces)
out["reach"] = near(list(reach.values())[::11])
out["bm"] = [bm.verts[3] is bm.verts[3], bm.verts[3] in reach, bm.verts[-1].index, [len(f.verts) for f in bm.faces][:14:6]]
made = [bm.verts.new((3 + x, y, 0.1 * x * y)) for x in range(4) for y in range(4)]
for x in range(3):
    for y in range(3):
        bm.faces.new((made[x * 4 + y], made[x * 4 + 4 + y], made[x * 4 + 5 + y], made[x * 4 + 1 + y]))
other = bmesh.new()
tried("of another", lambda: bm.faces.new((made[0], made[5], other.verts.new((0, 0, 0)))))
tried("twice", lambda: bm.edges.new((made[0], made[1])))
gone, e = made[0], made[0].link_edges[0]
bm.verts.remove(gone)
out["gone"] = [gone.is_valid, e.is_valid, made[1].is_valid, gone == gone]
tried("gone co", lambda: gone.co)
tried("no vertex", lambda: made[1].link_edges[0].other_vert(None))
bm.normal_update()
bm.to_mesh(me)
bm.free()
out["freed"] = made[1].is_valid
w = Vector((1, 2, 3, 4))
w.xy = w.yx
w.zyx = (7, 8, 9)
w.zw = 5
out["swizzle"] = list(w)


def repeated():
    w.xx = (1, 2)


tried("repeated", repeated)
me.update()
for n in ("a", "b"):
    me.materials.append(bpy.data.materials.new(n))
S["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "113.glb", export_format="GLB", export_extras=True)
