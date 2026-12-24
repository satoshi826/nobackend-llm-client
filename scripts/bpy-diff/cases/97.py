"""Shape keys: made, set, edited and carried through the changes of their mesh"""
import bmesh, bpy, json, os
from mathutils import Matrix, Vector

D = bpy.data
bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def tried(label, f):
    try:
        r = f()
    except Exception as e:
        r = f"{type(e).__name__}: {str(e).strip()}"
    out.append([label, json.loads(json.dumps(r, default=str))])


def rounded(v):
    return [round(x, 4) + 0.0 for x in v]


def keys(me):
    return me.shape_keys and [[k.name, round(k.value, 4), k.relative_key.name, [rounded(p.co) for p in k.data]] for k in me.shape_keys.key_blocks]


def quad(name, count=1, at=0):
    me = D.meshes.new(name + "Me")
    me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)], [], [(0, 1, 2, 3)])
    o = D.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    o.location.x = at
    if count:
        o.shape_key_add(name="Basis")
    for i in range(count):
        o.shape_key_add(name=f"K{i}", from_mix=False).data[i].co.z += 1
    return o


def only(*objects):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
        bpy.context.view_layer.objects.active = o


# What a new key has
a = quad("A", 0)
me = a.data
tried("none", lambda: [me.shape_keys, a.active_shape_key, len(D.shape_keys)])
tried("first", lambda: a.shape_key_add().name)
tried("empty name", lambda: a.shape_key_add(name="").name)
tried("same name", lambda: [a.shape_key_add(name="Up").name, a.shape_key_add(name="Up").name])
tried("positional", lambda: a.shape_key_add("Up"))
tried("other argument", lambda: a.shape_key_add(name="Up", foo=1))
sk = me.shape_keys
tried("the key", lambda: [sk.name, sk.reference_key.name, sk.user.name, sk.use_relative, sk.users, sk.id_type, sk.animation_data, D.shape_keys.keys(), D.shape_keys[0].name])
up = sk.key_blocks["Up"]
tried("its values", lambda: [up.value, up.slider_min, up.slider_max, up.mute, up.lock_shape, up.vertex_group, up.interpolation, up.relative_key.name, len(up.data), len(up.points)])
tried("collection", lambda: [sk.key_blocks.keys(), sk.key_blocks.find("Up"), sk.key_blocks.get("No"), "Up" in sk.key_blocks, sk.key_blocks[-1].name, [k.name for k in sk.key_blocks[1:3]]])
for v in (3, -2, 0.3, True):
    tried(f"value {v}", lambda: [setattr(up, "value", v), round(up.value, 4)])
tried("value of text", lambda: setattr(up, "value", "a"))
tried("slider", lambda: [setattr(up, "slider_min", -1), setattr(up, "value", -0.5), setattr(up, "slider_max", -0.75), round(up.value, 4), round(up.slider_max, 4), setattr(up, "slider_max", 99), up.slider_max, setattr(up, "slider_min", 20), round(up.slider_min, 3)])
tried("rename", lambda: [setattr(up, "name", "Up.001"), up.name, setattr(up, "name", "Smile"), up.name])
tried("active", lambda: [a.active_shape_key_index, a.active_shape_key.name, setattr(a, "active_shape_key_index", 2), a.active_shape_key.name, a.show_only_shape_key])

# Places: one at a time, all at once, and from the mix
b = quad("B", 2)
kb = b.data.shape_keys.key_blocks
kb["K0"].value = 0.5
kb["K1"].data[1].co = (1, 0, 4)
tried("moved", lambda: keys(b.data))
tried("point", lambda: [rounded(kb["K1"].data[1].co), kb["K1"].data[1].co.z, len(kb["K1"].data)])
tried("from mix", lambda: [b.shape_key_add(name="Mix", from_mix=True).name, b.shape_key_add(name="Plain", from_mix=False).name, keys(b.data)[3:]])


def all_at_once():
    co = [0.0] * 12
    kb["K0"].data.foreach_get("co", co)
    kb["K0"].data.foreach_set("co", [x + 1 for x in co])
    return rounded(co) + rounded(kb["K0"].data[0].co)


tried("foreach", all_at_once)
tried("mesh apart from its keys", lambda: [setattr(b.data.vertices[0], "co", (9, 9, 9)), keys(b.data)[0][3][0], setattr(kb[0].data[0], "co", (0, 0, -3)), rounded(b.data.vertices[0].co)])

# What the keys make
g = b.vertex_groups.new(name="Half")
g.add([0, 1], 0.5, "REPLACE")
kb["K1"].vertex_group = "Half"
kb["Mix"].mute = True
kb["Plain"].relative_key = kb["K0"]


def made(o):
    return [rounded(v.co) for v in o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices]


