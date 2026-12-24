# Values held while their properties change, custom properties with several values, and how values are written out
import json
import bpy, bmesh
from mathutils import Color, Vector, Matrix, Euler, Quaternion

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add()
o = bpy.context.object
me = o.data
out = []


def r(x):
    if isinstance(x, (int, str)) or x is None:
        return x
    try:
        return round(x, 3) if isinstance(x, float) else [r(y) for y in x]
    except TypeError:
        return repr(x)


def kind(e):
    """Blender's mathutils go on after the write fails, which Python then calls a SystemError"""
    return "AttributeError" if type(e) is SystemError else type(e).__name__


def t(name, get, *acts):
    try:
        h = get()
        kept = [r(h)]
        for act in acts:
            act()
            kept.append(r(h))
    except Exception as e:
        kept = [kind(e), "" if "read-only" in str(e) or type(e) is SystemError else str(e)]
    out.append([name, kept])



def u(name, f):
    try:
        got = f()
        out.append([name, r(got) if not isinstance(got, dict) else got])
    except Exception as e:
        out.append([name, kind(e), "" if "read-only" in str(e) or type(e) is SystemError else str(e)])


def s(get, act):
    def f():
        h = get()
        act(h)
        return h
    return f


def S(path, v):
    def f():
        *p, a = path.split("."); x = o
        for k in p: x = getattr(x, k)
        setattr(x, a, v)
    return f
up = bpy.context.view_layer.update
def T(v):
    return lambda: (setattr(o, "location", v), up())
