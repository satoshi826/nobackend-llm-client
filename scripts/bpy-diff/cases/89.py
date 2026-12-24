# What selecting a vertex, an edge or a face selects with it, in each select mode, and the flushes
import bpy, bmesh, itertools, os

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def state(bm):
    return ["".join(str(int(x.select)) for x in seq) for seq in (bm.verts, bm.edges, bm.faces)]


def sheet(on):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=3, y_segments=2, size=1)
    for seq in (bm.verts, bm.edges, bm.faces):
        seq.ensure_lookup_table()
    for v in bm.verts:
        v.select = False
    for f in bm.faces:
        f.select = on
    return bm


modes = ({"VERT"}, {"EDGE"}, {"FACE"}, {"EDGE", "FACE"}, {"VERT", "FACE"})
for mode, kind, on in itertools.product(modes, ("verts", "edges", "faces"), (True, False)):
    bm = sheet(not on)
    bm.select_mode = mode
    seq = getattr(bm, kind)
    seq[4].select = on
    out.append([sorted(bm.select_mode), kind, on, state(bm)])
    seq[3].select_set(on)
    out.append(state(bm))
    for flush in (bm.select_flush_mode, lambda: bm.select_flush(True), lambda: bm.select_flush(False)):
        flush()
        out.append(state(bm))

# Faces selected in a bmesh are what an operator in edit mode works on
bpy.ops.mesh.primitive_cube_add(size=2)
o = bpy.context.active_object
bm = bmesh.new()
bm.from_mesh(o.data)
for f in bm.faces:
    f.select_set(False)
for f in bm.faces:
    f.select = f.normal.z > 0.5
bm.to_mesh(o.data)
bm.free()
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.delete(type="FACE")
bpy.ops.object.mode_set(mode="OBJECT")
out.append([len(o.data.vertices), len(o.data.polygons)])

bpy.context.scene["out"] = [str(x) for x in out]
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "89.glb", export_format="GLB", export_extras=True)
