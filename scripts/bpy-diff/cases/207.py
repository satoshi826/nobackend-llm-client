# Seams through modifiers: the edges made of a seam are seams, and Bevel joins those that meet
import bpy
import bmesh

M, O = bpy.ops.mesh, bpy.ops.object
out = []


def seams(me):
    mid = lambda e: tuple(round((me.vertices[e.vertices[0]].co[k] + me.vertices[e.vertices[1]].co[k]) * 50) / 100 + 0.0 for k in range(3))
    return [len(me.edges), sorted(mid(e) for e in me.edges if e.use_seam)]


def made(i, grid=False):
    if grid:
        M.primitive_grid_add(x_subdivisions=4, y_subdivisions=4, location=(i * 4, 0, 0))
    else:
        M.primitive_cube_add(location=(i * 4, 0, 0))
    o = bpy.context.object
    for e in o.data.edges:
        a, b = (o.data.vertices[v].co for v in e.vertices)
        e.use_seam = (abs(a.x) < 1e-4 and abs(b.x) < 1e-4) if grid else e.index in (0, 3, 5, 7)
    return o


def applied(o, *types):
    for t, kw in types:
        m = o.modifiers.new(t, t)
        for k, v in kw.items():
            setattr(m, k, v)
    for m in list(o.modifiers):
        O.modifier_apply(modifier=m.name)
    out.append(repr(seams(o.data)))


ALL = {"width": 0.2, "limit_method": "NONE"}
applied(made(0), ("SUBSURF", {"levels": 2}))
applied(made(1), ("MIRROR", {"use_axis": (True, False, False), "use_bisect_axis": (True, False, False)}), ("ARRAY", {"count": 3, "use_merge_vertices": True}))
applied(made(2, True), ("SOLIDIFY", {"thickness": 0.2}), ("TRIANGULATE", {}))
applied(made(3), ("BEVEL", {**ALL, "segments": 2, "mark_seam": True}))
applied(made(4), ("BEVEL", {**ALL, "segments": 2, "affect": "VERTICES"}))
applied(made(5, True), ("BEVEL", {**ALL, "mark_seam": True}), ("SUBSURF", {"levels": 1}))
applied(made(6), ("DECIMATE", {"decimate_type": "DISSOLVE"}), ("DISPLACE", {"strength": 0.1}))
applied(made(7, True), ("EDGE_SPLIT", {}), ("WELD", {}))
hole = made(8)
M.primitive_cube_add(size=1, location=(33, 0.3, 0.2))
cutter = bpy.context.object
cutter.data.edges[1].use_seam = True
bpy.context.view_layer.objects.active = hole
applied(hole, ("BOOLEAN", {"object": cutter, "solver": "EXACT"}))
O.select_all(action="DESELECT")
cutter.select_set(True)
O.delete()

# The same of the operators that bevel
o = made(9)
O.mode_set(mode="EDIT")
M.select_all(action="SELECT")
M.bevel(offset=0.2, segments=2, mark_seam=True, mark_sharp=True)
O.mode_set(mode="OBJECT")
out.append(repr(seams(o.data)))
o = made(10)
bm = bmesh.new()
bm.from_mesh(o.data)
bmesh.ops.bevel(bm, geom=bm.edges[:6], offset=0.2, segments=1, affect="EDGES", profile=0.5, mark_seam=True)
bm.to_mesh(o.data)
bm.free()
out.append(repr(seams(o.data)))

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-207.glb", export_extras=True, export_apply=True)
