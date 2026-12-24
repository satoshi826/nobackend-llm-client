# F on selected faces: one face in their place where nothing is left inside, a face more where a vertex is, and holes filled
import bpy, bmesh, os

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
mats = [bpy.data.materials.new(n) for n in "ABC"]


def case(name, n, m, faces=(), verts=(), without=(), bend=0):
    i = len(bpy.data.objects)
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=n, y_subdivisions=m, size=2, location=(i % 4 * 3, i // 4 * 3, 0))
    o = bpy.context.active_object
    o.name = name
    me = o.data
    for x in mats:
        me.materials.append(x)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    for f in bm.faces:
        f.material_index = f.index % 3
        f.smooth = f.index % 2 == 1
    for v in bm.verts:
        v.co.z = bend * (v.index % 3)
    keep = {v for i in faces for v in bm.faces[i].verts} | {v for v in bm.verts if v.index in verts}
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i in without], context="FACES")
    for f in bm.faces:
        f.select = False
    for v in keep:
        v.select = True
    for e in bm.edges:
        if e.verts[0] in keep and e.verts[1] in keep:
            e.select = True
    for f in bm.faces:
        if all(v in keep for v in f.verts):
            f.select = True
    bm.to_mesh(me)
    bm.free()
    bpy.ops.object.mode_set(mode="EDIT")
    try:
        r = str(bpy.ops.mesh.edge_face_add())
    except RuntimeError as e:
        r = "stops"
    bpy.ops.object.mode_set(mode="OBJECT")
    # Where a loop of its own is filled, the vertex it starts at is Blender's affair
    turned = [list(p.vertices) for p in me.polygons]
    turned = sorted(v[v.index(min(v)):] + v[: v.index(min(v))] for v in turned)
    out.append([name, r, len(me.vertices), len(me.edges), turned, [p.material_index for p in me.polygons], [p.use_smooth for p in me.polygons], [p.select for p in me.polygons]])


case("Two", 2, 1, (0, 1))
case("Bent", 2, 1, (0, 1), bend=0.2)
case("Strip", 4, 1, (0, 1, 2, 3))
case("Ell", 3, 3, (0, 1, 3))
case("Cross", 3, 3, (1, 3, 4, 5, 7))
case("Middle", 4, 4, (5, 6, 9, 10))
case("Four", 2, 2, (0, 1, 2, 3))
case("One", 2, 2, (0,))
case("Hole", 3, 3, verts=(5, 6, 9, 10), without=(4,))
case("Round", 3, 3, (0, 1, 2, 3, 5, 6, 7, 8), without=(4,))

bpy.context.scene["out"] = [str(x) for x in out]
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "88.glb", export_format="GLB", export_extras=True)
