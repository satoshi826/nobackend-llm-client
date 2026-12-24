# bmesh.utils.edge_split in faces and wires, several cubes one after the other, and Object.bound_box
import bpy, bmesh, json
out = []
def r(x):
    if isinstance(x, (bool, int, str)) or x is None: return x
    return round(x, 4) + 0.0 if isinstance(x, float) else [r(y) for y in x]
def t(name, f):
    try: out.append([name, r(f())])
    except Exception as e: out.append([name, f"{type(e).__name__}: {str(e)[:150]}"])
def shape(bm):
    bm.verts.index_update(); bm.edges.index_update(); bm.faces.index_update()
    return [[v.co[:] for v in bm.verts], [[v.index for v in e.verts] for e in bm.edges], [[v.index for v in f.verts] for f in bm.faces]]
def split(make, face, edge, end, co=None):
    def f():
        bm = bmesh.new(); make(bm); bm.verts.ensure_lookup_table(); bm.edges.ensure_lookup_table(); bm.faces.ensure_lookup_table()
        e = bm.edges[edge]; e.smooth = False; e.seam = True; e.select = True
        v = e.verts[end]
        ne, nv = bmesh.utils.edge_split(e, v, co)
        s = shape(bm); res = [ne.index, nv.index, e.index, [x.index for x in ne.verts], [x.index for x in e.verts], ne.smooth, ne.seam, ne.select, nv.select, nv.co[:]]
        uv = bm.loops.layers.uv.active
        if uv: s.append([[l[uv].uv[:] for l in g.loops] for g in bm.faces])
        bm.free(); return [res, s]
    return f
cube = lambda bm: bmesh.ops.create_cube(bm, size=2, calc_uvs=bm.loops.layers.uv.verify() is not None)
grid = lambda bm: bmesh.ops.create_grid(bm, x_segments=2, y_segments=1, size=1)
def wire(bm):
    a = bm.verts.new((0, 0, 0)); b = bm.verts.new((1, 0, 0)); c = bm.verts.new((1, 1, 0)); bm.edges.new((a, b)); bm.edges.new((b, c))
for i in (0, 5, 11):
    for end in (0, 1):
        for fac in (0.0, 0.25, 0.5, 1.0): t(f"cube {i} {end} {fac}", split(cube, None, i, end, fac))
t("grid", split(grid, None, 1, 0, 0.3)); t("wire", split(wire, None, 0, 1, 0.3))
t("wire2", split(wire, None, 1, 0, 0.3)); t("beyond", split(wire, None, 0, 0, 1.5)); t("neg", split(wire, None, 0, 0, -1.5))
def bad():
    bm = bmesh.new(); wire(bm); bm.verts.ensure_lookup_table(); bm.edges.ensure_lookup_table()
    return bmesh.utils.edge_split(bm.edges[0], bm.verts[2], 0.5)
t("bad vert", bad)
def weights():
    o = bpy.data.objects["Cube"]; g = o.vertex_groups.new(name="g"); g.add([0], 1.0, "REPLACE")
    bm = bmesh.new(); bm.from_mesh(o.data); d = bm.verts.layers.deform.verify(); bm.verts.ensure_lookup_table()
    e = bm.verts[0].link_edges[0]; ne, nv = bmesh.utils.edge_split(e, bm.verts[0], .25)
    return [nv[d].items(), nv.normal[:]]
t("weights", weights)

C = bpy.context
o = bpy.data.objects["Cube"]


def box(x):
    C.view_layer.update()
    return [list(c) for c in x.bound_box]


t("box", lambda: box(o))
o.scale = (2, 1, 1)
o.location = (5, 0, 0)
t("moved", lambda: box(o))
o.modifiers.new("A", "ARRAY").count = 3
t("array", lambda: box(o))
t("top", lambda: max((o.matrix_world @ __import__("mathutils").Vector(c)).x for c in o.bound_box))
e = bpy.data.objects.new("E", None)
C.collection.objects.link(e)
t("empty", lambda: box(e))
bpy.ops.curve.primitive_bezier_circle_add()
C.object.data.bevel_depth = 0.1
t("curve", lambda: box(C.object))
bpy.ops.object.armature_add()
t("rig", lambda: box(C.object))
C.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath="/tmp/117.glb", export_extras=True)