t("location", lambda: o.location, S("location", (1, 2, 3)), S("location.x", 9))
t("rotation_euler", lambda: o.rotation_euler, S("rotation_euler", (1, 0, 0)), S("rotation_euler.z", .5))
t("rotation_quaternion", lambda: o.rotation_quaternion, S("rotation_quaternion", (0, 1, 0, 0)))
t("scale", lambda: o.scale, S("scale", (2, 2, 2)))
up()
t("dimensions", lambda: o.dimensions, lambda: (S("scale", (3, 2, 2))(), up()))
t("matrix_world", lambda: o.matrix_world, T((5, 5, 5)), up, lambda: setattr(o, "matrix_world", Matrix.Translation((7, 7, 7))))
t("matrix_world.translation", lambda: o.matrix_world.translation, T((6, 5, 5)), up)
t("matrix_world.col", lambda: o.matrix_world.col[3], T((4, 5, 5)), up)
t("matrix_world row", lambda: o.matrix_world[0], T((3, 5, 5)), up)
t("matrix_local", lambda: o.matrix_local, T((2, 5, 5)), up)
t("matrix_basis", lambda: o.matrix_basis, T((1, 5, 5)), up)
t("normal v", lambda: me.vertices[0].normal, lambda: setattr(me.vertices[0], "co", (-1, -1, -5)), me.update)
t("normal p", lambda: me.polygons[0].normal, lambda: setattr(me.vertices[0], "co", (-1, -4, -1)), me.update)
t("center p", lambda: me.polygons[0].center, lambda: setattr(me.vertices[0], "co", (-1, -1, -1)), me.update)
c = me.color_attributes.new("C", "FLOAT_COLOR", "POINT")
t("color", lambda: me.color_attributes[0].data[0].color, lambda: setattr(me.color_attributes[0].data[0], "color", (.5, .5, .5, 1)), lambda: me.color_attributes[0].data.foreach_set("color", [.25] * 32))
m = bpy.data.materials.new("M")
t("diffuse_color", lambda: m.diffuse_color, lambda: setattr(m, "diffuse_color", (1, 0, 0, 1)))
b = None
b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
t("socket", lambda: b.inputs[0].default_value, lambda: setattr(b.inputs[0], "default_value", (1, 0, 0, 1)))
b.location = (0, 0); t("node location", lambda: b.location, lambda: setattr(b, "location", (5, 5)))
t("cursor", lambda: bpy.context.scene.cursor.location, lambda: setattr(bpy.context.scene.cursor, "location", (5, 5, 5)))
k = o.shape_key_add(name="A")
t("shape co", lambda: k.data[0].co, lambda: setattr(k.data[0], "co", (5, 5, 5)), lambda: k.data.foreach_set("co", [0.0] * 24))
o.shape_key_clear()
bm = bmesh.new(); bm.from_mesh(me); bm.verts.ensure_lookup_table(); bm.faces.ensure_lookup_table(); uv = bm.loops.layers.uv.active
V = bm.verts[0]; F = bm.faces[0]
t("bm co", lambda: V.co, lambda: setattr(V, "co", (1, 2, 3)), lambda: setattr(V.co, "x", 8), lambda: bm.transform(Matrix.Translation((1, 1, 1))), lambda: bmesh.ops.translate(bm, verts=[V], vec=(1, 0, 0)))
t("bm normal v", lambda: V.normal, lambda: setattr(V, "co", (1, 20, 3)), bm.normal_update)
t("bm normal f", lambda: F.normal, lambda: setattr(V, "co", (-10, 2, 3)), bm.normal_update, F.normal_flip)
t("bm loop uv", lambda: F.loops[0][uv].uv, lambda: setattr(F.loops[0][uv], "uv", (.1, .2)), lambda: setattr(F.loops[0][uv].uv, "x", .7))
t("bm median", lambda: F.calc_center_median(), lambda: setattr(V, "co", (0, 0, 0)))
def sx(h): h.x = 5
u("p.normal.x", s(lambda: me.polygons[0].normal, sx)); u("p.normal", s(lambda: me.polygons[0].normal, lambda h: h.normalize())); u("p.normal neg", s(lambda: me.polygons[0].normal, lambda h: h.negate()))
def ia(h): h += Vector((1, 1, 1))
u("p.center +=", s(lambda: me.polygons[0].center, ia)); u("v.normal[0]", s(lambda: me.vertices[0].normal, lambda h: h.__setitem__(0, 3)))
u("bm f.normal", s(lambda: bm.faces[0].normal, sx)); u("bm f.normal after", lambda: bm.faces[0].normal)
u("set bm f.normal", lambda: setattr(bm.faces[0], "normal", (1, 2, 3)))
bpy.ops.object.armature_add(); a = bpy.context.object; pb = a.pose.bones[0]
t("bone head", lambda: a.data.bones[0].head_local); t("pose matrix", lambda: pb.matrix, lambda: (setattr(pb, "location", (1, 2, 3)), up()))
t("pose head", lambda: pb.head, lambda: (setattr(pb, "location", (3, 2, 3)), up()))
t("pose loc", lambda: pb.location, lambda: setattr(pb, "location", (1, 1, 1)))
bpy.context.view_layer.objects.active = a; bpy.ops.object.mode_set(mode="EDIT"); eb = a.data.edit_bones[0]
t("edit head", lambda: eb.head, lambda: setattr(eb, "head", (1, 1, 1)), lambda: eb.translate(Vector((1, 0, 0))))
t("edit tail", lambda: eb.tail, lambda: setattr(eb, "length", 5))
bpy.ops.object.mode_set(mode="OBJECT")
h = o.location; hm = o.matrix_world; n = o.name; bpy.data.objects.remove(o)
bpy.ops.object.light_add(); L = bpy.context.object
t("light color", lambda: L.data.color, lambda: setattr(L.data, "color", (1, 0, 0)))
bpy.ops.curve.primitive_bezier_curve_add(); cu = bpy.context.object.data
t("bezier co", lambda: cu.splines[0].bezier_points[0].co, lambda: setattr(cu.splines[0].bezier_points[0], "co", (4, 4, 4)))
p = L.location; L.location = p + Vector((1, 0, 0)); out.append(["p", r(p), r(L.location)])
start = L.location; L.location.x += 5; out.append(["start", r(start)])
L["v"] = (1.0, 2.0); q = L["v"]; L["v"] = (3.0, 4.0); out.append(["idprop", r(q)]); q2 = L["v"]; L["v"][0] = 9.0; out.append(["idprop2", r(q2)])

