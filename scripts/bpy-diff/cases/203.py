# Bevel of meshes with an open border: sheets, boxes without a lid and tubes, by the modifier and in edit mode
import bpy, bmesh, math

bpy.ops.wm.read_factory_settings(use_empty=True)
mats = [bpy.data.materials.new(n) for n in ("one", "two", "edge")]


def put(name, verts, faces, x, y):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location = (x, y, 0)
    for m in mats:
        me.materials.append(m)
    uv = me.uv_layers.new(name="UVMap").data
    for p in me.polygons:
        p.material_index = p.index % 2
        for l in p.loop_indices:
            co = me.vertices[me.loops[l].vertex_index].co
            n = max(range(3), key=lambda k: abs(p.normal[k]))
            uv[l].uv = (co.x * .3 + co.y * .1, co.z * .3) if name.startswith("tube") else [c * .3 + .1 * n for k, c in enumerate(co) if k != n]
    return o


def sheet(n, height):
    vs = [(i, j, height * math.sin(i * 2.1 + j * 1.3)) for j in range(n + 1) for i in range(n + 1)]
    return vs, [(a, a + 1, a + n + 2, a + n + 1) for j in range(n) for a in range(j * (n + 1), j * (n + 1) + n)]


def tray():
    vs = [(x, y, z) for z in (0, 1) for x, y in ((0, 0), (2, 0), (2, 1.5), (0, 1.5))]
    return vs, [(0, 3, 2, 1), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]


def tube(n):
    vs = [(math.cos(math.tau * i / n), math.sin(math.tau * i / n), z) for z in (0, 1, 1.6) for i in range(n)]
    return vs, [(k * n + i, k * n + (i + 1) % n, k * n + n + (i + 1) % n, k * n + n + i) for k in (0, 1) for i in range(n)]


def bevel(o, **kw):
    m = o.modifiers.new("Bevel", "BEVEL")
    for k, v in kw.items():
        setattr(m, k, v)


for i, kw in enumerate((dict(segments=1), dict(segments=2), dict(segments=3, material=2), dict(segments=2, loop_slide=False), dict(segments=4, harden_normals=True))):
    for j, (name, shape) in enumerate((("flat", sheet(3, 0)), ("waves", sheet(3, .4)), ("tray", tray()), ("tube", tube(7)))):
        if name != "waves" or i < 4:
            bevel(put(f"{name}{i}", *shape, i * 5, j * 5), width=.12, limit_method="NONE", **kw)

# Some of the edges, in edit mode: rows that end at the border, and corners with edges that stay
for i, pick in enumerate((lambda a, b: a.x == b.x == 1, lambda a, b: a.y == b.y == 2 or a.x == b.x == 1 and a.y < 2.5, lambda a, b: a.x == b.x == 2 or a.y == b.y == 1)):
    for j, height in enumerate((0, .3)):
        o = put(f"rows{i}{j}", *sheet(4, height), i * 5, 21 + j * 5)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.mode_set(mode="EDIT")
        bm = bmesh.from_edit_mesh(o.data)
        bm.select_mode = {"EDGE"}
        for e in bm.edges:
            e.select = bool(pick(*(v.co for v in e.verts)))
        bm.select_flush_mode()
        bpy.ops.mesh.bevel(offset=.15, segments=i + 1, affect="EDGES")
        bpy.ops.object.mode_set(mode="OBJECT")

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-203.glb", export_apply=True)
