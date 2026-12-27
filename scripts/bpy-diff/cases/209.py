# Hidden parts of a mesh: what hides with them, what selecting leaves alone, and that they are there again
import bpy
import bmesh

M, O = bpy.ops.mesh, bpy.ops.object
out = []


def state(what):
    ob = bpy.context.object
    if ob.mode == "EDIT":
        bm = bmesh.from_edit_mesh(ob.data)
        parts = (bm.verts, bm.edges, bm.faces)
    else:
        parts = (ob.data.vertices, ob.data.edges, ob.data.polygons)
    out.append(repr([what, [[x.index for x in p if x.hide] for p in parts], [[x.index for x in p if x.select] for p in parts]]))


def right(mode, at):
    M.primitive_grid_add(x_subdivisions=4, y_subdivisions=4, size=2)
    O.mode_set(mode="EDIT")
    M.select_mode(type=mode)
    M.select_all(action="DESELECT")
    bm = bmesh.from_edit_mesh(bpy.context.object.data)
    for x in {"VERT": bm.verts, "EDGE": bm.edges, "FACE": bm.faces}[mode]:
        vs = [x] if mode == "VERT" else x.verts
        if sum(v.co.x for v in vs) / len(vs) > at:
            x.select_set(True)
    bm.select_flush_mode()


for mode in ("VERT", "EDGE", "FACE"):
    for rest in (False, True):
        right(mode, 0.4)
        M.hide(unselected=rest)
        state(f"{mode} {rest}")
        for action in ("SELECT", "INVERT", "INVERT"):
            M.select_all(action=action)
            state(action)
        M.reveal(select=False)
        state("shown")
        O.mode_set(mode="OBJECT")
        O.delete()

# One half is worked on while the other is hidden
right("FACE", 0)
M.hide(unselected=False)
M.select_all(action="SELECT")
M.select_linked()
M.extrude_region_move(TRANSFORM_OT_translate={"value": (0, 0, 0.5)})
O.mode_set(mode="OBJECT")
state("kept")
O.mode_set(mode="EDIT")
M.reveal()
state("all")
O.mode_set(mode="OBJECT")

# Outside edit mode, and in a bmesh
M.primitive_cube_add(location=(4, 0, 0))
me = bpy.context.object.data
me.polygons[0].hide = True
me.vertices.foreach_set("hide", [i == 7 for i in range(8)])
me.edges.foreach_set("select", [i % 2 == 0 for i in range(12)])
flags = [False] * 6
me.polygons.foreach_get("hide", flags)
state(flags)
bm = bmesh.new()
bm.from_mesh(me)
bm.faces.ensure_lookup_table()
bm.faces[3].hide_set(True)
bm.faces[0].hide_set(False)
bm.to_mesh(me)
state("bmesh")

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-209.glb", export_extras=True, export_apply=True)