M = Matrix.Identity(4); T = M.translation; M.translation = (1, 2, 3); c = M.col[3]; M[0][3] = 7
out.append(["matrix", r(T), r(c), r(M.row[0])])
T.x = 4
c.y = 8
row = M[0]
row.x = 3
out.append(["  its columns and rows", r(M), type(row).__name__])
M @= Matrix.Scale(2, 4)
out.append(["  times another", r(T), r(row), r(c)])
M.transpose()
out.append(["  transposed", r(T), r(row)])
M.col[0] = (1, 2, 3, 4)
out.append(["  a column set", r(M)])
for v in (Vector((1, 2.5, -3)), Vector((1, 2)), Euler((.1, .2, .3), "ZYX"), Quaternion((1, 0, 0, 0)), Color((1, .5, 0)), Matrix.Identity(2), Matrix(((1, -20.5, 3), (4, 5, 6))), Matrix.Translation((10, 200, -3))):
    out.append([str(v), repr(v), f"{v}"])
o = bpy.data.objects.new("O", None)
o["f"] = 1.5; o["fa"] = [1, 2.5]; o["ia"] = (1, 2); o["ba"] = [True, False]; o["g"] = {"a": 1, "n": {"z": [1.0, 2.0]}}; o["e"] = []; o["gl"] = [{"x": 1}];
for k in ("fa", "ia", "ba", "g", "e", "gl"):
    x = o[k]; out.append([k, type(x).__name__, getattr(x, "typecode", None)])
g = o["g"]
u("custom", lambda: g["zz"]); u("custom", lambda: g.geu("custom", "zz", 4)); u("custom", lambda: lisu("custom", g)); u("custom", lambda: lisu("custom", g.items())[0]); u("custom", lambda: lisu("custom", g.values())[0]); u("custom", lambda: g.pop("a")); u("custom", lambda: g.to_dicu("custom", )); u("custom", lambda: g.update({"k": 3.5})); u("custom", lambda: o["g"].to_dicu("custom", )); u("custom", lambda: g.__delitem__("k")); u("custom", lambda: g.__delitem__("k")); u("custom", lambda: len(g)); u("custom", lambda: g["n"]["z"].to_lisu("custom", )); u("custom", lambda: g["n"]["z"].__setitem__(1, 7)); u("custom", lambda: o["g"]["n"]["z"][:]); u("custom", lambda: g.clear()); u("custom", lambda: o["g"].to_dicu("custom", )); u("custom", lambda: g.name); u("custom", lambda: g == o["g"]); u("custom", lambda: g.pop("q")); u("custom", lambda: g.pop("q", 2)); u("custom", lambda: g.setdefaulu("custom", "a", 1))
a = o["fa"]
u("custom", lambda: a[5]); u("custom", lambda: a[0:2]); u("custom", lambda: a[-1]); u("custom", lambda: a.__setitem__(0, 3)); u("custom", lambda: a[:]); u("custom", lambda: a.__setitem__(9, 3)); u("custom", lambda: 2.5 in a); u("custom", lambda: tuple(a)); u("custom", lambda: a == [3.0, 2.5]); u("custom", lambda: a + [1]); u("custom", lambda: o["ba"][0]); u("custom", lambda: o["ia"].to_lisu("custom", )); u("custom", lambda: Vector(o["fa"])); u("custom", lambda: sum(a)); u("custom", lambda: [x for x in a])
o["ia"] = (5, 6, 7); u("custom", lambda: len(o["ia"])); b = o["ia"]; o["ia"] = (1, 2); o["copy"] = o["fa"]; u("custom", lambda: o["copy"].to_lisu("custom", )); o["copyg"] = {"q": 1}; o["c2"] = o["copyg"]; u("custom", lambda: o["c2"].to_dicu("custom", )); u("custom", lambda: dicu("custom", o["c2"])); u("custom", lambda: {**o["c2"]}); u("custom", lambda: o.geu("custom", "copyg").to_dicu("custom", )); u("custom", lambda: lisu("custom", o.items())[0]); u("custom", lambda: o["f"]); u("custom", lambda: hash(g) and 1); u("custom", lambda: bool(o["g"])); u("custom", lambda: bool(o["e"]))

