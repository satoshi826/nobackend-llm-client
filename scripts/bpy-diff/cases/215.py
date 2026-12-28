# Vertex groups by the operators of edit mode: made, filled with what is selected, selected again, emptied and taken away
import bpy, bmesh
M, O = bpy.ops.mesh, bpy.ops.object
bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def tell(o):
    """The groups, the active one, and what each vertex weighs in which"""
    edited = o.mode == "EDIT"
    if edited:
        O.mode_set(mode="OBJECT")
    weights = [sorted((g.group, round(g.weight, 4)) for g in v.groups) for v in o.data.vertices]
    out.append([[g.name for g in o.vertex_groups], o.vertex_groups.active_index, weights])
    if edited:
        O.mode_set(mode="EDIT")


def pick(o, *verts):
    M.select_all(action="DESELECT")
    bm = bmesh.from_edit_mesh(o.data)
    bm.verts.ensure_lookup_table()
    for i in verts:
        bm.verts[i].select_set(True)
    bmesh.update_edit_mesh(o.data)


def selected(o):
    bm = bmesh.from_edit_mesh(o.data)
    out.append([[x.index for x in s if x.select] for s in (bm.verts, bm.edges, bm.faces)])


M.primitive_grid_add(x_subdivisions=3, y_subdivisions=3)
grid = bpy.context.object
O.vertex_group_add()
O.vertex_group_add()
tell(grid)
O.mode_set(mode="EDIT")
settings = bpy.context.scene.tool_settings
for i, (weight, verts) in enumerate(((1, (0, 1, 4, 5)), (0.25, (5, 6, 9, 10, 15)), (0, (2, 3)), (2, (12,)))):
    settings.vertex_group_weight = weight
    pick(grid, *verts)
    if i:
        O.vertex_group_add()
    out.append(sorted(O.vertex_group_assign()))
tell(grid)

for mode in ("VERT", "EDGE", "FACE"):
    M.select_mode(type=mode)
    for i in range(len(grid.vertex_groups)):
        grid.vertex_groups.active_index = i
        M.select_all(action="DESELECT")
        O.vertex_group_select()
        selected(grid)
        M.select_all(action="SELECT")
        O.vertex_group_deselect()
        selected(grid)
M.select_mode(type="VERT")

# A hidden vertex is not selected; what is made of others weighs as they do
bm = bmesh.from_edit_mesh(grid.data)
bm.verts.ensure_lookup_table()
bm.verts[5].hide_set(True)
grid.vertex_groups.active_index = 2
M.select_all(action="DESELECT")
O.vertex_group_select()
selected(grid)
grid.vertex_groups.active_index = 3
O.vertex_group_remove_from(use_all_verts=True)
grid.vertex_groups.active_index = 2
M.reveal(select=False)
M.select_all(action="SELECT")
M.subdivide()
tell(grid)

pick(grid, 5, 6)
O.vertex_group_remove_from()
tell(grid)
grid.vertex_groups.active_index = 1
O.vertex_group_remove_from(use_all_groups=True)
tell(grid)
O.vertex_group_remove_from(use_all_verts=True)
tell(grid)
O.vertex_group_remove()
tell(grid)
# The Python way does the same while the mesh is edited
grid.vertex_groups.remove(grid.vertex_groups[0])
tell(grid)
pick(grid, 0, 1, 2)
O.vertex_group_add()
settings.vertex_group_weight = 0.5
O.vertex_group_assign()
tell(grid)

for locked, active in (((1, 3), 2), ((0, 3), 3), ((3, 4), 0)):
    M.select_all(action="SELECT")
    O.mode_set(mode="OBJECT")
    grid.vertex_groups.clear()
    for i in range(5):
        O.vertex_group_add()
        grid.vertex_groups[i].add([i, i + 1], 0.5, "REPLACE")
        grid.vertex_groups[i].lock_weight = i in locked
    grid.vertex_groups.active_index = active
    out.append([g.lock_weight for g in grid.vertex_groups])
    O.mode_set(mode="EDIT")
    O.vertex_group_remove(all_unlocked=True)
    tell(grid)
O.vertex_group_remove(all=True)
tell(grid)

# Vertices without faces
O.mode_set(mode="OBJECT")
me = bpy.data.meshes.new("Wire")
me.from_pydata([(0, 0, 0), (1, 0, 0), (2, 0, 0)], [(0, 1)], [])
wire = bpy.data.objects.new("Wire", me)
bpy.context.collection.objects.link(wire)
O.select_all(action="DESELECT")
wire.select_set(True)
bpy.context.view_layer.objects.active = wire
O.mode_set(mode="EDIT")
for verts in ((0, 2), (1,)):
    pick(wire, *verts)
    O.vertex_group_add()
    O.vertex_group_assign()
O.vertex_group_remove()
O.vertex_group_add()
tell(wire)
O.mode_set(mode="OBJECT")

# A part that a modifier moves by its group
M.primitive_uv_sphere_add(segments=12, ring_count=8, location=(3, 0, 0))
ball = bpy.context.object
O.mode_set(mode="EDIT")
bm = bmesh.from_edit_mesh(ball.data)
pick(ball, *[v.index for v in bm.verts if v.co.z > 0.3])
O.vertex_group_add()
settings.vertex_group_weight = 0.75
O.vertex_group_assign()
O.mode_set(mode="OBJECT")
push = ball.modifiers.new("Push", "DISPLACE")
push.strength, push.vertex_group = 0.4, "Group"

bpy.context.scene["out"] = repr(out)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-215.glb", export_extras=True, export_apply=True)
