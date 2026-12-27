# Edit mode: the operators of bpy.ops.mesh on what is selected, each on a mesh of its own, and what is selected after them
import bpy
import bmesh
import math

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
made = 0


def edited(run, pick=None, mode="FACE", kind="cube", turned=False, **kw):
    global made
    bpy.ops.object.select_all(action="DESELECT")
    getattr(bpy.ops.mesh, f"primitive_{kind}_add")(**kw)
    obj = bpy.context.object
    obj.name = f"M{made}"
    if turned:
        obj.rotation_euler, obj.scale = (0.3, 0.4, 0.5), (1, 2, 0.5)
        bpy.context.view_layer.update()
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_mode(type=mode)
    if pick:
        bpy.ops.mesh.select_all(action="DESELECT")
        bm = bmesh.from_edit_mesh(obj.data)
        for x in {"VERT": bm.verts, "EDGE": bm.edges, "FACE": bm.faces}[mode]:
            x.select_set(bool(pick(x)))
        bmesh.update_edit_mesh(obj.data)
    result = run()
    bpy.ops.object.mode_set(mode="OBJECT")
    me = obj.data
    out.append(repr([made, sorted(result), len(me.vertices), len(me.edges), len(me.polygons), *(sum(x.select for x in s) for s in (me.vertices, me.edges, me.polygons))]))
    obj.location.x = made * 5
    made += 1
    return obj


M = bpy.ops.mesh
top = lambda f: f.normal.z > 0.9
corner = lambda f: f.normal.z > 0.9 or f.normal.x > 0.9
upper = lambda e: all(v.co.z > 0 for v in e.verts)

edited(lambda: M.inset(thickness=0.2, depth=0.1), top)
edited(lambda: M.inset(thickness=0.2), corner)
edited(lambda: M.inset(thickness=0.2, use_individual=True, use_select_inset=True), corner)
edited(lambda: M.inset(thickness=0.2), lambda f: False)
edited(lambda: M.bevel(offset=0.2, segments=2), upper, "EDGE")
edited(lambda: M.bevel(offset=0.1), kind="cylinder", vertices=6)
edited(lambda: M.bevel(offset=0.2, affect="EDGES"), top, turned=True)
edited(lambda: M.normals_make_consistent(inside=True))
edited(lambda: M.flip_normals(), corner)
edited(lambda: M.bisect(plane_co=(0.2, 0, 0), plane_no=(1, 0, 0)))
edited(lambda: M.bisect(plane_co=(0.2, 0, 0.1), plane_no=(1, 0, 1), clear_outer=True))
edited(lambda: M.bisect(plane_co=(0, 0, 0.1), plane_no=(0, 0, 1), clear_inner=True), turned=True)
edited(lambda: M.spin(steps=4, angle=1.5, center=(3, 0, 0), axis=(0, 1, 0)), kind="plane")
edited(lambda: M.spin(steps=6, angle=math.tau, center=(3, 0, 0), axis=(0, 1, 0)), kind="circle", vertices=6)
edited(lambda: M.spin(steps=3, angle=math.tau, dupli=True, center=(3, 0, 0), axis=(0, 1, 0)), kind="plane")
edited(lambda: M.duplicate_move(TRANSFORM_OT_translate={"value": (0, 0, 2)}), top)
edited(lambda: M.split(), corner)
edited(lambda: M.delete(type="FACE"), top)
edited(lambda: M.delete(type="VERT"), lambda v: v.co.z > 0 and v.co.x > 0, "VERT")
edited(lambda: M.extrude_region_move(TRANSFORM_OT_translate={"value": (0, 0, 0.5)}), top)
edited(lambda: M.extrude_region_shrink_fatten(TRANSFORM_OT_shrink_fatten={"value": 0.4, "use_even_offset": True}), corner)
edited(lambda: M.extrude_faces_move(TRANSFORM_OT_shrink_fatten={"value": 0.3}), corner)
edited(lambda: M.extrude_edges_move(TRANSFORM_OT_translate={"value": (0, 0, 1)}), upper, "EDGE")
edited(lambda: M.extrude_vertices_move(TRANSFORM_OT_translate={"value": (0, 0, 1)}), lambda v: v.co.z > 0, "VERT")
edited(lambda: M.edge_face_add(), None, "VERT", kind="circle", vertices=7)
edited(lambda: M.subdivide(number_cuts=2), corner)
edited(lambda: M.remove_doubles(threshold=1.2), None, "VERT", kind="grid", x_subdivisions=3, y_subdivisions=3)
edited(lambda: M.faces_shade_smooth(), corner)
edited(lambda: M.select_all(action="INVERT"), corner)
edited(lambda: M.primitive_cylinder_add(vertices=5, location=(0, 0, 3)))

# What several edited together become, and what a script changes in the mesh being edited
a, b = (edited(lambda: M.select_all(action="SELECT")) for _ in range(2))
a.select_set(True)
bpy.context.view_layer.objects.active = b
bpy.ops.object.mode_set(mode="EDIT")
M.extrude_region_move(TRANSFORM_OT_translate={"value": (0, 0, 1)})
bm = bmesh.from_edit_mesh(a.data)
bmesh.ops.scale(bm, verts=[v for v in bm.verts if v.co.z > 0], vec=(0.5, 0.5, 1))
bmesh.update_edit_mesh(a.data)
a.data.uv_layers.new(name="Second")
bpy.ops.object.editmode_toggle()
out.append(repr([len(a.data.polygons), len(b.data.polygons), [layer.name for layer in a.data.uv_layers]]))

# Exported while it is edited
bpy.ops.object.mode_set(mode="EDIT")
M.bisect(plane_co=(0, 0.2, 0), plane_no=(0, 1, 0), clear_outer=True)
bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-153.glb", export_extras=True)