# Which sequences of a bmesh are found by index after a change
def mk():
    bm = bmesh.new(); bmesh.ops.create_cube(bm); [s.ensure_lookup_table() for s in (bm.verts, bm.edges, bm.faces)]; return bm
def looked(name, act):
    bm = mk(); act(bm); r = []
    for s in (bm.verts, bm.edges, bm.faces):
        try: s[0]; r.append(1)
        except IndexError: r.append(0)
    out.append([name, r])
O = bmesh.ops
looked("nothing", lambda b: 0)
looked("translate", lambda b: O.translate(b, verts=b.verts, vec=(1, 0, 0)))
looked("extrude_face", lambda b: O.extrude_face_region(b, geom=b.faces[:1]))
looked("indiv", lambda b: O.extrude_discrete_faces(b, faces=b.faces[:1]))
looked("del face", lambda b: O.delete(b, geom=b.faces[:1], context="FACES_ONLY"))
looked("del vert", lambda b: O.delete(b, geom=b.verts[:1], context="VERTS"))
looked("recalc", lambda b: O.recalc_face_normals(b, faces=b.faces))
looked("reverse", lambda b: O.reverse_faces(b, faces=b.faces))
looked("rem none", lambda b: O.remove_doubles(b, verts=b.verts, dist=.001))
looked("vert new", lambda b: b.verts.new((0, 0, 0)))
looked("edge new", lambda b: b.edges.new((b.verts[0], b.verts[6])))
looked("face remove", lambda b: b.faces.remove(b.faces[0]))
looked("edge remove", lambda b: b.edges.remove(b.edges[0]))
looked("vert remove", lambda b: b.verts.remove(b.verts[0]))
looked("face new", lambda b: (b.faces.remove(b.faces[0]), b.faces.ensure_lookup_table(), b.faces.new([b.verts[0], b.verts[1], b.verts[7]])))
looked("bevel", lambda b: O.bevel(b, geom=b.edges[:1], offset=.1, affect="EDGES", segments=1))
looked("subdivide", lambda b: O.subdivide_edges(b, edges=b.edges[:1], cuts=1))
looked("triangulate", lambda b: O.triangulate(b, faces=b.faces))
looked("transform", lambda b: b.transform(Matrix.Translation((1, 1, 1))))
looked("normal_update", lambda b: b.normal_update())
looked("index_update", lambda b: b.verts.index_update())
looked("to_mesh", lambda b: b.to_mesh(bpy.data.meshes.new("x")))
looked("clear", lambda b: (b.clear(), O.create_cube(b)))
looked("cube", lambda b: O.create_cube(b))
looked("dissolve", lambda b: O.dissolve_edges(b, edges=b.edges[:1]))
looked("split", lambda b: O.split_edges(b, edges=b.edges[:4]))
looked("mirror", lambda b: O.mirror(b, geom=b.verts[:] + b.edges[:] + b.faces[:], axis="X"))
looked("inset", lambda b: O.inset_individual(b, faces=b.faces[:1], thickness=.1))

bpy.ops.object.select_all(action="DESELECT")
s = bpy.context.scene
for x in list(bpy.data.objects):
    bpy.data.objects.remove(x)
s["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath="/tmp/held_115.glb", export_extras=True)
