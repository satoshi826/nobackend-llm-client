# Edit mode: the operators that merge, dissolve and split what is selected
import bpy
import bmesh

bpy.ops.wm.read_factory_settings(use_empty=True)
M = bpy.ops.mesh
out = []


def middle(x):
    points = [v.co for v in getattr(x, "verts", None) or [x]]
    return [sum(p[i] for p in points) / len(points) for i in range(3)]


def edited(kind, mode, pick, **kw):
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    getattr(M, f"primitive_{kind}_add")(location=(3 * (len(out) % 8), 3 * (len(out) // 8), 0), **kw)
    data = bpy.context.object.data
    bpy.ops.object.mode_set(mode="EDIT")
    M.select_mode(type=mode)
    M.select_all(action="DESELECT")
    bm = bmesh.from_edit_mesh(data)
    bm.normal_update()
    for x in {"VERT": bm.verts, "EDGE": bm.edges, "FACE": bm.faces}[mode]:
        if pick(x):
            x.select_set(True)
    bmesh.update_edit_mesh(data)


def told(label, result):
    bm = bmesh.from_edit_mesh(bpy.context.object.data)
    parts = [sorted(([round(c, 3) + 0.0 for c in middle(x)], x.select, len(getattr(x, "verts", None) or [x])) for x in s) for s in (bm.verts, bm.edges, bm.faces)]
    out.append(repr([label, sorted(result), parts]))


for type in ("CENTER", "COLLAPSE", "CURSOR"):
    edited("cube", "VERT", lambda v: v.co.z > 0)
    told("merge " + type, M.merge(type=type))
    edited("grid", "EDGE", lambda e: abs(middle(e)[0]) > 0.5, x_subdivisions=4, y_subdivisions=3)
    told("merge " + type, M.merge(type=type))
edited("cube", "VERT", lambda v: False)
told("merge nothing", M.merge(type="CENTER"))
near = {"VERT": lambda v: abs(v.co.x) < 0.3 and abs(v.co.y) < 0.3, "EDGE": lambda e: abs(middle(e)[0]) < 0.1, "FACE": lambda f: middle(f)[0] > 0}
top = {"VERT": lambda v: v.co.z > 0.8, "EDGE": lambda e: middle(e)[2] > 0.7, "FACE": lambda f: f.normal.z > 0.7}
for name, mode, kw in (("dissolve_verts", "VERT", {}), ("dissolve_edges", "EDGE", {}), ("dissolve_edges", "EDGE", {"use_verts": False}), ("dissolve_faces", "FACE", {}), ("dissolve_faces", "FACE", {"use_verts": True}), ("dissolve_mode", "VERT", {}), ("dissolve_mode", "EDGE", {"use_verts": True}), ("dissolve_mode", "FACE", {})):
    edited("grid", mode, near[mode], x_subdivisions=4, y_subdivisions=4)
    told(name, getattr(M, name)(**kw))
    edited("ico_sphere", mode, top[mode])
    told(name, getattr(M, name)(**kw))
for kw in ({}, {"angle_limit": 1.7}, {"use_dissolve_boundaries": True}, {"delimit": {"MATERIAL", "SEAM"}}):
    edited("grid", "FACE", lambda f: middle(f)[0] > -0.4, x_subdivisions=4, y_subdivisions=3)
    told("dissolve_limited", M.dissolve_limited(**kw))
    edited("cylinder", "FACE", lambda f: True, vertices=20, end_fill_type="TRIFAN")
    told("dissolve_limited", M.dissolve_limited(**kw))
for type in ("EDGE", "VERT"):
    edited("grid", "EDGE", lambda e: abs(middle(e)[0]) < 0.1, x_subdivisions=4, y_subdivisions=4)
    told("edge_split", M.edge_split(type=type))
    edited("cube", "VERT", lambda v: v.co.z > 0)
    told("edge_split", M.edge_split(type=type))

bpy.ops.object.mode_set(mode="OBJECT")
bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-191.glb", export_extras=True)