tried("made", lambda: made(b))
tried("removed", lambda: [b.shape_key_remove(kb["Mix"]), kb.keys(), b.shape_key_remove(kb["K0"]), kb["Plain"].relative_key.name, made(b)])
tried("basis removed", lambda: [b.shape_key_remove(kb[0]), b.data.shape_keys.reference_key.name, rounded(b.data.vertices[1].co), made(b)])
tried("remove what", lambda: b.shape_key_remove("K1"))
tried("remove nothing", lambda: b.shape_key_remove())
tried("cleared", lambda: [b.shape_key_clear(), b.data.shape_keys, len(D.shape_keys)])
tried("camera", lambda: D.objects.new("C", D.cameras.new("C")).shape_key_add(name="x"))

# The operators, which name keys their own way
c = quad("C", 0)
only(c)
tried("op add", lambda: [list(bpy.ops.object.shape_key_add(from_mix=False)) for _ in range(3)] + [c.data.shape_keys.key_blocks.keys(), c.active_shape_key_index, c.active_shape_key.value])
tried("op remove", lambda: [list(bpy.ops.object.shape_key_remove()), c.data.shape_keys.key_blocks.keys(), c.active_shape_key_index])
tried("op clear", lambda: [list(bpy.ops.object.shape_key_clear()), [k.value for k in c.data.shape_keys.key_blocks]])
tried("op remove all", lambda: [list(bpy.ops.object.shape_key_remove(all=True)), c.data.shape_keys])

# Copies, and moves of the whole mesh
d = quad("D", 1)
two = d.data.copy()
tried("copy", lambda: [d.data.shape_keys.name, two.shape_keys.name, keys(two) == keys(d.data), d.copy().data == d.data])
tried("transform", lambda: [d.data.transform(Matrix.Translation((5, 0, 0))), keys(d.data), rounded(d.data.vertices[0].co), d.data.transform(Matrix.Translation((0, 5, 0)), shape_keys=True), keys(d.data)])
e = quad("E", 1)
e.location, e.scale = (1, 2, 3), (2, 2, 2)
only(e)
tried("applied", lambda: [list(bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)), keys(e.data)])

# Through bmesh: the first key goes where the mesh does, and those told from it along
f = quad("F", 2)
f.data.shape_keys.key_blocks[2].relative_key = f.data.shape_keys.key_blocks[1]


def edit(change, **kw):
    bm = bmesh.new()
    bm.from_mesh(f.data, **kw)
    bm.verts.ensure_lookup_table()
    change(bm)
    bm.to_mesh(f.data)
    bm.free()
    return keys(f.data)


tried("moved in bmesh", lambda: edit(lambda bm: setattr(bm.verts[0].co, "x", -1)))
tried("cut in bmesh", lambda: edit(lambda bm: bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=1, use_grid_fill=True)))
tried("a vertex less", lambda: edit(lambda bm: bm.verts.remove(bm.verts[0])))
tried("a vertex more", lambda: edit(lambda bm: bm.verts.new((3, 3, 3)))[1][3][-1])
tried("one key in bmesh", lambda: rounded((lambda bm: (bm.from_mesh(f.data, use_shape_key=True, shape_key_index=1), bm.verts.ensure_lookup_table(), bm.verts[2].co)[2])(bmesh.new())))


def onto_another():
    bm = bmesh.new()
    bm.from_mesh(f.data)
    n = D.meshes.new("n")
    bm.to_mesh(n)
    return n.shape_keys


tried("onto another mesh", onto_another)

# Edit mode works on the active key
h = quad("H", 1)
only(h)
h.active_shape_key_index = 1
tried("edit mode", lambda: [list(bpy.ops.object.mode_set(mode="EDIT")), list(bpy.ops.mesh.select_all(action="SELECT")), list(bpy.ops.mesh.subdivide(number_cuts=1)), list(bpy.ops.object.mode_set(mode="OBJECT")), sorted(keys(h.data)[0][3]), sorted(keys(h.data)[1][3])])

# Joined by name, whichever has keys
i, j, k = quad("I", 1), quad("J", 2, 3), quad("K", 0, 6)
j.data.shape_keys.key_blocks[1].value = 0.25
only(j, k, i)
tried("joined", lambda: [list(bpy.ops.object.join()), keys(i.data)])
m, n = quad("M", 1, 2), quad("N", 0)
only(m, n)
tried("joined onto none", lambda: [list(bpy.ops.object.join()), keys(n.data), n.data.shape_keys.name in D.shape_keys])

# What gives a mesh other faces
p = quad("P", 1)
p.modifiers.new("S", "SOLIDIFY")
only(p)
tried("modifier apply", lambda: bpy.ops.object.modifier_apply(modifier="S"))
tried("new_from_object", lambda: (lambda x: [x.shape_keys, len(x.vertices)])(D.meshes.new_from_object(p)))
tried("converted", lambda: [list(bpy.ops.object.convert(target="MESH")), p.data.shape_keys, len(p.data.vertices)])

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "97.glb", export_format="GLB", export_extras=True)
