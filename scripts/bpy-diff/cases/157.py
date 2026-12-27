# Edit mode: the operators that select, and those that mark edges, each from a selection of its own
import bpy
import bmesh

bpy.ops.wm.read_factory_settings(use_empty=True)
M = bpy.ops.mesh
out = []


def place(x):
    points = [v.co for v in getattr(x, "verts", None) or [x]]
    return [round(sum(p[i] for p in points) / len(points), 2) + 0.0 for i in range(3)]


def edited(kind="cube", mode="FACE", pick=None, open_top=False, **kw):
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    getattr(M, f"primitive_{kind}_add")(**kw)
    obj = bpy.context.object
    bpy.ops.object.mode_set(mode="EDIT")
    bm = bmesh.from_edit_mesh(obj.data)
    if open_top:
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z > 0.9], context="FACES_ONLY")
        bmesh.ops.create_circle(bm, segments=4, radius=0.3)
        bm.verts.new((0, 0, 3))
    bm.normal_update()
    M.select_mode(type=mode)
    M.select_all(action="DESELECT")
    for x in {"VERT": bm.verts, "EDGE": bm.edges, "FACE": bm.faces}[mode]:
        if pick and pick(x):
            x.select_set(True)
    bmesh.update_edit_mesh(obj.data)
    return bm


def told(label, result):
    bm = bmesh.from_edit_mesh(bpy.context.object.data)
    chosen = [sorted(place(x) for x in s if x.select) for s in (bm.verts, bm.edges, bm.faces)]
    out.append(repr([label, sorted(result), list(bpy.context.tool_settings.mesh_select_mode), chosen]))


for mode in ("VERT", "EDGE"):
    edited(mode=mode, open_top=True)
    told("non manifold", M.select_non_manifold())
    edited(mode=mode, open_top=True)
    told("boundary", M.select_non_manifold(extend=False, use_wire=False, use_multi_face=False, use_non_contiguous=False, use_verts=False))
for mode in ("VERT", "EDGE", "FACE"):
    edited(mode=mode, open_top=True)
    told("loose", M.select_loose())
    first = {"VERT": lambda v: v.co.x < 0 and v.co.y < 0 and v.co.z < 0, "EDGE": lambda e: place(e)[2] < -0.9 and place(e)[0] < -0.9, "FACE": lambda f: f.normal.z < -0.9}[mode]
    edited(mode=mode, pick=first, open_top=True)
    told("linked", M.select_linked())
    for step in (True, False):
        edited("grid", mode, lambda x: abs(place(x)[0]) + abs(place(x)[1]) < 0.3, x_subdivisions=5, y_subdivisions=5)
        told("more", M.select_more(use_face_step=step))
        told("more again", M.select_more(use_face_step=step))
        told("less", M.select_less(use_face_step=step))
    edited("cone", mode, vertices=5)
    told("poles", M.select_by_pole_count(pole_count=3, type="EQUAL"))
    edited("cylinder", mode, vertices=7)
    told("sharp", M.edges_select_sharp(sharpness=1.2))
    edited(mode=mode, pick=lambda x: place(x)[0] > 0.9)
    told("mirror", M.select_mirror(axis={"X"}))
edited("cylinder", vertices=5)
told("by sides", M.select_face_by_sides(number=5))
told("more sides", M.select_face_by_sides(number=4, type="GREATER", extend=False))
edited("uv_sphere", pick=lambda f: f.normal.z > 0.6, segments=8, ring_count=6)
told("region to loop", M.region_to_loop())
told("loop to region", M.loop_to_region())
edited("uv_sphere", "EDGE", pick=lambda e: place(e)[2] > 0.8 and abs(e.verts[0].co.z - e.verts[1].co.z) < 0.01, segments=8, ring_count=6)
told("bigger region", M.loop_to_region(select_bigger=True))
edited("uv_sphere", pick=lambda f: f.normal.z > 0.6, segments=16, ring_count=12)
told("flat", M.faces_select_linked_flat(sharpness=0.3))
edited("cylinder", "EDGE", vertices=6, pick=lambda e: abs(e.verts[0].co.z - e.verts[1].co.z) < 0.01)
told("seam", M.mark_seam())
told("sharp", M.mark_sharp())
M.select_mode(type="FACE")
M.select_all(action="DESELECT")
bm = bmesh.from_edit_mesh(bpy.context.object.data)
for f in bm.faces:
    f.select_set(f.normal.x > 0.9 or (f.normal.y > 0.4 and f.normal.x > 0.4))
told("up to seams", M.select_linked(delimit={"SEAM"}))
told("clear", M.mark_sharp(clear=True))
out.append(repr([sum(e.seam for e in bm.edges), sum(e.smooth for e in bm.edges)]))
edited("cylinder", "EDGE", vertices=6, pick=lambda e: True)
told("sharp by angle", M.set_sharpness_by_angle(angle=1.2))
out.append(repr(sum(e.smooth for e in bmesh.from_edit_mesh(bpy.context.object.data).edges)))
edited(mode="VERT", open_top=True, pick=lambda v: True)
told("loose gone", M.delete_loose())
bpy.ops.object.mode_set(mode="OBJECT")
for i, obj in enumerate(bpy.data.objects):
    obj.location.x = 3 * i
bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-157.glb", export_extras=True)
