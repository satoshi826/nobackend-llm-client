# The elements of a mesh after every kind of edit: what is held, what is read again and what the mesh is made of
import json
import bpy, bmesh
from mathutils import Matrix, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def r(x):
    if isinstance(x, (bool, int, str)) or x is None:
        return x
    return round(x, 4) if isinstance(x, float) else [r(y) for y in x]


def t(name, f):
    try:
        out.append([name, r(f())])
    except Exception as e:
        out.append([name, f"{type(e).__name__}: {str(e).splitlines()[0][:140]}"])


def coords(me):
    return [v.co for v in me.vertices]


bpy.ops.mesh.primitive_grid_add(x_subdivisions=2, y_subdivisions=2, size=2)
o = bpy.context.object
me = o.data
v = me.vertices[4]
co = v.co

# One held vector while the same place is written in other ways
v.co = (1, 2, 3)
t("set by the element", lambda: co)
me.vertices.foreach_set("co", [float(i) for i in range(27)])
t("foreach_set", lambda: co)
me.vertices[4].co.z = 7
t("set by another", lambda: co)
co.x = -4
t("set in the held one", lambda: [me.vertices[4].co, v.co.x, me.attributes["position"].data[4].vector])
me.transform(Matrix.Translation((1, 1, 1)))
t("transform", lambda: co)
a = [0.0] * 27
me.vertices.foreach_get("co", a)
t("foreach_get", lambda: a[12:15])
me.attributes["position"].data[4].vector = (0.5, 0.5, 0.5)
t("by the attribute", lambda: co)
co += Vector((1, 0, 0))
co *= 2
co[1:] = (5, 6)
co.xz = (8, 9)
t("changed as a whole", lambda: me.vertices[4].co)
c2 = co.copy()
c2.x = 100
t("a copy is apart", lambda: [me.vertices[4].co, co])
for w in me.vertices:
    w.co = w.co.yxz
t("set from itself", lambda: coords(me))
me.vertices[0].co = me.vertices[1].co
me.vertices[1].co.x += 1
t("one from another", lambda: [me.vertices[0].co, me.vertices[1].co])

# Normals follow what was moved
for w in me.vertices:
    w.co = (w.index % 3, w.index // 3, 0.5 * (w.index % 3 == 1))
me.update()
t("normals", lambda: [[w.normal for w in me.vertices], [p.normal for p in me.polygons], [p.center for p in me.polygons], [p.area for p in me.polygons]])

# Wrong values
def setting(e, name, value):
    def f():
        setattr(e, name, value)
    return f


for value in ((1, 2), (1, 2, 3, 4), (1, "a", 2)):
    t(f"co = {value!r}", setting(v, "co", value))
for value in (1, 0, 2.0, 3, "x", None):
    t(f"smooth = {value!r}", setting(me.polygons[0], "use_smooth", value))
    t("  is", lambda: me.polygons[0].use_smooth)
    t(f"sharp = {value!r}", setting(me.edges[0], "use_edge_sharp", value))
    t("  is", lambda: me.edges[0].use_edge_sharp)
for value in (1, 0, -3, 40000, 2.0, "x", True, 2**31 - 1, 2**31):
    t(f"slot = {value!r}", setting(me.polygons[0], "material_index", value))
    t("  is", lambda: me.polygons[0].material_index)
for value in ((1, 2), (1.0, 2), (1, 2, 3)):
    t(f"uv = {value!r}", setting(me.uv_layers[0].data[0], "uv", value))
    t("  is", lambda: me.uv_layers[0].data[0].uv)
t("vertices of three", setting(me.polygons[0], "vertices", (0, 1, 4)))
t("vertices in another order", setting(me.polygons[0], "vertices", (1, 4, 3, 0)))
t("  is", lambda: [list(me.polygons[0].vertices), [l.vertex_index for l in me.loops][:4]])
t("read only", setting(me.polygons[0], "loop_total", 3))
t("read only 2", setting(me.vertices[0], "index", 3))
t("no such vertex", lambda: me.vertices[99].co)

# More, fewer and other elements
me.polygons[0].vertices = (0, 1, 4, 3)
uv = me.uv_layers[0].data
uv[3].uv = (0.25, 0.75)
second = me.uv_layers.new(name="Second")
second.data[2].uv = (0.1, 0.2)
me.uv_layers.remove(me.uv_layers[0])
t("the map left", lambda: [me.uv_layers[0].name, [l.uv for l in me.uv_layers[0].data][:4]])
me.uv_layers[0].data[1].uv.x = 0.9
t("  set in it", lambda: [l.uv for l in me.uv_layers["Second"].data][:4])
me.vertices.add(2)
t("added", lambda: [len(me.vertices), me.vertices[9].co, me.vertices[4].co, len(list(me.vertices))])
me.vertices[10].co = (9, 9, 9)
me.edges.add(1)
me.edges[-1].vertices = (9, 10)
t("edge added", lambda: [len(me.edges), list(me.edges[-1].vertices), me.edges[-1].use_edge_sharp])

bm = bmesh.new()
bm.from_mesh(me)
bm.verts.ensure_lookup_table()
bm.verts[4].co = (3, 3, 3)
bmesh.ops.delete(bm, geom=[w for w in bm.verts if w.index in (0, 9)], context="VERTS")
bm.to_mesh(me)
bm.free()
t("written from a bmesh", lambda: [len(me.vertices), coords(me), [list(p.vertices) for p in me.polygons], [p.loop_start for p in me.polygons]])

copy = me.copy()
copy.vertices[0].co = (50, 50, 50)
copy.polygons[0].use_smooth = True
t("a copy", lambda: [me.vertices[0].co, copy.vertices[0].co, me.polygons[0].use_smooth])
twin = o.copy()
twin.data = o.data.copy()
bpy.context.collection.objects.link(twin)
twin.data.vertices[1].co.z = 11
t("a copy of the object", lambda: [me.vertices[1].co, twin.data.vertices[1].co])

bpy.ops.object.select_all(action="DESELECT")
twin.select_set(True)
o.select_set(True)
bpy.context.view_layer.objects.active = o
bpy.ops.object.join()
t("joined", lambda: [len(me.vertices), coords(me)[-9:], len(me.loops), len(me.uv_layers[0].data)])

m = o.modifiers.new("S", "SUBSURF")
m.levels = 1
m.use_limit_surface = False
dep = bpy.context.evaluated_depsgraph_get()
ev = o.evaluated_get(dep)
em = ev.to_mesh()
t("evaluated", lambda: [len(em.vertices), len(em.polygons), len(me.vertices)])
em.vertices[0].co = (1, 1, 1)
t("  apart", lambda: me.vertices[0].co)
ev.to_mesh_clear()
bpy.ops.object.modifier_apply(modifier="S")
t("applied", lambda: [len(me.vertices), len(me.edges), len(me.polygons), me.polygons[-1].loop_start])
t("corners", lambda: all(me.loops[i].vertex_index == p.vertices[i - p.loop_start] for p in me.polygons for i in p.loop_indices))

me.clear_geometry()
t("cleared", lambda: [len(me.vertices), len(me.polygons), list(me.vertices), bool(me.vertices)])
me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)], [], [(0, 1, 2, 3)])
t("made anew", lambda: [coords(me), list(me.polygons[0].vertices), [list(e.vertices) for e in me.edges]])
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.object.mode_set(mode="OBJECT")
me.vertices[2].co.x = 4
t("after edit mode", lambda: coords(me))

