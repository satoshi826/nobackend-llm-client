# UV maps added and taken away by the operators for it, in object mode and in edit mode
import bpy, bmesh
M, O = bpy.ops.mesh, bpy.ops.object
bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def tell(o, done=None):
    """The maps, the active one, and the first UVs of each"""
    if o.mode == "EDIT":
        bm = bmesh.from_edit_mesh(o.data)
        bm.faces.ensure_lookup_table()
        uvs = [[round(c, 3) for l in bm.faces[0].loops for c in l[layer].uv] for layer in bm.loops.layers.uv]
    else:
        uvs = [[round(c, 3) for l in o.data.polygons[0].loop_indices for c in layer.data[l].uv] for layer in o.data.uv_layers]
    out.append([done and sorted(done), [l.name for l in o.data.uv_layers], o.data.uv_layers.active_index, uvs])


def set_all(o, i, uv):
    if o.mode == "EDIT":
        bm = bmesh.from_edit_mesh(o.data)
        layer = bm.loops.layers.uv[i]
        for f in bm.faces:
            for l in f.loops:
                l[layer].uv = uv
    else:
        for l in o.data.uv_layers[i].data:
            l.uv = uv


for mode in ("OBJECT", "EDIT"):
    for calc in (True, False):
        M.primitive_cylinder_add(vertices=6, calc_uvs=calc)
        o = bpy.context.object
        O.mode_set(mode=mode)
        tell(o)
        for i in range(3):
            tell(o, M.uv_texture_add())
            set_all(o, i, (0.1 * i, 0.5))
        for active in (1, 1, 0, 0):
            if active < len(o.data.uv_layers):
                o.data.uv_layers.active_index = active
                tell(o, M.uv_texture_remove())
        tell(o, M.uv_texture_add())
        # The names go by what else the mesh has
        o.data.uv_layers[0].name = "Paint"
        tell(o, M.uv_texture_add())
        for i in range(8):
            out.append(sorted(M.uv_texture_add()))
        tell(o)
        O.mode_set(mode="OBJECT")
        tell(o)
        bpy.data.objects.remove(o)

# One a script adds beside, by the mesh that is edited
M.primitive_cube_add()
o = bpy.context.object
O.mode_set(mode="EDIT")
bm = bmesh.from_edit_mesh(o.data)
layer = bm.loops.layers.uv.new("UVMap.001")
for f in bm.faces:
    for l in f.loops:
        l[layer].uv = (0.75, 0.25)
tell(o, M.uv_texture_add())
o.data.uv_layers.active_index = 1
tell(o, M.uv_texture_remove())
O.mode_set(mode="OBJECT")

# A second map laid out by itself, and the first one kept
M.primitive_cube_add(location=(3, 0, 0))
o = bpy.context.object
M.uv_texture_add()
O.mode_set(mode="EDIT")
M.select_all(action="SELECT")
bpy.ops.uv.cube_project(cube_size=4)
O.mode_set(mode="OBJECT")
tell(o)

bpy.context.scene["out"] = repr(out)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-216.glb", export_extras=True)