# All at once, from and into what holds numbers
from array import array
bpy.ops.mesh.primitive_plane_add()
me = bpy.context.object.data
every = {"co": (me.vertices, 12), "vertices": (me.edges, 8), "use_edge_sharp": (me.edges, 4), "use_smooth": (me.polygons, 1), "material_index": (me.polygons, 1), "loop_start": (me.polygons, 1), "vertex_index": (me.loops, 4), "uv": (me.uv_layers[0].data, 8)}


def got(attr, a):
    def f():
        every[attr][0].foreach_get(attr, a)
        return list(a)
    return f


def put(attr, a):
    def f():
        every[attr][0].foreach_set(attr, a)
        b = [0] * every[attr][1]
        every[attr][0].foreach_get(attr, b)
        return [b, type(b[0]).__name__]
    return f


for attr, (coll, n) in every.items():
    t(f"get {attr}", got(attr, [0] * n))
    for code in "fdib":
        t(f"get {attr} {code}", got(attr, array(code, [0] * n)))
t("tuple", got("co", (0,) * 12))
t("bytes", got("co", bytearray(12)))
t("view", got("co", memoryview(array("f", bytes(48)))))
for a in (list(range(12)), [True] * 12, ["a"] * 12, [None] * 12, array("f", range(12)), array("d", range(12)), array("i", range(12)), range(12), tuple(range(12)), (float(x) for x in range(12)), [(1, 2, 3)] * 4, None, 5, [1e40] * 12):
    t(f"set co {str(a)[:20] if not hasattr(a, 'send') else 'generator'}", put("co", a))
for a in ([1.7, 0, 1, 2], array("f", [1, 0, 1, 2]), array("i", [3, 2, 0, 1]), [2**31, 0, 0, 0], [True, False, True, True], ["a"] * 4):
    t(f"set vertex_index {a}", put("vertex_index", a))
for a in ([True], [1], [0], [3], [0.5], array("b", [1]), array("B", [0]), ["a"], [None], [False]):
    t(f"set use_smooth {a}", put("use_smooth", a))
for a in ([-3], [40000], [1.5]):
    t(f"set material_index {a}", put("material_index", a))
t("set vertices", put("vertices", [3, 2, 1, 0, 0, 1, 2, 3]))
t("set sharp", put("use_edge_sharp", [1, 0, True, False]))
t("set uv", put("uv", [x / 8 for x in range(8)]))
none = bpy.data.meshes.new("none")
bpy.data.meshes.remove(me)
t("none", lambda: [none.vertices.foreach_set("co", []), none.vertices.foreach_get("co", [])])

s = bpy.context.scene
s["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath="/tmp/columns_114.glb", export_extras=True)
